import { randomUUID } from 'node:crypto';

import { runToolLoop, toolArgsHash } from './agent-tool-loop.js';
import { createDefaultContextManager } from './context-manager.js';
import { MessageBus } from './message-bus.js';
import { ask } from './runtime.js';
import { createRoleRegistry } from './roles.js';
import { redactSecrets, redactStructuredSecrets } from './secrets.js';
import { assertTransition } from './state-machine.js';
import { verifyWork } from './work-verification.js';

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
    waitService = null,
    processInstanceId = null,
    executionControl = null,
    sessionLifecycle = null,
    observationRecorder = null,
    episodeRecorder = null,
    experienceService = null,
    experienceWorkPlanEngine = null,
    workPlanRuntime = null,
    experienceLearningScheduler = null,
    agentToolRunId = null,
    workflowParentRunId = null,
    workflowId = null,
    rootWorkflowService = null,
    workflowConditionProfile = null,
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
    this.waitService = waitService;
    this.processInstanceId = processInstanceId;
    this.executionControl = executionControl;
    this.sessionLifecycle = sessionLifecycle;
    this.observationRecorder = observationRecorder;
    this.episodeRecorder = episodeRecorder;
    this.experienceService = experienceService;
    this.experienceWorkPlanEngine = experienceWorkPlanEngine;
    this.workPlanRuntime = workPlanRuntime;
    this.experienceLearningScheduler = experienceLearningScheduler;
    // Capture enclosing workflow context before the AgentToolRun projection is settled.
    this.agentToolRunId = agentToolRunId;
    this.workflowParentRunId = workflowParentRunId;
    this.workflowId = workflowId;
    this.rootWorkflowService = rootWorkflowService;
    this.workflowConditionProfile = workflowConditionProfile;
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
    workPlanTaskContext = {},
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
        metadata: this.workflowConditionProfile
          ? { conditionProfile: this.workflowConditionProfile }
          : {},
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

    try {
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
        // Runtime-owned Experience planning runs before the ordinary model tool loop.
        // A missing/unsafe plan falls back to full-agent; a failed execution does not
        // replay side effects through the model loop.
        let workPlanPlanning = {
          mode: 'full_exploration',
          reason: !this.experienceWorkPlanEngine
            ? 'experience_work_plan_engine_unavailable'
            : !this.workPlanRuntime
              ? 'work_plan_runtime_unavailable'
              : 'planning_not_evaluated',
          candidateCount: 0,
          candidateExperienceIds: [],
          decisions: [],
          rejectedExperienceIds: [],
        };
        if (this.experienceWorkPlanEngine && this.workPlanRuntime) {
          let planning = null;
          try {
            planning = typeof this.experienceWorkPlanEngine.prepareWithModelReview === 'function'
              ? await this.experienceWorkPlanEngine.prepareWithModelReview({
                task: question,
                taskProjectId: this.projectId,
                taskFingerprint: workPlanTaskContext.taskFingerprint ?? null,
                provider,
                model,
                signal,
              })
              : this.experienceWorkPlanEngine.prepare({
                task: question,
                taskProjectId: this.projectId,
                taskFingerprint: workPlanTaskContext.taskFingerprint ?? null,
              });
            workPlanPlanning = {
              mode: planning?.mode ?? 'full_exploration',
              reason: planning?.reason ?? null,
              candidateCount: planning?.candidateCount ?? 0,
              candidateExperienceIds: planning?.candidateExperienceIds ?? [],
              decisions: planning?.decisions ?? [],
              rejectedExperienceIds: planning?.rejectedExperienceIds ?? [],
              providerCalls: planning?.providerCalls ?? 0,
              modelReview: planning?.modelReview === true,
              modelUsage: planning?.modelUsage ?? null,
            };
          } catch (error) {
            workPlanPlanning = {
              mode: 'full_exploration',
              reason: 'planning_failed',
              candidateCount: 0,
              candidateExperienceIds: [],
              decisions: [],
              rejectedExperienceIds: [],
              error: {
                name: error?.name ?? 'Error',
                code: error?.code ?? null,
                message: redactSecrets(error?.message ?? String(error)),
              },
            };
          }
          if (planning?.plan) {
            const experienceId = planning.plan.source.experienceId;
            const experience = this.experienceService?.store?.get?.(experienceId) ?? {
              id: experienceId,
              version: planning.plan.source.experienceVersion,
            };
            this._recordExperienceStage(experience, agentRunId, {
              stage: 'retrieved',
              decision: 'runtime_work_plan_selected',
              detail: {
                planId: planning.plan.planId,
                applicability: planning.plan.source.applicability,
                adaptation: planning.plan.source.adaptation ?? null,
              },
            });
            this._recordExperienceStage(experience, agentRunId, {
              stage: 'presented',
              decision: 'runtime_work_plan_selected',
              detail: {
                planId: planning.plan.planId,
                applicability: planning.plan.source.applicability,
                adaptation: planning.plan.source.adaptation ?? null,
              },
            });
            let execution;
            try {
              execution = await this.workPlanRuntime.execute({
                plan: planning.plan,
                taskContext: { ...workPlanTaskContext, projectId: this.projectId, question, agentRunId },
                signal,
                onAdopted: () => {
                  this._recordExperienceStage(experience, agentRunId, {
                    stage: 'adopted',
                    decision: 'runtime_work_plan_authorized',
                    detail: {
                      planId: planning.plan.planId,
                      applicability: planning.plan.source.applicability,
                      adaptation: planning.plan.source.adaptation ?? null,
                    },
                  });
                },
                onStep: (stepResult, step) => {
                  this._recordExperienceStage(experience, agentRunId, {
                    stage: 'executed',
                    decision: stepResult.status,
                    outcome: stepResult.status,
                    detail: {
                      planId: planning.plan.planId,
                      stepId: step.id,
                      evidence: stepResult.evidence ?? [],
                      reason: stepResult.reason ?? null,
                    },
                    idempotencySuffix: step.id,
                  });
                },
              });
            } catch {
              execution = {
                status: 'failed',
                reason: 'work_plan_runtime_error',
                steps: [],
                results: [],
                output: null,
              };
            }
            const successful = execution.status === 'succeeded';
            const canceled = execution.status === 'cancelled';
            const blocked = execution.status === 'blocked';
            const finalStatus = successful ? 'done' : canceled ? 'canceled' : 'failed';
            const outcome = successful ? 'success' : (canceled || blocked) ? 'blocked' : 'failed';
            const adaptationVerification = execution.adaptationVerification ?? null;
            const evidenceRefs = [
              ...(execution.results ?? [])
                .flatMap((item) => Array.isArray(item.evidence) ? item.evidence : []),
              ...(Array.isArray(adaptationVerification?.evidence)
                ? adaptationVerification.evidence : []),
            ].filter((item) => typeof item === 'string' && item.trim());
            const answer = successful
              ? (typeof execution.output === 'string' && execution.output.trim()
                ? execution.output
                : '经验驱动执行计划已完成并通过逐步验证。')
              : '经验驱动执行计划未能完成，已停止自动推进。';
            const verification = {
              status: successful ? 'verified' : canceled ? 'cancelled' : blocked ? 'blocked' : 'failed',
              outcome,
              technical: {
                status: successful ? 'verified' : canceled ? 'cancelled' : blocked ? 'blocked' : 'failed',
                checks: [
                  ...(execution.results ?? []).map((item) => ({
                    name: `work_plan_step:${item.stepId}`,
                    ok: item.status === 'verified',
                    reason: item.reason ?? null,
                  })),
                  ...(planning.plan.source.adaptation?.reviewed === true ? [{
                    name: 'work_plan_adaptation',
                    ok: adaptationVerification?.passed === true,
                    reason: adaptationVerification?.passed === true
                      ? null
                      : execution.reason ?? 'adaptation_verification_failed',
                    failures: Array.isArray(adaptationVerification?.failures)
                      ? adaptationVerification.failures : [],
                  }] : []),
                ],
                evidenceRefs,
                verifiedAt: Date.now(),
              },
              evidenceRefs,
              planId: planning.plan.planId,
            };
            assertTransition('agent_run', 'running', finalStatus);
            this.db.prepare(`
              UPDATE agent_runs
              SET status = ?, used = ?, outcome = ?, technical_verification = ?,
                  verification = ?, answer = ?, finished_at = ?
              WHERE id = ? AND status = 'running'
            `).run(
              finalStatus,
              JSON.stringify({
                steps: execution.steps.length,
                memories: 0,
                toolCalls: (execution.results ?? []).filter((item) => item.result?.callId).length,
                modelCalls: Number(planning?.providerCalls ?? 0),
                inputTokens: Number(planning?.modelUsage?.inputTokens ?? 0),
                outputTokens: Number(planning?.modelUsage?.outputTokens ?? 0),
              }),
              outcome,
              JSON.stringify(verification.technical),
              JSON.stringify(verification),
              answer,
              Date.now(),
              agentRunId,
            );
            this._recordExperienceStage(experience, agentRunId, {
              stage: 'outcome',
              outcome,
              detail: {
                planId: planning.plan.planId,
                verificationStatus: verification.status,
                adaptationVerification: planning.plan.source.adaptation?.reviewed === true
                  ? {
                    passed: adaptationVerification?.passed === true,
                    evidence: adaptationVerification?.evidence ?? [],
                    failures: adaptationVerification?.failures ?? [],
                  }
                  : null,
              },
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
              // Episode recording must not invalidate completed execution.
            }
            this._scheduleExperienceLearning({
              episode, agentRunId, provider, model, task: question, outcome,
            });
            try {
              this.messageBus?.publish?.('agent.run.finished', {
                projectId: this.projectId,
                agentRunId,
                status: finalStatus,
                outcome,
                verificationStatus: verification.status,
              });
            } catch {
              // Event delivery is best-effort.
            }
            return {
              answer,
              agentRunId,
              episodeId: episode?.id ?? null,
              agentStatus: finalStatus,
              outcome,
              verification,
              workPlan: planning.plan,
              workPlanPlanning,
              workPlanExecution: execution,
              // A selected WorkPlan is itself an explicit Experience presentation.
              // Keep this observable even when execution fails before a tool call.
              experienceIdsPresented: [experienceId],
              experienceIdsUsed: (execution.results ?? []).some((item) => (
                item.status === 'verified' || typeof item.result?.callId === 'string'
              )) ? [experienceId] : [],
              used: {
                steps: execution.steps.length,
                memories: 0,
                toolCalls: (execution.results ?? []).filter((item) => item.result?.callId).length,
                modelCalls: Number(planning?.providerCalls ?? 0),
                inputTokens: Number(planning?.modelUsage?.inputTokens ?? 0),
                outputTokens: Number(planning?.modelUsage?.outputTokens ?? 0),
              },
              role: roleSpec.name,
              budget: toolBudgetValue,
              sessionCleanup: this._cleanupRunSessions(agentRunId),
            };
          }
        }
        let experienceContext = null;
        if (this.experienceService && workPlanPlanning.mode === 'full_exploration') {
          try {
            experienceContext = typeof this.experienceService.prepareForTask === 'function'
              ? await this.experienceService.prepareForTask({
                task: question,
                stage: 'understand',
                provider,
                model,
                signal,
                // Any Experience rejected by deterministic applicability or model
                // review must stay quarantined during full exploration.
                excludeExperienceIds: workPlanPlanning.rejectedExperienceIds ?? [],
              })
              : (workPlanPlanning.rejectedExperienceIds?.length ?? 0) > 0
                ? null
                : this.experienceService.prepare({ task: question, stage: 'understand' });
            const retrievalUsage = experienceContext?.modelUsage ?? {};
            workPlanPlanning.providerCalls = Number(workPlanPlanning.providerCalls ?? 0)
              + Number(experienceContext?.providerCalls ?? 0);
            workPlanPlanning.modelUsage = {
              inputTokens: Number(workPlanPlanning.modelUsage?.inputTokens ?? 0)
                + Number(retrievalUsage.inputTokens ?? 0),
              outputTokens: Number(workPlanPlanning.modelUsage?.outputTokens ?? 0)
                + Number(retrievalUsage.outputTokens ?? 0),
            };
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
          deniedPaths: workPlanTaskContext.deniedPaths ?? [],
        });
        this._recordExperiencePresented(
          experienceContext,
          loop.experienceIdsPresented,
          agentRunId,
        );
        const modelReviewUsage = workPlanPlanning.modelUsage ?? {};
        const used = {
          steps: loop.steps,
          memories: 0,
          toolCalls: loop.toolCalls,
          toolFailures: loop.toolFailures ?? 0,
          modelCalls: loop.steps + Number(workPlanPlanning.providerCalls ?? 0),
          inputTokens: Number(loop.usage?.inputTokens ?? 0) + Number(modelReviewUsage.inputTokens ?? 0),
          outputTokens: Number(loop.usage?.outputTokens ?? 0) + Number(modelReviewUsage.outputTokens ?? 0),
        };
        const combinedUsage = loop.usage || workPlanPlanning.providerCalls
          ? {
            ...(loop.usage ?? {}),
            inputTokens: used.inputTokens,
            outputTokens: used.outputTokens,
          }
          : null;
        if (loop.status === 'waiting_approval') {
          if (!this.waitService) {
            throw new Error('AgentRuntime 进入 waiting_approval 需要 waitService。');
          }
          if (!this.processInstanceId) {
            throw new Error('AgentRuntime 进入 waiting_approval 需要 processInstanceId。');
          }
          const approval = loop.wait;
          if (!approval || !['apply', 'save', 'exec'].includes(approval.kind)) {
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
            usage: combinedUsage,
            answer: loop.text,
            verification: blockedVerification,
            outcome: 'blocked',
            agentRunId,
            agentStatus: 'waiting_approval',
            waitId: wait.id,
            wait,
            workPlanPlanning,
            role: roleSpec.name,
            budget: toolBudgetValue,
            used,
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
          text: redactSecrets(loop.text ?? ''),
          toolResults: redactStructuredSecrets(loop.toolResults ?? []),
          usage: combinedUsage,
          answer: redactSecrets(loop.text ?? ''),
          verification: work,
          outcome: work.outcome,
          agentRunId,
          episodeId: episode?.id ?? null,
          agentStatus: finalStatus,
          workPlanPlanning,
          role: roleSpec.name,
          budget: toolBudgetValue,
          used,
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
        answer: redactSecrets(result.answer ?? ''),
        evidence: redactStructuredSecrets(result.evidence ?? []),
        episodeId: askEpisode?.id ?? null,
        agentRunId,
        agentStatus: finalStatus,
        role: roleSpec.name,
        budget,
        used,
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
        version: item.version?.number ?? item.version ?? null,
        agentRunId,
        stage,
        decision,
        outcome,
        detail,
        idempotencyKey: [
          agentRunId,
          item.id,
          stage,
          idempotencySuffix,
        ].filter((part) => part != null && String(part).length > 0).join(':'),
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
