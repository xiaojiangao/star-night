import { randomUUID } from 'node:crypto';

import { runToolLoop, toolArgsHash } from './agent-tool-loop.js';
import { createDefaultContextManager } from './context-manager.js';
import { MessageBus } from './message-bus.js';
import { ask } from './runtime.js';
import { createRoleRegistry } from './roles.js';
import { redactSecrets } from './secrets.js';
import { assertTransition } from './state-machine.js';
import { combineOutcome, verifyWork } from './work-verification.js';
import { routeExperienceExecution } from './experience-execution-router.js';
import { classifyExperienceFingerprintMatch } from './experience-fingerprint.js';

const STATUS_MAP = {
  verified: 'done',
  partial: 'partial',
  not_found: 'partial',
  failed: 'failed',
};

function parseJson(value) {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * AgentRuntime (M0-A): one bounded Query Agent. It composes the knowledge,
 * memory, context, model and verification contracts, records an agent_runs row
 * and enforces a step/memory budget. Multi-agent topologies arrive in M2; they
 * must reuse this path rather than bypass it.
 */
export class AgentRuntime {
  constructor({
    db,
    projectId,
    knowledge = null,
    fileDiscovery = null,
    pendingStore = null,
    memoryService = null,
    contextManager = createDefaultContextManager(),
    messageBus = new MessageBus(),
    roles = createRoleRegistry(),
    defaultRole = 'query',
    budget = null,
    toolRuntime = null,
    capabilityRuntime = null,
    waitService = null,
    processInstanceId = null,
    executionControl = null,
    sessionLifecycle = null,
    observationRecorder = null,
    episodeRecorder = null,
    experienceService = null,
    experienceLearningScheduler = null,
    agentToolRunId = null,
    workflowParentRunId = null,
    workflowId = null,
    rootWorkflowService = null,
    settlementMode = 'automatic',
  }) {
    if (!db) throw new Error('AgentRuntime 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.knowledge = knowledge;
    this.fileDiscovery = fileDiscovery;
    this.pendingStore = pendingStore;
    this.memoryService = memoryService;
    this.contextManager = contextManager;
    this.messageBus = messageBus;
    this.roles = roles;
    this.defaultRole = defaultRole;
    this.budgetOverride = budget;
    this.toolRuntime = toolRuntime;
    this.capabilityRuntime = capabilityRuntime;
    this.waitService = waitService;
    this.processInstanceId = processInstanceId;
    this.executionControl = executionControl;
    this.sessionLifecycle = sessionLifecycle;
    this.observationRecorder = observationRecorder;
    this.episodeRecorder = episodeRecorder;
    this.experienceService = experienceService;
    this.experienceLearningScheduler = experienceLearningScheduler;
    // Capture enclosing workflow context before the AgentToolRun projection is settled.
    this.agentToolRunId = agentToolRunId;
    this.workflowParentRunId = workflowParentRunId;
    this.workflowId = workflowId;
    this.rootWorkflowService = rootWorkflowService;
    this.settlementMode = settlementMode;
  }

  async run({
    question,
    provider,
    model = null,
    limit = 8,
    systemRules = '',
    filePath = null,
    collections = null,
    assumption = null,
    scopeLabel = '当前项目',
    history = [],
    sessionId = null,
    role = this.defaultRole,
    stream = false,
    onToken = null,
    signal = null,
    useTools = false,
    toolBudget = null,
    experienceFingerprint = null,
    experienceExecutionPlan = null,
    experienceMatchDecision = null,
    experienceMatchScore = 0,
    experienceTaskContext = null,
  }) {
    const roleSpec = this.roles.get(role);
    if (this.executionControl) {
      this.executionControl.assertExecutionAllowed({ action: 'agent.run' });
    }
    const budget = this.budgetOverride ?? {
      maxSteps: roleSpec.maxSteps,
      maxMemories: roleSpec.maxMemories,
      maxToolCalls: roleSpec.maxToolCalls,
    };
    const toolBudgetValue = toolBudget ?? { maxSteps: 12, maxToolCalls: 20 };
    const combinedRules = [roleSpec.systemRules, systemRules]
      .filter(Boolean)
      .join('\n\n');

    const agentRunId = randomUUID();
    const startedAt = Date.now();
    const workflowId = this.workflowId ?? (this.rootWorkflowService ? randomUUID() : null);
    if (this.rootWorkflowService && workflowId && !this.rootWorkflowService.get(workflowId)) {
      this.rootWorkflowService.create({
        workflowId,
        workflowType: useTools ? 'agent_tool' : 'agent_run',
      });
    }
    this.workflowId = workflowId;
    this.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, verify_spec, budget,
         question, model, provider, workflow_id, created_at)
      VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      agentRunId,
      this.projectId,
      roleSpec.name,
      JSON.stringify(useTools ? {
        kind: 'tool-loop',
        requireSupported: false,
      } : {
        kind: 'citation-support',
        requireSupported: true,
        requireQuoteInSource: true,
      }),
      JSON.stringify(useTools ? toolBudgetValue : budget),
      redactSecrets(question),
      model == null ? null : String(model),
      provider?.name == null ? null : String(provider.name),
      workflowId,
      startedAt,
    );
    if (this.rootWorkflowService && workflowId) {
      this.rootWorkflowService.attachAgentRun(workflowId, agentRunId, {
        root: !this.workflowParentRunId,
      });
    }

    let experienceShadowMatch = null;
    try {
      if (experienceFingerprint && typeof this.experienceService?.prepareShadowMatch === 'function') {
        try {
          experienceShadowMatch = this.experienceService.prepareShadowMatch({
            task: question,
            taskFingerprint: experienceFingerprint,
          });
        } catch {
          // Shadow matching is observational only and must never block work.
          experienceShadowMatch = { mode: 'shadow', skipped: true, reason: 'shadow_match_failed' };
        }
      }
      if (useTools) {
        if (!this.toolRuntime) {
          throw new Error('AgentRuntime 启用工具循环时需要注入 toolRuntime。');
        }
        if (stream) {
          throw new Error('工具循环暂不支持流式输出。');
        }
        this.messageBus?.publish?.('agent.run.started', {
          projectId: this.projectId,
          agentRunId,
          role: roleSpec.name,
          toolBudget: toolBudgetValue,
        });

        if (experienceExecutionPlan && this.capabilityRuntime
          && this.capabilityRuntime.toolRuntime === this.toolRuntime) {
          const shadowDecision = experienceShadowMatch?.decisions?.find(
            (item) => item.experienceId === experienceExecutionPlan.experienceId
              && item.decision === 'shadow_candidate',
          );
          const exactMatch = shadowDecision
            ? classifyExperienceFingerprintMatch(experienceFingerprint, shadowDecision)
            : null;
          const effectiveMatchDecision = experienceMatchDecision ?? exactMatch?.decision ?? null;
          const effectiveMatchScore = shadowDecision
            ? Math.min(Number(experienceMatchScore) || shadowDecision.score, shadowDecision.score)
            : 0;
          const route = routeExperienceExecution({
            matchDecision: shadowDecision ? effectiveMatchDecision : null,
            matchScore: effectiveMatchScore,
            plan: experienceExecutionPlan,
            availableCapabilityIds: this.capabilityRuntime.listCapabilityIds(),
            taskProjectId: this.projectId,
          });
          if (route.mode === 'deterministic' || route.mode === 'hybrid') {
            const experienceItem = {
              id: experienceExecutionPlan.experienceId,
              version: experienceExecutionPlan.experienceVersion,
            };
            const planExperienceContext = {
              items: [experienceItem],
              experienceIds: [experienceItem.id],
            };
            this._recordExperienceRetrieved(planExperienceContext, agentRunId);
            this._recordExperiencePresented(planExperienceContext, [experienceItem.id], agentRunId);
            const execution = await this.capabilityRuntime.executePlan({
              plan: experienceExecutionPlan,
              taskContext: experienceTaskContext,
              toolContext: this.toolRuntime.createContext({
                runId: agentRunId,
                traceId: agentRunId,
                agentRole: roleSpec.name,
                signal,
              }),
              signal,
              onToolResult: (toolResult) => {
                try {
                  this.observationRecorder?.record({
                    agentRunId,
                    toolCallId: toolResult?.callId ?? null,
                    tool: toolResult?.tool ?? null,
                    status: toolResult?.status ?? 'unknown',
                    result: toolResult,
                  });
                } catch {
                  // Observation persistence is best-effort.
                }
                try {
                  this.messageBus?.publish?.('tool.call.finished', {
                    projectId: this.projectId,
                    agentRunId,
                    toolCallId: toolResult?.callId ?? null,
                    tool: toolResult?.tool ?? null,
                    status: toolResult?.status ?? 'unknown',
                    durationMs: toolResult?.execution?.durationMs ?? null,
                  });
                } catch {
                  // Event delivery is best-effort.
                }
              },
            });
            const toolResults = execution.steps
              .map((step) => step.toolResult)
              .filter(Boolean);
            const used = {
              steps: execution.steps.length,
              memories: 0,
              toolCalls: toolResults.length,
            };
            const loopStatus = ({
              succeeded: 'succeeded',
              partial: 'partial',
              failed: 'failed',
              cancelled: 'cancelled',
              waiting_approval: 'failed',
              blocked: 'failed',
            })[execution.status] ?? 'failed';
            let work = execution.status === 'waiting_approval'
              ? {
                technical: {
                  status: 'blocked',
                  checks: [{ name: 'experience_step_approval', ok: false }],
                  evidenceRefs: [`agent_run:${agentRunId}`],
                  verifiedAt: Date.now(),
                  transactions: [],
                },
                acceptance: null,
                outcome: 'blocked',
                status: 'blocked',
                checks: [{ name: 'experience_step_approval', ok: false }],
                evidenceRefs: [`agent_run:${agentRunId}`],
                verifiedAt: Date.now(),
              }
              : verifyWork({
                db: this.db,
                projectId: this.projectId,
                agentRunId,
                loopStatus,
                toolResults,
              });
            const eepIndependentlyVerified = execution.status === 'succeeded'
              && execution.steps.length > 0
              && execution.steps.every((step) => step.status === 'verified');
            if (eepIndependentlyVerified && work.technical?.status === 'unverified') {
              const verificationCheck = {
                name: 'experience_capability_independent_verification',
                ok: true,
                detail: 'Every EEP step passed its Capability-owned independent verifier.',
                evidenceRefs: toolResults.map((item) => item?.callId).filter(Boolean).map((id) => `tool_call:${id}`),
              };
              const technical = {
                ...work.technical,
                status: 'verified',
                checks: [...work.technical.checks, verificationCheck],
                evidenceRefs: [...new Set([
                  ...work.technical.evidenceRefs,
                  ...verificationCheck.evidenceRefs,
                ])],
                verifiedAt: Date.now(),
              };
              work = {
                ...work,
                technical,
                status: 'verified',
                checks: technical.checks,
                evidenceRefs: technical.evidenceRefs,
                outcome: combineOutcome({
                  loopStatus: 'succeeded',
                  technical,
                  acceptance: work.acceptance,
                }),
              };
            }
            const finalStatus = ({
              succeeded: 'done',
              partial: 'partial',
              failed: 'failed',
              cancelled: 'canceled',
              waiting_approval: 'partial',
              blocked: 'partial',
            })[execution.status] ?? 'failed';
            const verifiedSummaries = execution.steps
              .filter((step) => step.status === 'verified')
              .map((step) => step.verificationSummary || step.expectedOutcome)
              .filter((summary) => typeof summary === 'string' && summary.trim());
            const answer = execution.status === 'succeeded'
              ? [
                `Experience plan completed and independently verified (${execution.steps.length} steps).`,
                ...verifiedSummaries.map((summary) => `- ${summary}`),
              ].join('\\n')
              : `Experience plan stopped: ${execution.reason ?? execution.status}.`;
            assertTransition('agent_run', 'running', finalStatus);
            this.db.prepare(`
              UPDATE agent_runs
              SET status = ?, used = ?, outcome = ?, technical_verification = ?,
                  verification = ?, trace_id = ?, answer = ?, finished_at = ?
              WHERE id = ? AND status = 'running'
            `).run(
              finalStatus,
              JSON.stringify(used),
              work.outcome,
              JSON.stringify(work.technical),
              JSON.stringify(work),
              agentRunId,
              redactSecrets(answer),
              Date.now(),
              agentRunId,
            );
            try {
              this.messageBus?.publish?.('agent.run.finished', {
                projectId: this.projectId,
                agentRunId,
                status: finalStatus,
                outcome: work.outcome,
                verificationStatus: work.status,
              });
            } catch {
              // Event delivery is best-effort.
            }
            this._recordExperienceOutcomes(planExperienceContext, [experienceItem.id], agentRunId, {
              outcome: work.outcome,
              verificationStatus: work.status,
            });
            let episode = null;
            try {
              episode = this.episodeRecorder?.recordFromRun({
                agentRunId,
                agentToolRunId: this.agentToolRunId,
                workflowParentRunId: this.workflowParentRunId,
                workflowId: this.workflowId,
              }) ?? null;
            } catch {
              // Episode reconstruction must not fail the completed run.
            }
            this._scheduleExperienceLearning({
              episode,
              agentRunId,
              provider,
              model,
              task: question,
              outcome: work.outcome,
            });
            return {
              status: execution.status,
              text: answer,
              answer,
              verification: work,
              outcome: work.outcome,
              experienceExecution: { route, ...execution },
              experienceIdsUsed: [experienceExecutionPlan.experienceId],
              experienceShadowMatch,
              agentRunId,
              episodeId: episode?.id ?? null,
              agentStatus: finalStatus,
              role: roleSpec.name,
              budget: toolBudgetValue,
              used,
              sessionCleanup: this._cleanupRunSessions(agentRunId),
            };
          }
        }
        let experienceContext = null;
        const experienceUsageEvents = [];
        if (this.experienceService) {
          try {
            experienceContext = typeof this.experienceService.prepareForTask === 'function'
              ? await this.experienceService.prepareForTask({
                task: question, stage: 'understand', provider, model, signal,
              })
              : this.experienceService.prepare({ task: question, stage: 'understand' });
            this._recordExperienceRetrieved(experienceContext, agentRunId);
          } catch {
            experienceContext = null;
          }
        }
        const loop = await runToolLoop({
          question,
          provider,
          toolRuntime: this.toolRuntime,
          model,
          systemRules: combinedRules,
          history,
          role: roleSpec.name,
          maxSteps: toolBudgetValue.maxSteps,
          maxToolCalls: toolBudgetValue.maxToolCalls,
          runId: agentRunId,
          traceId: agentRunId,
          signal,
          onToolResult: (toolResult) => {
            try {
              this.observationRecorder?.record({
                agentRunId,
                toolCallId: toolResult?.callId ?? null,
                tool: toolResult?.tool ?? null,
                status: toolResult?.status ?? 'unknown',
                result: toolResult,
              });
            } catch {
              // Observation persistence is best-effort.
            }
            try {
              this.messageBus?.publish?.('tool.call.finished', {
                projectId: this.projectId,
                agentRunId,
                toolCallId: toolResult?.callId ?? null,
                tool: toolResult?.tool ?? null,
                status: toolResult?.status ?? 'unknown',
                durationMs: toolResult?.execution?.durationMs ?? null,
              });
            } catch {
              // Event delivery is best-effort.
            }
          },
          experienceContext,
          onExperiencePresented: (presentedIds) => {
            this._recordExperiencePresented(experienceContext, presentedIds, agentRunId);
          },
          onExperienceUsage: (event) => {
            const item = this._experienceItems(experienceContext).find((candidate) => candidate.id === event?.experienceId);
            if (!item || !['adopted', 'executed'].includes(event?.stage)) return;
            experienceUsageEvents.push({
              experienceId: item.id,
              stage: event.stage,
              decision: event.decision ?? null,
              detail: { status: event.detail?.status ?? null },
            });
            const detail = { ...(event.detail ?? {}) };
            for (const key of ['strategy', 'rationale']) {
              if (typeof detail[key] === 'string') detail[key] = redactSecrets(detail[key]);
            }
            this._recordExperienceStage(item, agentRunId, {
              stage: event.stage,
              decision: event.decision ?? null,
              detail,
              idempotencySuffix: event.idempotencySuffix ?? null,
            });
          },
        });
        const used = {
          steps: loop.steps,
          memories: 0,
          toolCalls: loop.toolCalls,
          toolFailures: loop.toolFailures ?? 0,
        };
        if (loop.status === 'waiting_approval') {
          if (!this.waitService) {
            throw new Error('AgentRuntime 进入 waiting_approval 需要 waitService。');
          }
          if (!this.processInstanceId) {
            throw new Error('AgentRuntime 进入 waiting_approval 需要 processInstanceId。');
          }
          const approval = loop.wait;
          if (!approval || !['apply', 'save'].includes(approval.kind)) {
            throw new Error('ToolRuntime 返回了无效的审批描述。');
          }
          const controlState = this.executionControl
            ? this.executionControl.assertExecutionAllowed({ action: 'wait.create' })
            : null;
          const wait = this.waitService.createPending({
            runId: agentRunId,
            tool: loop.pendingCall.name,
            toolVersion: loop.pendingCall.toolVersion,
            modelCallId: loop.pendingCall.callId,
            argsHash: toolArgsHash(loop.pendingCall.arguments),
            approval,
            conversation: loop.checkpoint,
            counters: {
              steps: loop.steps,
              toolCalls: loop.toolCalls,
              toolFailures: loop.toolFailures ?? 0,
              usage: loop.usage,
            },
            identity: this.toolRuntime.identity,
            deviceId: this.toolRuntime.deviceId,
            processInstanceId: this.processInstanceId,
            ...(controlState ? { controlGeneration: controlState.generation } : {}),
          });
          const blockedTechnical = {
            status: 'blocked',
            checks: [{ name: 'loop_status', ok: false, detail: 'waiting_approval' }],
            evidenceRefs: [`agent_run:${agentRunId}`],
            verifiedAt: Date.now(),
            transactions: [],
          };
          const blockedVerification = {
            technical: blockedTechnical,
            acceptance: null,
            outcome: 'blocked',
            status: 'blocked',
            checks: blockedTechnical.checks,
            evidenceRefs: blockedTechnical.evidenceRefs,
            verifiedAt: blockedTechnical.verifiedAt,
          };
          this.db.prepare(`
            UPDATE agent_runs
            SET status = 'waiting_approval', outcome = 'blocked',
                technical_verification = ?, verification = ?
            WHERE id = ? AND status = 'running'
          `).run(
            JSON.stringify(blockedTechnical),
            JSON.stringify(blockedVerification),
            agentRunId,
          );
          try {
            this.messageBus?.publish?.('agent.run.waiting_approval', {
              projectId: this.projectId,
              agentRunId,
              waitId: wait.id,
              tool: loop.pendingCall?.name ?? null,
            });
          } catch {
            // Event delivery is best-effort.
          }
          return {
            ...loop,
            answer: loop.text,
            verification: blockedVerification,
            outcome: 'blocked',
            agentRunId,
            agentStatus: 'waiting_approval',
            waitId: wait.id,
            wait,
            role: roleSpec.name,
            budget: toolBudgetValue,
            used,
            experienceShadowMatch,
          };
        }
        const statuses = {
          succeeded: 'done',
          partial: 'partial',
          failed: 'failed',
          cancelled: 'canceled',
        };
        const finalStatus = statuses[loop.status] ?? 'failed';
        const work = verifyWork({
          db: this.db,
          projectId: this.projectId,
          agentRunId,
          loopStatus: loop.status,
          toolResults: loop.toolResults ?? [],
        });
        assertTransition('agent_run', 'running', finalStatus);
        this.db.prepare(`
          UPDATE agent_runs
          SET status = ?, used = ?, outcome = ?, technical_verification = ?,
              verification = ?, trace_id = ?, answer = ?, finished_at = ?
          WHERE id = ? AND status = 'running'
        `).run(
          finalStatus,
          JSON.stringify(used),
          work.outcome,
          JSON.stringify(work.technical),
          JSON.stringify(work),
          agentRunId,
          redactSecrets(loop.text ?? ''),
          Date.now(),
          agentRunId,
        );

        try {
          this.messageBus?.publish?.('agent.run.finished', {
            projectId: this.projectId,
            agentRunId,
            status: finalStatus,
            outcome: work.outcome,
            verificationStatus: work.status,
          });
        } catch {
          // Event delivery is best-effort.
        }
        this._recordExperienceOutcomes(
          experienceContext,
          loop.experienceIdsPresented,
          agentRunId,
          { outcome: work.outcome, verificationStatus: work.status },
        );
        let episode = null;
        try {
          episode = this.episodeRecorder?.recordFromRun({
            agentRunId,
            agentToolRunId: this.agentToolRunId,
            workflowParentRunId: this.workflowParentRunId,
            workflowId: this.workflowId,
          }) ?? null;
        } catch {
          // Episode reconstruction must not fail the completed run.
        }
        this._scheduleExperienceLearning({ episode, agentRunId, provider, model, task: question, outcome: work.outcome });
        return {
          ...loop,
          answer: loop.text,
          verification: work,
          outcome: work.outcome,
          agentRunId,
          episodeId: episode?.id ?? null,
          agentStatus: finalStatus,
          role: roleSpec.name,
          budget: toolBudgetValue,
          used,
          experienceShadowMatch,
          experienceUsageEvents,
          experienceRetrievalDiagnostics: experienceContext?.retrievalDiagnostics ?? null,
          sessionCleanup: this._cleanupRunSessions(agentRunId),
        };
      }

      let askExperienceContext = null;
      if (this.experienceService) {
        try {
          askExperienceContext = typeof this.experienceService.prepareForTask === 'function'
            ? await this.experienceService.prepareForTask({
              task: question, stage: 'understand', provider, model, signal,
            })
            : this.experienceService.prepare({ task: question, stage: 'understand' });
          this._recordExperienceRetrieved(askExperienceContext, agentRunId);
        } catch {
          askExperienceContext = null;
        }
      }
      const result = await ask({
        db: this.db,
        projectId: this.projectId,
        question,
        provider,
        model,
        limit,
        systemRules: combinedRules,
        filePath,
        collections,
        assumption,
        scopeLabel,
        history,
        experiences: askExperienceContext?.items ?? [],
        knowledge: this.knowledge,
        fileDiscovery: this.fileDiscovery,
        pendingStore: this.pendingStore,
        sessionId,
        memoryService: this.memoryService,
        contextManager: this.contextManager,
        messageBus: this.messageBus,
        stream,
        onToken,
        signal,
      });

      const used = {
        steps: result.stepCount ?? 0,
        memories: result.memories?.length ?? 0,
        toolCalls: 0,
      };
      const status = STATUS_MAP[result.verification?.status] || 'failed';
      const finalStatus = used.steps > budget.maxSteps ? 'partial' : status;
      assertTransition('agent_run', 'running', finalStatus);
      const presentedIds = result.experienceIds ?? askExperienceContext?.experienceIds ?? [];
      this._recordExperiencePresented(askExperienceContext, presentedIds, agentRunId);
      this._recordExperienceOutcomes(askExperienceContext, presentedIds, agentRunId, {
        outcome: result.verification?.status ?? finalStatus,
        verificationStatus: result.verification?.status ?? null,
      });

      this.db.prepare(`
        UPDATE agent_runs
        SET run_id = ?, status = ?, used = ?, trace_id = ?, answer = ?, finished_at = ?
        WHERE id = ? AND status = 'running'
      `).run(
        result.runId,
        finalStatus,
        JSON.stringify(used),
        result.runId,
        redactSecrets(result.answer ?? ''),
        Date.now(),
        agentRunId,
      );
      let askEpisode = null;
      try {
        askEpisode = this.episodeRecorder?.recordFromRun({ agentRunId }) ?? null;
      } catch {
        // Episode reconstruction must not fail the completed run.
      }
      this._scheduleExperienceLearning({
        episode: askEpisode, agentRunId, provider, model, task: question,
        outcome: finalStatus === 'done' ? 'success' : finalStatus === 'partial' ? 'partial_success' : 'unverified',
      });

      return {
        ...result,
        episodeId: askEpisode?.id ?? null,
        agentRunId,
        agentStatus: finalStatus,
        role: roleSpec.name,
        budget,
        used,
        experienceShadowMatch,
        sessionCleanup: this._cleanupRunSessions(agentRunId),
      };
    } catch (err) {
      const aborted = err.name === 'AbortError' || /abort/i.test(err.message);
      const status = aborted ? 'canceled' : 'failed';
      try {
        assertTransition('agent_run', 'running', status);
        this.db.prepare(`
          UPDATE agent_runs SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'
        `).run(status, Date.now(), agentRunId);
      } catch {
        // The run may already have reached a terminal state.
      }
      let failureEpisode = null;
      try {
        failureEpisode = this.episodeRecorder?.recordFromRun({
          agentRunId,
          agentToolRunId: this.agentToolRunId,
          workflowParentRunId: this.workflowParentRunId,
          workflowId: this.workflowId,
        }) ?? null;
      } catch {
        // Preserve failure evidence when the immutable Episode can be reconstructed.
      }
      this._scheduleExperienceLearning({
        episode: failureEpisode,
        agentRunId,
        provider,
        model,
        task: question,
        outcome: aborted ? 'blocked' : 'failed',
      });
      this._cleanupRunSessions(agentRunId);
      throw err;
    }
  }

  _scheduleExperienceLearning({ episode, agentRunId, provider, model, task, outcome = 'unverified' }) {
    if (!episode?.id) return;
    if (this.rootWorkflowService) {
      if (this.settlementMode === 'automatic' && !this.agentToolRunId && this.workflowId) {
        try {
          const settlement = this.rootWorkflowService.settle({
            workflowId: this.workflowId,
            outcome,
            trigger: 'runtime_terminal',
          });
          if (settlement.learningReady
            && typeof this.experienceLearningScheduler === 'function') {
            this.experienceLearningScheduler({
              settlementId: settlement.id,
              workflowId: this.workflowId,
              agentRunId,
              task,
              provider,
              model,
            });
          }
        } catch {
          // Settlement failure is diagnostic state and must not fail delivered work.
        }
      }
      return;
    }
    if (typeof this.experienceLearningScheduler !== 'function') return;
    try {
      this.experienceLearningScheduler({
        episodeId: episode.id,
        agentRunId,
        provider,
        model,
        task,
      });
    } catch {
      // Learning admission must never affect the completed user task.
    }
  }

  _experienceItems(context) {
    return Array.isArray(context?.items) ? context.items : [];
  }

  _recordExperienceStage(item, agentRunId, {
    stage,
    decision = null,
    outcome = null,
    detail = {},
    idempotencySuffix = null,
  } = {}) {
    if (!this.experienceService || !item?.id || !agentRunId) return;
    try {
      this.experienceService.recordUsage({
        experienceId: item.id,
        version: item.version ?? null,
        agentRunId,
        stage,
        decision,
        outcome,
        detail,
        idempotencyKey: `${agentRunId}:${item.id}:${stage}${idempotencySuffix ? `:${idempotencySuffix}` : ''}`,
      });
    } catch {
      // Usage telemetry must not block the work loop.
    }
  }

  _recordExperienceRetrieved(context, agentRunId) {
    const decisions = new Map(
      (Array.isArray(context?.matchDecisions) ? context.matchDecisions : [])
        .map((item) => [item.experienceId, item]),
    );
    for (const item of this._experienceItems(context)) {
      const match = decisions.get(item.id);
      this._recordExperienceStage(item, agentRunId, {
        stage: 'retrieved',
        decision: match ? `semantic_${match.decision}` : 'matched_by_fts',
        detail: match ? {
          relevance: match.relevance,
          applicability: match.applicability,
          risk: match.risk,
          reason: match.reason,
          differences: match.differences,
          requiredChecks: match.requiredChecks,
        } : {},
      });
    }
  }

  _recordExperiencePresented(context, presentedIds, agentRunId) {
    const ids = new Set(Array.isArray(presentedIds) ? presentedIds : []);
    for (const item of this._experienceItems(context)) {
      if (!ids.has(item.id)) continue;
      this._recordExperienceStage(item, agentRunId, {
        stage: 'presented',
        decision: 'included_in_model_context',
      });
    }
  }

  _recordExperienceOutcomes(context, presentedIds, agentRunId, {
    outcome = null,
    verificationStatus = null,
  } = {}) {
    const ids = new Set(Array.isArray(presentedIds) ? presentedIds : []);
    for (const item of this._experienceItems(context)) {
      if (!ids.has(item.id)) continue;
      this._recordExperienceStage(item, agentRunId, {
        stage: 'outcome',
        outcome: String(outcome ?? 'unknown'),
        detail: { verificationStatus: verificationStatus ?? null },
      });
    }
  }

  _cleanupRunSessions(runId) {
    if (!this.sessionLifecycle) return null;
    try {
      return this.sessionLifecycle.closeForRun(runId, { reason: 'run_completed' });
    } catch (error) {
      return {
        failures: [{
          code: error?.code ?? 'SESSION_CLEANUP_FAILED',
          message: error?.message ?? String(error),
        }],
      };
    }
  }

  listRuns(limit = 10) {
    return this.db.prepare(`
      SELECT id, run_id, root_agent, status, budget, used, trace_id, created_at, finished_at
      FROM agent_runs
      WHERE project_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      id: row.id,
      runId: row.run_id,
      rootAgent: row.root_agent,
      status: row.status,
      budget: parseJson(row.budget),
      used: parseJson(row.used),
      traceId: row.trace_id,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    }));
  }
}

export function createAgentRuntime(options) {
  return new AgentRuntime(options);
}
