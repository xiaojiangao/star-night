import { randomUUID } from 'node:crypto';

import { AgentRuntime } from './agent-runtime.js';
import { AuditLog } from './audit-log.js';
import { resumeAgentToolLoop } from './agent-tool-loop.js';
import { executeResumedToolCall } from './resumed-tool-executor.js';
import { runInTransaction } from './transaction.js';
import { toolArgsHash } from './tool-runtime.js';
import { verifyWork } from './work-verification.js';
import { redactSecrets, redactStructuredSecrets } from './secrets.js';

export class AgentToolError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentToolError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new AgentToolError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('AGENT_TOOL_ARGUMENT', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function parseJson(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * INT-F04.1 production Agent tool path.
 *
 * The HTTP layer only creates/inspects runs and expresses approval intent.
 * Tool execution always goes through Resume -> Claim -> B3 Handler ->
 * ResultVerifier; this service never calls EditService.write methods directly.
 */
export class AgentToolService {
  constructor({
    db,
    projectId,
    root,
    processInstanceId,
    identity = 'local-user',
    deviceId = null,
    services,
    runnerFactory = null,
    hooksFactory = null,
    experienceLearningScheduler = null,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
  }) {
    if (!db) throw new Error('AgentToolService 需要数据库连接。');
    if (!projectId) throw new Error('AgentToolService 需要 projectId。');
    if (!services?.toolRuntime || !services?.waitService || !services?.executionService) {
      throw new Error('AgentToolService 需要完整项目执行服务集。');
    }
    if (!processInstanceId) throw new Error('AgentToolService 需要 processInstanceId。');
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.processInstanceId = processInstanceId;
    this.identity = identity;
    this.deviceId = deviceId;
    this.services = services;
    this.runnerFactory = runnerFactory;
    this.hooksFactory = hooksFactory;
    this.experienceLearningScheduler = experienceLearningScheduler;
    this.now = now;
    this.idFactory = idFactory;
    this.audit = new AuditLog({ db, projectId });
    this.controllers = new Map();
  }

  startRun({
    requestId,
    question,
    role = 'query',
    provider,
    model = null,
    toolBudget = { maxSteps: 12, maxToolCalls: 20 },
    workPlanTaskContext = {},
    identity = this.identity,
    deviceId = this.deviceId ?? null,
    originRunId = null,
    workflowType = 'agent_tool',
    proposalId = null,
    transactionId = null,
  } = {}) {
    requiredString(requestId, 'requestId');
    requiredString(question, 'question');
    if (!provider) fail('AGENT_TOOL_PROVIDER_REQUIRED', '缺少 Provider。');
    if (!workPlanTaskContext || typeof workPlanTaskContext !== 'object' || Array.isArray(workPlanTaskContext)) {
      fail('WORK_PLAN_TASK_CONTEXT_INVALID', 'workPlanTaskContext 必须是对象。');
    }
    let taskContextJson;
    try { taskContextJson = JSON.stringify(workPlanTaskContext); } catch {
      fail('WORK_PLAN_TASK_CONTEXT_INVALID', 'workPlanTaskContext 必须是可序列化对象。');
    }
    if (taskContextJson.length > 32768) {
      fail('WORK_PLAN_TASK_CONTEXT_TOO_LARGE', 'workPlanTaskContext 超过 32 KB 限制。');
    }
    const normalizedWorkPlanTaskContext = JSON.parse(taskContextJson);
    const paramsHash = toolArgsHash({
      question, role, model, toolBudget, workPlanTaskContext: normalizedWorkPlanTaskContext, root: this.root,
      originRunId, proposalId, transactionId,
    });
    const existing = this._operation(requestId);
    if (existing) {
      this._assertSameParams(existing, paramsHash, 'agent-tool-run');
      if (existing.status === 'in_progress') {
        return {
          runId: existing.run_id,
          status: 'queued',
          operationStatus: 'in_progress',
          inProgress: true,
        };
      }
      const stored = redactStructuredSecrets(parseJson(existing.result_json, { runId: existing.run_id, status: 'queued' }));
      const run = existing.run_id ? this._runRow(existing.run_id) : null;
      const workflowId = existing.run_id
        ? (this.services.rootWorkflowService?.resolveForToolRun({
          agentToolRunId: existing.run_id,
          originRunId,
        }) ?? run?.workflow_id ?? null)
        : null;
      if (workflowId && !run?.workflow_id) {
        this.db.prepare(
          'UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ? AND project_id = ?',
        ).run(workflowId, existing.run_id, this.projectId);
      }
      return {
        ...stored,
        runId: existing.run_id,
        workflowId,
        status: run?.status ?? stored.status ?? 'queued',
        idempotentReplay: true,
      };
    }

    const runId = this.idFactory();
    const at = this.now();
    runInTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO agent_tool_runs
          (id, project_id, agent_run_id, identity, device_id, status,
           result_json, cleanup_json, error, created_at, updated_at,
           origin_run_id, proposal_id, transaction_id)
        VALUES (?, ?, NULL, ?, ?, 'queued', NULL, NULL, NULL, ?, ?, ?, ?, ?)
      `).run(
        runId,
        this.projectId,
        identity,
        deviceId ?? null,
        at,
        at,
        originRunId,
        proposalId,
        transactionId,
      );
      this.db.prepare(`
        INSERT INTO agent_tool_operations
          (project_id, request_id, operation, run_id, wait_id, params_hash,
           status, result_json, error, created_at, updated_at)
        VALUES (?, ?, 'agent-tool-run', ?, NULL, ?, 'settled', ?, NULL, ?, ?)
      `).run(
        this.projectId,
        requestId,
        runId,
        paramsHash,
        JSON.stringify({ runId, status: 'queued' }),
        at,
        at,
      );
    });

    try {
      this.audit.append('agent.tool.run.created', { runId, requestId, role });
    } catch {
      // Audit failure must not leave an unqueryable run.
    }
    const workflowId = this.services.rootWorkflowService?.resolveForToolRun({
      agentToolRunId: runId,
      originRunId,
      workflowType,
    }) ?? null;
    if (workflowId) {
      this.db.prepare(
        'UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ? AND project_id = ?',
      ).run(workflowId, runId, this.projectId);
    }
    this.controllers ??= new Map();
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    setImmediate(() => {
      this._runBackground({
        runId,
        workflowId,
        question,
        role,
        provider,
        model,
        toolBudget,
        workPlanTaskContext: normalizedWorkPlanTaskContext,
        identity,
        deviceId,
        controller,
      });
    });
    return { runId, status: 'queued', originRunId, proposalId, transactionId };
  }

  cancelRun({ runId, identity = this.identity, deviceId = this.deviceId ?? null } = {}) {
    requiredString(runId, 'runId');
    const run = this.getRun({ runId, identity, deviceId });
    if (['done', 'partial', 'failed', 'canceled', 'cancelled', 'recovery_required', 'unknown'].includes(run.status)) {
      return { runId, status: run.status, canceled: false };
    }
    const approvalController = this.approvalControllers?.get(runId);
    const controller = approvalController ?? (run.status === 'waiting_approval' ? null : this.controllers?.get(runId));
    if (!controller) return { runId, status: run.status, canceled: false };
    controller.abort();
    return { runId, status: 'canceling', canceled: true };
  }

  async approve({
    requestId,
    waitId,
    runId,
    decisions = null,
    acceptanceId = null,
    identity = this.identity,
    deviceId = this.deviceId ?? null,
    provider = null,
    model = null,
  } = {}) {
    requiredString(requestId, 'requestId');
    requiredString(waitId, 'waitId');
    requiredString(runId, 'runId');
    const paramsHash = toolArgsHash({
      waitId, runId, decisions, acceptanceId, operation: 'agent-tool-approve',
    });
    const begun = this._beginOperation({
      requestId,
      operation: 'agent-tool-approve',
      runId,
      waitId,
      paramsHash,
    });
    if (begun.replay) return begun.value;
    if (begun.inProgress) {
      return {
        status: 'in_progress',
        httpStatus: 202,
        code: 'OPERATION_IN_PROGRESS',
        requestId,
      };
    }

    try {
      const result = await this._approveInternal({
        waitId,
        runId,
        decisions,
        acceptanceId,
        identity,
        deviceId,
        provider,
        model,
      });
      this._finishOperation(requestId, 'settled', result);
      return result;
    } catch (error) {
      const status = error?.code === 'EXECUTION_RESULT_INCOMPLETE'
        || error?.code === 'RECOVERY_REQUIRED'
        ? 'recovery_required'
        : 'failed';
      this._finishOperation(requestId, status, {
        code: error?.code ?? 'AGENT_TOOL_APPROVE_FAILED',
        message: error?.message ?? String(error),
      });
      throw error;
    }
  }

  async deny({
    requestId,
    waitId,
    runId,
    reason = 'denied by host',
    identity = this.identity,
    deviceId = this.deviceId ?? null,
  } = {}) {
    requiredString(requestId, 'requestId');
    requiredString(waitId, 'waitId');
    requiredString(runId, 'runId');
    const paramsHash = toolArgsHash({ waitId, runId, reason, operation: 'agent-tool-deny' });
    const begun = this._beginOperation({
      requestId,
      operation: 'agent-tool-deny',
      runId,
      waitId,
      paramsHash,
    });
    if (begun.replay) return begun.value;
    if (begun.inProgress) {
      return {
        status: 'in_progress',
        httpStatus: 202,
        code: 'OPERATION_IN_PROGRESS',
        requestId,
      };
    }

    try {
      const wait = this.services.waitService.get(waitId);
      this._assertWaitAccess(wait, runId, identity, deviceId);
      const ticket = this.services.resumeService.resumeDenied({
        waitId,
        runId: wait.runId,
        identity,
        deviceId,
        processInstanceId: this.processInstanceId,
        resolvedBy: 'host',
      });
      const result = {
        status: 'denied',
        runId,
        waitId,
        decision: ticket.decision,
      };
      this._updateRun(runId, {
        status: 'denied',
        result: result,
      });
      this._finishOperation(requestId, 'settled', result);
      return result;
    } catch (error) {
      this._finishOperation(requestId, 'failed', {
        code: error?.code ?? 'AGENT_TOOL_DENY_FAILED',
        message: error?.message ?? String(error),
      });
      throw error;
    }
  }

  _workflowHistory(workflowId) {
    if (typeof workflowId !== 'string' || !workflowId) return [];
    const rootWorkflow = this.db.prepare(`
      SELECT root_agent_run_id
      FROM root_workflows
      WHERE project_id = ? AND id = ?
    `).get(this.projectId, workflowId);
    const recentRuns = this.db.prepare(`
      SELECT id, question, status, outcome, answer, verification,
             technical_verification, created_at
      FROM agent_runs
      WHERE project_id = ? AND workflow_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 12
    `).all(this.projectId, workflowId);
    const runsById = new Map(recentRuns.map((row) => [row.id, row]));
    const rootRunId = rootWorkflow?.root_agent_run_id ?? null;
    if (rootRunId && !runsById.has(rootRunId)) {
      const rootRun = this.db.prepare(`
        SELECT id, question, status, outcome, answer, verification,
               technical_verification, created_at
        FROM agent_runs
        WHERE project_id = ? AND id = ? AND workflow_id = ?
      `).get(this.projectId, rootRunId, workflowId);
      if (rootRun) runsById.set(rootRun.id, rootRun);
    }

    // Reserve space for recent execution evidence before serializing a potentially
    // large root run. The root question is mandatory, but its old tool output must
    // never consume the entire history budget and erase later edits or verification.
    const rootRun = rootRunId ? runsById.get(rootRunId) : null;
    const recentFirst = [...runsById.values()]
      .filter((row) => row.id !== rootRunId)
      .sort((a, b) => Number(b.created_at) - Number(a.created_at)
        || String(b.id).localeCompare(String(a.id)));
    const orderedRuns = rootRun ? [rootRun, ...recentFirst] : recentFirst;
    const history = [];
    let remainingChars = 18000;

    for (let index = 0; index < orderedRuns.length; index += 1) {
      const row = orderedRuns[index];
      const runsRemaining = orderedRuns.length - index;
      const entryBudget = Math.max(900, Math.floor(remainingChars / runsRemaining));
      if (remainingChars < 900) break;

      const rawObservations = this.db.prepare(`
        SELECT tool, status, summary, content_json, content_hash, truncated, created_at
        FROM agent_tool_observations
        WHERE project_id = ? AND agent_run_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 8
      `).all(this.projectId, row.id);
      const selectedObservations = rawObservations.slice(0, 4).reverse();
      const observationContentBudget = Math.max(
        180,
        Math.min(900, Math.floor((entryBudget - 1500) / Math.max(1, selectedObservations.length))),
      );
      const safeObservations = selectedObservations.map((observation) => {
        let content = parseJson(observation.content_json, null);
        if (content != null) content = redactStructuredSecrets(content);
        let serialized = content == null ? null : JSON.stringify(content);
        if (serialized && serialized.length > observationContentBudget) {
          serialized = serialized.slice(0, observationContentBudget) + '…[截断]';
        }
        return {
          tool: observation.tool,
          status: observation.status,
          summary: observation.summary == null
            ? null
            : redactSecrets(String(observation.summary)).slice(0, 350),
          content: serialized,
          contentHash: observation.content_hash ?? null,
          truncated: observation.truncated === 1 || Boolean(observation.truncated),
          createdAt: observation.created_at,
        };
      });
      const boundedEvidence = (value, maxChars) => {
        if (value == null) return null;
        const safe = redactStructuredSecrets(value);
        const serialized = JSON.stringify(safe);
        return serialized.length > maxChars
          ? { truncated: true, preview: serialized.slice(0, maxChars) }
          : safe;
      };
      const entry = {
        agentRunId: row.id,
        question: redactSecrets(String(row.question ?? '')).slice(0, Math.min(900, entryBudget * 0.18)),
        status: row.status,
        outcome: row.outcome ?? null,
        answer: row.answer == null
          ? null
          : redactSecrets(String(row.answer)).slice(0, Math.min(1200, entryBudget * 0.22)),
        verification: boundedEvidence(parseJson(row.verification, null), Math.min(900, entryBudget * 0.16)),
        technicalVerification: boundedEvidence(
          parseJson(row.technical_verification, null),
          Math.min(900, entryBudget * 0.16),
        ),
        observations: safeObservations,
        createdAt: row.created_at,
      };

      let size = JSON.stringify(entry).length;
      if (size > entryBudget) {
        entry.question = entry.question?.slice(0, 500) ?? null;
        entry.answer = entry.answer?.slice(0, 600) ?? null;
        entry.verification = boundedEvidence(parseJson(row.verification, null), 450);
        entry.technicalVerification = boundedEvidence(parseJson(row.technical_verification, null), 450);
        entry.observations = safeObservations.slice(-2).map((observation) => ({
          ...observation,
          summary: observation.summary?.slice(0, 220) ?? null,
          content: observation.content?.slice(0, 420) ?? null,
        }));
        size = JSON.stringify(entry).length;
      }
      if (size > entryBudget || size > remainingChars) {
        if (row.id !== rootRunId) continue;
        // The root intent is retained even for an unusually large legacy record.
        entry.question = entry.question?.slice(0, 300) ?? null;
        entry.answer = entry.answer?.slice(0, 300) ?? null;
        entry.verification = null;
        entry.technicalVerification = null;
        entry.observations = [];
        size = JSON.stringify(entry).length;
      }
      if (size > remainingChars) continue;
      history.push(entry);
      remainingChars -= size;
    }

    return history.sort((a, b) =>
      Number(a.createdAt) - Number(b.createdAt) || String(a.agentRunId).localeCompare(String(b.agentRunId)));
  }

  getRun({ runId, identity = this.identity, deviceId = this.deviceId ?? null } = {}) {
    requiredString(runId, 'runId');
    const run = this._runRow(runId);
    if (!run) fail('AGENT_TOOL_RUN_NOT_FOUND', 'Agent Run 不存在。');
    if (run.identity !== identity || (run.device_id ?? null) !== (deviceId ?? null)) {
      fail('AGENT_TOOL_RUN_FORBIDDEN', 'Agent Run 属于其他身份。');
    }
    const waits = run.agent_run_id
      ? this.services.waitService.listForRun(run.agent_run_id)
      : [];
    const latestWait = waits.at(-1) ?? null;
    const wait = waits.find((item) => item.status === 'pending')
      ?? (run.status === 'waiting_approval' && latestWait?.status === 'approved'
        ? latestWait
        : null);
    const agentRun = run.agent_run_id
      ? this.db.prepare('SELECT question FROM agent_runs WHERE id = ? AND project_id = ?')
        .get(run.agent_run_id, this.projectId)
      : null;
    const cleanup = run.agent_run_id
      ? this.db.prepare(`
        SELECT status, COUNT(*) AS count
        FROM session_cleanup_tasks
        WHERE project_id = ? AND run_id = ?
        GROUP BY status
      `).all(this.projectId, run.agent_run_id)
      : [];
    return {
      runId: run.id,
      agentRunId: run.agent_run_id ?? null,
      question: redactStructuredSecrets(agentRun?.question ?? null),
      originRunId: run.origin_run_id ?? null,
      workflowId: run.workflow_id ?? null,
      workflowHistory: this._workflowHistory(run.workflow_id ?? null),
      proposalId: run.proposal_id ?? null,
      transactionId: run.transaction_id ?? null,
      status: run.status,
      execution: {
        status: run.status,
        result: redactStructuredSecrets(parseJson(run.result_json, null)),
        error: redactStructuredSecrets(run.error ?? null),
      },
      cleanup: {
        status: cleanup.length ? 'recorded' : 'none',
        counts: Object.fromEntries(cleanup.map((row) => [row.status, Number(row.count)])),
      },
      wait: wait ? this._waitView(wait) : null,
      createdAt: run.created_at,
      updatedAt: run.updated_at,
    };
  }

  settleWorkflow({
    runId,
    outcome = 'unverified',
    trigger = 'host_completed',
    requireAcceptance = false,
    identity = this.identity,
    deviceId = this.deviceId ?? null,
    metadata = {},
    provider = null,
    model = null,
  } = {}) {
    requiredString(runId, 'runId');
    const run = this._runRow(runId);
    if (!run) fail('AGENT_TOOL_RUN_NOT_FOUND', 'Agent Run 不存在。');
    if (run.identity !== identity || (run.device_id ?? null) !== (deviceId ?? null)) {
      fail('AGENT_TOOL_RUN_FORBIDDEN', 'Agent Run 属于其他身份。');
    }
    const workflowId = run.workflow_id ?? this.services.rootWorkflowService?.resolveForToolRun({
      agentToolRunId: runId,
      originRunId: run.origin_run_id ?? null,
    });
    if (!workflowId || !this.services.rootWorkflowService) {
      fail('ROOT_WORKFLOW_UNAVAILABLE', '该 Agent Tool Run 没有关联 Root Workflow。');
    }
    if (!run.workflow_id) {
      this.db.prepare(
        'UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ? AND project_id = ?',
      ).run(workflowId, runId, this.projectId);
    }
    const settlement = this.services.rootWorkflowService.settle({
      workflowId, outcome, trigger, requireAcceptance, metadata,
    });
    let learningJob = null;
    if (settlement.learningReady && typeof this.experienceLearningScheduler === 'function') {
      const rootRun = this.db.prepare(`
        SELECT question FROM agent_runs
        WHERE project_id = ? AND workflow_id = ?
        ORDER BY created_at, id LIMIT 1
      `).get(this.projectId, workflowId);
      const scheduled = this.experienceLearningScheduler({
        settlementId: settlement.id,
        workflowId,
        task: rootRun?.question ?? '',
        provider,
        model,
      });
      learningJob = scheduled ? {
        status: scheduled.status ?? null,
        reason: scheduled.reason ?? null,
        jobId: scheduled.jobId ?? null,
        duplicate: scheduled.duplicate ?? false,
        deferred: scheduled.deferred ?? false,
      } : null;
    }
    return { settlement, learningJob };
  }

  getWait({ waitId, identity = this.identity, deviceId = this.deviceId ?? null } = {}) {
    requiredString(waitId, 'waitId');
    const wait = this.services.waitService.get(waitId);
    if (wait.identity !== identity || (wait.deviceId ?? null) !== (deviceId ?? null)) {
      fail('AGENT_TOOL_WAIT_FORBIDDEN', 'Wait 属于其他身份。');
    }
    return this._waitView(wait);
  }

  async _approveInternal({
    waitId,
    runId,
    decisions,
    acceptanceId,
    identity,
    deviceId,
    provider,
    model,
  }) {
    const wait = this.services.waitService.get(waitId);
    this._assertWaitAccess(wait, runId, identity, deviceId);
    if (wait.status !== 'pending') {
      fail('RESUME_ALREADY_RESOLVED', `Wait 已结算为 ${wait.status}。`);
    }

    const isExec = wait.approvalKind === 'exec';
    const isSave = wait.approvalKind === 'save';
    let issued;
    if (isExec) {
      if (acceptanceId || (Array.isArray(decisions) && decisions.length > 0)) {
        fail('AGENT_TOOL_COMMAND_ACCEPTANCE_NOT_APPLICABLE', '命令执行审批不接受文档审阅决定。');
      }
      issued = this.services.approvalHost.issueCommand({
        waitId, identity, deviceId, processInstanceId: this.processInstanceId,
      });
    } else if (isSave) {
      if (acceptanceId || (Array.isArray(decisions) && decisions.length > 0)) {
        fail(
          'AGENT_TOOL_SAVE_ACCEPTANCE_NOT_APPLICABLE',
          'Save Approval 不接受 Review Acceptance 或审阅决定。',
        );
      }
      issued = this.services.approvalHost.issueSave({
        waitId,
        identity,
        deviceId,
        processInstanceId: this.processInstanceId,
      });
    } else {
      let effectiveAcceptanceId = acceptanceId;
      if (!effectiveAcceptanceId) {
        if (!Array.isArray(decisions) || decisions.length === 0) {
          fail('AGENT_TOOL_ACCEPTANCE_REQUIRED', 'Approve 需要 decisions 或 acceptanceId。');
        }
        this.services.editService.review(wait.proposalId, {
          decisions,
          reviewer: identity,
        });
        const acceptance = this.services.reviewAcceptanceService.capture({
          proposalId: wait.proposalId,
          reviewerIdentity: identity,
          deviceId,
        });
        effectiveAcceptanceId = acceptance.id;
      }
      issued = this.services.approvalHost.issueApply({
        waitId,
        acceptanceId: effectiveAcceptanceId,
        identity,
        deviceId,
        processInstanceId: this.processInstanceId,
      });
    }
    this.approvalControllers ??= new Map();
    const controller = new AbortController();
    this.approvalControllers.set(runId, controller);
    let resumed;
    let executed;
    try {
      const ticket = this.services.resumeService.resumeApproved({
        waitId,
        runId: wait.runId,
        approvalId: issued.approval.id,
        token: issued.approval.token,
        modelCallId: wait.modelCallId,
        tool: wait.tool,
        argsHash: wait.argsHash,
        kind: wait.approvalKind,
        contentHash: wait.approvalKind === 'exec' ? wait.commandHash : null,
        identity,
        deviceId,
        processInstanceId: this.processInstanceId,
      });
      resumed = resumeAgentToolLoop({
        ticket,
        executionService: this.services.executionService,
        processInstanceId: this.processInstanceId,
      });
      if (resumed.status !== 'ready_to_execute') {
        const result = {
          status: resumed.status,
          runId,
          waitId,
          action: resumed.action ?? null,
          execution: resumed.execution ?? null,
          error: resumed.error ?? null,
        };
        this._updateRun(runId, { status: this._mapExecutionStatus(resumed), result });
        return result;
      }

      const context = this.services.toolRuntime.createContext({
        runId: wait.runId,
        traceId: wait.runId,
        identity,
        deviceId,
        signal: controller.signal,
        toolHooks: this.hooksFactory
          ? this.hooksFactory({ wait, runId, identity, deviceId })
          : null,
      });
      executed = await executeResumedToolCall({
        resumed,
        toolRuntime: this.services.toolRuntime,
        executionService: this.services.executionService,
        context,
        approvalToken: issued.approval.token,
      });
    } finally {
      if (this.approvalControllers?.get(runId) === controller) this.approvalControllers.delete(runId);
    }
    const settled = this._settleResumedRun(wait.runId, executed);
    const settledWork = settled.work;
    try {
      this.services.messageBus?.publish?.('tool.call.finished', {
        projectId: this.projectId,
        agentRunId: wait.runId,
        toolCallId: executed?.result?.callId ?? null,
        tool: executed?.result?.tool ?? wait.tool,
        status: executed?.result?.status ?? executed?.status ?? 'unknown',
        durationMs: executed?.result?.execution?.durationMs ?? null,
      });
      this.services.messageBus?.publish?.('agent.run.finished', {
        projectId: this.projectId,
        agentRunId: wait.runId,
        status: settled.finalStatus,
        outcome: settledWork.outcome,
        verificationStatus: settledWork.status,
      });
    } catch {
      // Event delivery is best-effort.
    }
    if (this.services.observationRecorder && executed?.result) {
      try {
        this.services.observationRecorder.record({
          agentRunId: wait.runId,
          toolCallId: executed.result.callId ?? null,
          tool: executed.result.tool ?? wait.tool,
          status: executed.result.status ?? 'unknown',
          result: executed.result,
        });
      } catch {
        // Observation persistence is best-effort.
      }
    }
    const status = this._mapExecutionStatus(executed);
    const result = {
      status,
      toolStatus: executed.status,
      runId,
      waitId,
      agentRunId: wait.runId,
      executionId: executed.execution?.id ?? resumed.execution?.id ?? null,
      executionStatus: executed.execution?.status ?? null,
      verification: settledWork,
      outcome: settledWork.outcome,
      toolResult: redactStructuredSecrets(executed.result?.data?.content ?? null),
      error: redactStructuredSecrets(executed.result?.error ?? null),
    };
    let cleanup = null;
    try {
      cleanup = this.services.sessionLifecycle.closeForRun(wait.runId, {
        reason: 'agent_tool_approved',
      });
    } catch (error) {
      cleanup = {
        failures: [{
          code: error?.code ?? 'SESSION_CLEANUP_FAILED',
          message: error?.message ?? String(error),
        }],
      };
    }
    this._updateRun(runId, { status, result, cleanup });
    if (this.services.episodeRecorder
      && ['done', 'partial', 'failed', 'canceled'].includes(settled.finalStatus)) {
      try {
        const workflowId = this.db.prepare(
          'SELECT workflow_id FROM agent_tool_runs WHERE id = ? AND project_id = ?',
        ).get(runId, this.projectId)?.workflow_id ?? null;
        const episode = this.services.episodeRecorder.recordFromRun({
          agentRunId: wait.runId,
          workflowId,
        });
        if (!this.services.rootWorkflowService && episode?.id
          && typeof this.experienceLearningScheduler === 'function') {
          const run = this.db.prepare('SELECT question FROM agent_runs WHERE id = ? AND project_id = ?')
            .get(wait.runId, this.projectId);
          try {
            this.experienceLearningScheduler({
              episodeId: episode.id,
              agentRunId: wait.runId,
              provider,
              model,
              task: run?.question ?? '',
            });
          } catch {
            // Learning admission must never affect the approved task result.
          }
        }
      } catch {
        // Episode reconstruction is best-effort.
      }
    }
    return result;
  }

  async _runBackground({
    runId,
    workflowId = null,
    question,
    role,
    provider,
    model,
    toolBudget,
    workPlanTaskContext = {},
    identity,
    deviceId,
    controller,
  }) {
    this._updateRun(runId, { status: 'running' });
    const enclosingToolRun = this._runRow(runId);
    const workflowParentRunId = enclosingToolRun?.origin_run_id ?? null;
    try {
      const agent = this.runnerFactory
        ? this.runnerFactory({
          db: this.db,
          projectId: this.projectId,
          services: this.services,
          processInstanceId: this.processInstanceId,
          identity,
          deviceId,
          agentToolRunId: runId,
          workflowParentRunId,
          workflowId,
          rootWorkflowService: this.services.rootWorkflowService ?? null,
          settlementMode: 'explicit',
        })
        : new AgentRuntime({
          db: this.db,
          projectId: this.projectId,
          toolRuntime: this.services.toolRuntime,
          waitService: this.services.waitService,
          executionControl: this.services.executionControl,
          sessionLifecycle: this.services.sessionLifecycle,
          processInstanceId: this.processInstanceId,
          observationRecorder: this.services.observationRecorder ?? null,
          episodeRecorder: this.services.episodeRecorder ?? null,
          experienceService: this.services.experienceService ?? null,
          experienceWorkPlanEngine: this.services.experienceWorkPlanEngine ?? null,
          workPlanRuntime: this.services.workPlanRuntime ?? null,
          experienceLearningScheduler: this.experienceLearningScheduler,
          agentToolRunId: runId,
          workflowParentRunId,
          workflowId,
          rootWorkflowService: this.services.rootWorkflowService ?? null,
          settlementMode: 'explicit',
          messageBus: this.services.messageBus ?? undefined,
        });
      const result = await agent.run({
        question,
        provider,
        model,
        role,
        useTools: true,
        toolBudget,
        workPlanTaskContext,
        signal: controller?.signal ?? null,
      });
      const status = result.agentStatus === 'waiting_approval'
        ? 'waiting_approval'
        : result.agentStatus ?? 'failed';
      this._updateRun(runId, {
        agentRunId: result.agentRunId ?? null,
        status,
        result: {
          status,
          outcome: result.outcome ?? null,
          verification: result.verification ?? null,
          agentRunId: result.agentRunId ?? null,
          waitId: result.waitId ?? null,
          proposalId: result.wait?.proposalId ?? null,
          answer: typeof result.answer === 'string' ? result.answer : null,
          experienceIdsUsed: Array.isArray(result.experienceIdsUsed) ? result.experienceIdsUsed : [],
          workPlan: result.workPlan ? {
            planId: result.workPlan.planId ?? null,
            experienceId: result.workPlan.source?.experienceId ?? result.experienceIdsUsed?.[0] ?? null,
            stepCount: Array.isArray(result.workPlan.steps) ? result.workPlan.steps.length : 0,
          } : null,
          workPlanExecution: result.workPlanExecution ? {
            status: result.workPlanExecution.status ?? null,
            reason: result.workPlanExecution.reason ?? null,
            steps: (result.workPlanExecution.steps ?? []).map((step) => ({
              stepId: step.stepId,
              status: step.status,
              reason: step.reason ?? null,
              evidence: Array.isArray(step.evidence) ? step.evidence : [],
            })),
          } : null,
          used: result.used ?? null,
        },
        cleanup: result.sessionCleanup ?? null,
      });
      try {
        this.audit.append('agent.tool.run.finished', {
          runId,
          agentRunId: result.agentRunId ?? null,
          status,
        });
      } catch {
        // Query state is already durable.
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        this._reconcileAbortedRun(runId);
      } else {
        this._updateRun(runId, {
          status: 'failed',
          result: { status: 'failed', error: error?.message ?? String(error) },
          error: error?.message ?? String(error),
        });
      }
    } finally {
      if (controller && this.controllers?.get(runId) === controller) this.controllers.delete(runId);
    }
  }

  _reconcileAbortedRun(runId) {
    const run = this._runRow(runId);
    if (!run) return;
    let status = 'canceled';
    if (run.agent_run_id) {
      const claim = this.db.prepare(`
        SELECT status, error, evidence_json FROM agent_run_executions
        WHERE project_id = ? AND run_id = ?
        ORDER BY updated_at DESC LIMIT 1
      `).get(this.projectId, run.agent_run_id);
      if (claim?.status === 'settled') {
        const evidence = parseJson(claim.evidence_json, {});
        status = evidence?.toolStatus === 'failed' ? 'failed' : 'done';
      } else if (claim?.status === 'recovery_required') status = 'recovery_required';
      else if (claim?.status === 'unknown') status = 'unknown';
      else if (claim?.status === 'claimed' || claim?.status === 'started') status = 'unknown';
      else {
        const agentRun = this.db.prepare(
          'SELECT status FROM agent_runs WHERE id = ? AND project_id = ?',
        ).get(run.agent_run_id, this.projectId);
        status = agentRun?.status === 'failed' ? 'failed' : 'canceled';
      }
    }
    this._updateRun(runId, {
      status,
      result: { status, reason: 'NORMAL_SHUTDOWN' },
      error: status === 'unknown' ? 'PROCESS_EXITED_WITHOUT_CONFIRMED_RESULT' : null,
    });
  }

  close() {
    for (const controller of this.controllers.values()) {
      try { controller.abort(); } catch { /* already aborted */ }
    }
    for (const controller of this.approvalControllers?.values() ?? []) {
      try { controller.abort(); } catch { /* already aborted */ }
    }
    this.controllers.clear();
    this.approvalControllers?.clear();
  }

  _assertWaitAccess(wait, toolRunId, identity, deviceId) {
    const run = this._runRow(toolRunId);
    if (!run) fail('AGENT_TOOL_RUN_NOT_FOUND', 'Agent Run 不存在。');
    if (run.identity !== identity || (run.device_id ?? null) !== (deviceId ?? null)) {
      fail('AGENT_TOOL_RUN_FORBIDDEN', 'Agent Run 属于其他身份。');
    }
    if (run.agent_run_id && run.agent_run_id !== wait.runId) {
      fail('AGENT_TOOL_WAIT_MISMATCH', 'Wait 不属于该 Agent Run。');
    }
    if (wait.identity !== identity || (wait.deviceId ?? null) !== (deviceId ?? null)) {
      fail('AGENT_TOOL_WAIT_FORBIDDEN', 'Wait 属于其他身份。');
    }
  }

  _settleResumedRun(agentRunId, executed) {
    const loopStatus = executed?.status === 'succeeded'
      ? 'succeeded'
      : executed?.status === 'cancelled' ? 'cancelled' : 'failed';
    const work = verifyWork({
      db: this.db,
      projectId: this.projectId,
      agentRunId,
      loopStatus,
      toolResults: executed?.result ? [executed.result] : [],
    });
    const finalStatus = loopStatus === 'succeeded'
      ? 'done'
      : loopStatus === 'cancelled' ? 'canceled' : 'failed';
    try {
      this.services.waitService.settleRun({
        runId: agentRunId,
        status: finalStatus,
        outcome: work.outcome,
        technical: work.technical,
        verification: work,
      });
    } catch {
      // A raced/terminal run keeps its existing record; work evidence is still
      // returned to the caller.
    }
    return { work, finalStatus };
  }

  _mapExecutionStatus(value) {
    if (value?.status === 'cancelled' || value?.status === 'canceled') return 'canceled';
    if (value?.status === 'denied' || value?.action === 'denied') return 'denied';
    if (value?.action === 'recovery_required') return 'recovery_required';
    if (value?.action === 'unknown') return 'unknown';
    if (value?.action === 'already_settled') {
      return value.execution?.evidence?.toolStatus === 'failed' ? 'failed' : 'done';
    }
    if (value?.action === 'in_progress') return 'unknown';
    const confirmedToolFailure = value?.result?.execution?.state === 'confirmed_failed'
      || value?.result?.execution?.outcome === 'confirmed_failure'
      || value?.execution?.evidence?.toolStatus === 'failed';
    if (confirmedToolFailure) return 'failed';
    const executionStatus = value?.execution?.status ?? value?.settleStatus ?? null;
    if (executionStatus === 'unknown') return 'unknown';
    if (executionStatus === 'recovery_required') return 'recovery_required';
    if (value?.status === 'ready_to_execute' && value?.result?.status === 'succeeded') {
      return 'done';
    }
    if (value?.status === 'already_settled') {
      return value.execution?.evidence?.toolStatus === 'failed' ? 'failed' : 'done';
    }
    if (executionStatus === 'settled') {
      return value?.status === 'failed'
        || value?.result?.status === 'failed'
        || value?.execution?.evidence?.toolStatus === 'failed'
        ? 'failed'
        : 'done';
    }
    if (value?.status === 'succeeded') return 'done';
    if (value?.status === 'partial') return 'partial';
    if (value?.status === 'unknown') return 'unknown';
    if (value?.status === 'failed') return 'failed';
    return 'failed';
  }

  _operation(requestId) {
    return this.db.prepare(`
      SELECT * FROM agent_tool_operations
      WHERE project_id = ? AND request_id = ?
    `).get(this.projectId, requestId);
  }

  _assertSameParams(row, paramsHash, operation) {
    if (row.operation !== operation) {
      fail('IDEMPOTENCY_CONFLICT', '同一 requestId 已用于不同操作。', {
        existingOperation: row.operation,
      });
    }
    if (row.params_hash !== paramsHash) {
      fail('IDEMPOTENCY_CONFLICT', '同一 requestId 使用了不同参数。');
    }
  }

  _beginOperation({ requestId, operation, runId, waitId, paramsHash }) {
    return runInTransaction(this.db, () => {
      const existing = this._operation(requestId);
      if (existing) {
        this._assertSameParams(existing, paramsHash, operation);
        if (existing.status === 'in_progress') {
          return { replay: false, inProgress: true };
        }
        return {
          replay: true,
          value: {
            ...(parseJson(existing.result_json, {})),
            idempotentReplay: true,
            operationStatus: existing.status,
            error: existing.error ?? null,
          },
        };
      }
      const at = this.now();
      this.db.prepare(`
        INSERT INTO agent_tool_operations
          (project_id, request_id, operation, run_id, wait_id, params_hash,
           status, result_json, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'in_progress', NULL, NULL, ?, ?)
      `).run(this.projectId, requestId, operation, runId, waitId, paramsHash, at, at);
      return { replay: false, inProgress: false };
    });
  }

  _finishOperation(requestId, status, result) {
    const at = this.now();
    const errorValue = result?.message ?? result?.error ?? null;
    const errorText = errorValue == null
      ? null
      : typeof errorValue === 'string'
        ? redactSecrets(errorValue)
        : errorValue instanceof Error
          ? redactSecrets(errorValue.message)
          : redactSecrets(JSON.stringify(redactStructuredSecrets(errorValue)) ?? String(errorValue));
    this.db.prepare(`
      UPDATE agent_tool_operations
      SET status = ?, result_json = ?, error = ?, updated_at = ?
      WHERE project_id = ? AND request_id = ?
    `).run(
      status,
      result == null ? null : JSON.stringify(redactStructuredSecrets(result)),
      errorText,
      at,
      this.projectId,
      requestId,
    );
  }

  _runRow(runId) {
    return this.db.prepare(`
      SELECT * FROM agent_tool_runs WHERE id = ? AND project_id = ?
    `).get(runId, this.projectId);
  }

  _updateRun(runId, {
    agentRunId = null,
    status = null,
    result = null,
    cleanup = null,
    error = null,
  } = {}) {
    const current = this._runRow(runId);
    if (!current) return;
    this.db.prepare(`
      UPDATE agent_tool_runs
      SET agent_run_id = COALESCE(?, agent_run_id),
          status = COALESCE(?, status),
          result_json = COALESCE(?, result_json),
          cleanup_json = COALESCE(?, cleanup_json),
          error = ?,
          updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(
      agentRunId,
      status,
      result == null ? null : JSON.stringify(redactStructuredSecrets(result)),
      cleanup == null ? null : JSON.stringify(redactStructuredSecrets(cleanup)),
      error == null ? null : redactSecrets(String(error)),
      this.now(),
      runId,
      this.projectId,
    );
  }

  _waitView(wait) {
    let proposal = null;
    if (wait.proposalId && this.services.editService?.getProposal) {
      try {
        const value = this.services.editService.getProposal(wait.proposalId);
        proposal = {
          proposalId: value.proposalId,
          status: value.status,
          rationale: String(value.rationale ?? '').slice(0, 1200),
          operations: (value.operations ?? []).slice(0, 50).map((operation) => ({
            id: operation.id,
            op: operation.op,
            locator: operation.locator,
            before: String(operation.before ?? '').slice(0, 1800),
            after: String(operation.after ?? '').slice(0, 1800),
            reviewStatus: operation.reviewStatus ?? 'pending',
          })),
        };
      } catch {
        proposal = null;
      }
    }
    return {
      waitId: wait.id,
      runId: wait.runId,
      status: wait.status,
      tool: wait.tool,
      modelCallId: wait.modelCallId,
      approvalKind: wait.approvalKind,
      commandSummary: wait.commandSummary ?? null,
      proposal,
      proposalId: wait.proposalId ?? null,
      transactionId: wait.transactionId ?? null,
      expiresAt: wait.expiresAt,
      identity: wait.identity,
      deviceId: wait.deviceId ?? null,
    };
  }
}

/**
 * Startup reconciliation for INT-F04 projections. This never executes a
 * Handler; it only maps existing B2/B3/B4.4 evidence into agent_tool_runs and
 * agent_tool_operations.
 */
export function reconcileAgentToolState({
  db,
  projectId,
  blocked = false,
  now = () => Date.now(),
} = {}) {
  if (!db || !projectId) throw new Error('reconcileAgentToolState 参数不完整。');
  const at = now();
  const runs = db.prepare(`
    SELECT * FROM agent_tool_runs
    WHERE project_id = ? AND status IN ('queued','running','waiting_approval')
  `).all(projectId);
  let recoveredRuns = 0;
  let recoveredOperations = 0;

  for (const run of runs) {
    let status = null;
    let error = null;
    if (!run.agent_run_id) {
      status = blocked ? 'canceled' : 'expired';
      error = blocked ? 'KILL_RECOVERY' : 'PROCESS_EXITED_BEFORE_START';
    } else {
      const claim = db.prepare(`
        SELECT status, error, evidence_json FROM agent_run_executions
        WHERE project_id = ? AND run_id = ?
        ORDER BY updated_at DESC LIMIT 1
      `).get(projectId, run.agent_run_id);
      const wait = db.prepare(`
        SELECT status FROM agent_run_waits
        WHERE project_id = ? AND run_id = ?
        ORDER BY created_at DESC LIMIT 1
      `).get(projectId, run.agent_run_id);
      const agentRun = db.prepare(
        'SELECT status FROM agent_runs WHERE id = ? AND project_id = ?',
      ).get(run.agent_run_id, projectId);

      if (claim?.status === 'settled') {
        const evidence = parseJson(claim.evidence_json, {});
        status = evidence?.toolStatus === 'failed' ? 'failed' : 'done';
      } else if (claim?.status === 'recovery_required') {
        status = 'recovery_required';
        error = claim.error ?? 'RECOVERY_REQUIRED';
      } else if (claim?.status === 'unknown') {
        status = 'unknown';
        error = claim.error ?? 'EXECUTION_UNKNOWN';
      } else if (claim?.status === 'canceled') {
        status = 'canceled';
      } else if (claim) {
        status = 'unknown';
        error = claim.error ?? 'PROCESS_EXITED';
      } else if (wait?.status === 'canceled') {
        status = 'canceled';
      } else if (wait?.status === 'expired') {
        status = 'expired';
      } else if (wait?.status === 'denied') {
        status = 'denied';
      } else if (agentRun?.status === 'failed') {
        status = 'failed';
      } else if (agentRun?.status === 'canceled') {
        status = 'canceled';
      } else if (agentRun?.status === 'done') {
        status = 'done';
      } else if (agentRun?.status === 'partial') {
        status = 'partial';
      } else {
        status = 'unknown';
        error = 'PROCESS_EXITED_WITHOUT_EVIDENCE';
      }
    }
    if (status) {
      db.prepare(`
        UPDATE agent_tool_runs
        SET status = ?, error = COALESCE(?, error), updated_at = ?
        WHERE project_id = ? AND id = ?
      `).run(status, error, at, projectId, run.id);
      recoveredRuns += 1;
    }
  }

  const operations = db.prepare(`
    SELECT * FROM agent_tool_operations
    WHERE project_id = ? AND status = 'in_progress'
  `).all(projectId);
  for (const operation of operations) {
    const run = operation.run_id
      ? db.prepare(
        'SELECT * FROM agent_tool_runs WHERE id = ? AND project_id = ?',
      ).get(operation.run_id, projectId)
      : null;
    const wait = operation.wait_id
      ? db.prepare(
        'SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?',
      ).get(operation.wait_id, projectId)
      : (run?.agent_run_id
        ? db.prepare(`
          SELECT * FROM agent_run_waits
          WHERE project_id = ? AND run_id = ?
          ORDER BY created_at DESC LIMIT 1
        `).get(projectId, run.agent_run_id)
        : null);
    let status = 'unknown';
    let detail = null;
    if (run?.agent_run_id || wait?.run_id) {
      const agentRunId = run?.agent_run_id ?? wait.run_id;
      const claim = db.prepare(`
        SELECT status, error FROM agent_run_executions
        WHERE project_id = ? AND run_id = ?
        ORDER BY updated_at DESC LIMIT 1
      `).get(projectId, agentRunId);
      if (claim?.status === 'settled') {
        status = 'settled';
      } else if (claim?.status === 'recovery_required') {
        status = 'recovery_required';
        detail = claim.error ?? 'RECOVERY_REQUIRED';
      } else if (claim?.status === 'unknown') {
        status = 'unknown';
        detail = claim.error ?? 'EXECUTION_UNKNOWN';
      } else if (wait?.status === 'pending') {
        status = 'failed';
        detail = 'OPERATION_NOT_EXECUTED';
      } else if (['denied', 'canceled', 'expired'].includes(wait?.status)) {
        status = 'failed';
        detail = `WAIT_${String(wait.status).toUpperCase()}`;
      } else {
        status = 'unknown';
        detail = 'OPERATION_RECONCILIATION_INCOMPLETE';
      }
    }
    db.prepare(`
      UPDATE agent_tool_operations
      SET status = ?, error = ?, updated_at = ?
      WHERE project_id = ? AND request_id = ?
    `).run(status, detail, at, projectId, operation.request_id);
    recoveredOperations += 1;
  }

  return { recoveredRuns, recoveredOperations };
}

export function createAgentToolService(options) {
  return new AgentToolService(options);
}
