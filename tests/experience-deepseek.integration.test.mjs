import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { createProvider } from '../src/core/provider.js';
import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createObservationRecorder } from '../src/core/agent-tool-observation.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
import { createJobService } from '../src/core/job-service.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createExperienceStore } from '../src/core/experience-store.js';

const enabled = process.env.STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS === '1'
  && Boolean(process.env.DEEPSEEK_API_KEY);

test('live DeepSeek does not create an ungrounded Candidate from a routine single-read Episode', {
  skip: !enabled,
  timeout: 180_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-live-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'report-source.md'),
    '# 报表任务记录\n先确认数据来源、统计口径和时间范围，再生成项目报表。\n',
  );

  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const runId = randomUUID();
  const toolCallId = randomUUID();
  const now = Date.now();
  try {
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'success', ?, ?, ?, ?)
    `).run(
      runId,
      project.projectId,
      '整理项目报表：先确认数据来源、统计口径和时间范围，再生成报表。',
      '已根据记录整理报表。',
      now,
      now + 10,
    );
    project.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, tool, status, policy, created_at, finished_at)
      VALUES (?, ?, ?, 'document.read', 'succeeded', 'allow', ?, ?)
    `).run(
      toolCallId,
      project.projectId,
      runId,
      now + 1,
      now + 2,
    );

    const episode = createEpisodeRecorder({
      db: project.db,
      projectId: project.projectId,
    }).recordFromRun({ agentRunId: runId });
    const provider = createProvider({
      provider: 'deepseek',
      apiKey: process.env.DEEPSEEK_API_KEY,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 120_000,
    });
    const scheduled = scheduleExperienceLearning({
      project,
      episodeId: episode.id,
      agentRunId: runId,
      task: '整理项目报表：先确认数据来源、统计口径和时间范围，再生成报表。',
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 120_000,
    });

    const result = await scheduled.completion;
    // A single generic receipt may yield no reusable method, or the model may
    // extract a narrowly grounded Candidate. Either outcome must remain
    // unverified: a title/summary shell without claim and step evidence is not
    // accepted, and this fixture has no settled Root Workflow to support promotion.
    if (result.operation === 'episode_retained') {
      assert.equal(result.learned?.status, 'not_candidate', JSON.stringify(result, null, 2));
      assert.equal(result.learned?.reason, 'empty_extraction');
      assert.equal(result.learned?.experienceId, null);
    } else {
      assert.equal(result.operation, 'candidate_created', JSON.stringify(result, null, 2));
      assert.equal(result.learned?.status, 'candidate');
      const candidate = createExperienceStore({
        db: project.db,
        projectId: project.projectId,
      }).get(result.learned.experienceId);
      assert.ok(candidate, 'Candidate must be persisted');
      const receipt = `tool_call:${toolCallId}`;
      assert.ok(candidate.claims?.some((claim) => (
        claim.claimType === 'strategy'
        && claim.evidence?.some((item) => item.sourceRef === receipt)
      )), 'Candidate strategy Claim must cite the real single-read receipt');
      assert.ok(candidate.strategy?.steps?.some((step) => (
        step.evidenceRefs?.includes(receipt)
      )), 'Candidate method step must cite the same real receipt');
      assert.ok(result.validations?.some((item) => (
        item.status === 'candidate'
        && item.checks?.some((check) => (
          check.name === 'independent_workflow_reproduction' && !check.ok
        ))
      )), 'A one-off Episode must not pass independent Workflow reproduction');
      assert.ok(result.validations?.some((item) => (
        item.status === 'candidate'
        && item.checks?.some((check) => (
          check.name === 'strategy_claims_have_complete_method_steps' && !check.ok
        ))
      )), 'A single read receipt must not verify an incomplete multi-step strategy');
      assert.equal(candidate.status, 'candidate');
    }
    assert.ok(project.db.prepare(
      'SELECT id FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(episode.id, project.projectId));

    const job = createJobService({
      db: project.db,
      projectId: project.projectId,
    }).get(scheduled.jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.result.operation, result.operation);
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction', {
  skip: !enabled,
  timeout: 480_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-workflow-learning-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'weekly-report.md'),
    '# 项目周报\n汇总：125\n明细：A 50、B 40、C 30\n统计窗口：2026-12-01 至 2026-12-07\n来源：source-ledger.md\n');
  writeFileSync(path.join(root, 'docs', 'source-ledger.md'),
    '# 原始明细\nA 50\nB 40\nC 30\n统计窗口：2026-12-01 至 2026-12-07\n');
  writeFileSync(path.join(root, 'docs', 'quarterly-report.md'),
    '# 季度报表独立复核样本\n汇总：87\n明细：A 30、B 25、C 27\n明细合计：82\n差额：5\n统计窗口：2026-10-01 至 2026-12-31\n验证标记：STARNIGHT-QUARTERLY-AUDIT-VERIFIED\n');

  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const workflowService = createRootWorkflowService({
    db: project.db,
    projectId: project.projectId,
  });
  const recorder = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  });
  const observationRecorder = createObservationRecorder({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  const provider = createProvider({
    provider: 'deepseek',
    apiKey: process.env.DEEPSEEK_API_KEY,
    model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
    timeoutMs: 120_000,
  });
  const task = '排查周报汇总数与明细不一致：先定位汇总和原始来源，再对照每项明细及统计窗口，定位差额 5 的来源并判断是否为重复计数或口径偏移，形成可复核的诊断结论，不修改文件。';

  async function createSuccessfulWorkflowRun() {
    const workflowId = randomUUID();
    const runId = randomUUID();
    const now = Date.now();
    workflowService.create({ workflowId, workflowType: 'agent' });
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, workflow_id, outcome, question, answer, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', ?, 'success', ?, ?, ?, ?)
    `).run(runId, project.projectId, workflowId, task, '已定位周报与原始明细，逐项核对汇总和统计窗口，确认本次差异排查应先比对来源、再核对明细、最后复核口径；本例存在 5 的汇总差额。', now, now + 10);

    const calls = [
      {
        tool: 'file.search',
        summary: '在周报和原始来源中定位汇总字段、明细记录及统计窗口。',
        data: { hits: ['docs/weekly-report.md', 'docs/source-ledger.md'] },
      },
      {
        tool: 'file.read',
        summary: '读取周报与原始明细，逐项核对 A/B/C 合计及同一统计窗口，发现周报汇总 125、明细合计 120、差额 5。',
        data: { paths: ['docs/weekly-report.md', 'docs/source-ledger.md'], comparison: '周报汇总 125，A/B/C 明细合计 120，差额 5；时间窗口一致。' },
      },
    ];
    for (const [index, item] of calls.entries()) {
      const callId = randomUUID();
      project.db.prepare(`
        INSERT INTO tool_calls
          (id, project_id, run_id, tool, status, policy, created_at, finished_at)
        VALUES (?, ?, ?, ?, 'succeeded', 'allow', ?, ?)
      `).run(callId, project.projectId, runId, item.tool, now + index + 1, now + index + 2);
      observationRecorder.record({
        agentRunId: runId,
        toolCallId: callId,
        tool: item.tool,
        status: 'succeeded',
        result: { tool: item.tool, status: 'succeeded', summary: item.summary, data: item.data },
      });
    }

    const episode = recorder.recordFromRun({ agentRunId: runId });
    const settlement = workflowService.settle({ workflowId, outcome: 'success' });
    assert.equal(settlement.learningReady, true);
    assert.equal(settlement.positiveLearningReady, true);
    return { workflowId, runId, episodeId: episode.id, settlementId: settlement.id };
  }

  try {
    const first = await createSuccessfulWorkflowRun();
    const firstJob = scheduleExperienceLearning({
      project,
      settlementId: first.settlementId,
      workflowId: first.workflowId,
      agentRunId: first.runId,
      task,
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 240_000,
    });
    const firstResult = await firstJob.completion;
    assert.equal(firstResult.operation, 'candidate_created', JSON.stringify({
      qualityAssessment: firstResult.learned?.qualityAssessment ?? null,
      extractionDiagnostics: firstResult.learned?.extractionDiagnostics ?? null,
      rejectedClaims: firstResult.learned?.rejectedClaims ?? [],
      workflowEvidenceDiagnostics: firstResult.learned?.extractionDiagnostics?.workflowEvidenceDiagnostics ?? null,
    }, null, 2));
    assert.equal(firstResult.learned?.qualityAssessment?.reusableSignal, true, JSON.stringify(firstResult.learned?.qualityAssessment));
    assert.equal(firstResult.learned.status, 'candidate');
    assert.equal(store.get(firstResult.learned.experienceId).status, 'candidate');
    assert.ok(firstResult.validations.some((item) => (
      item.status === 'candidate'
      && item.checks.some((check) => check.name === 'independent_workflow_reproduction' && !check.ok)
    )));

    const second = await createSuccessfulWorkflowRun();
    const secondJob = scheduleExperienceLearning({
      project,
      settlementId: second.settlementId,
      workflowId: second.workflowId,
      agentRunId: second.runId,
      task,
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 240_000,
    });
    const secondResult = await secondJob.completion;
    assert.equal(secondResult.operation, 'experience_reconciled');
    const secondValidation = secondResult.validations.at(-1);
    assert.ok(['candidate', 'verified'].includes(secondValidation?.status),
      JSON.stringify(secondResult.validations));

    // Reconciliation may introduce a new reusable Claim. That Claim has
    // evidence from its current Episode only, so it must keep the Experience
    // Candidate until another independent workflow reproduces it. Permit a
    // small, explicit number of reproduction rounds because a later comparison
    // can itself discover another genuinely new Claim. Never relax the
    // three-independent-workflow evidence gate.
    const reproductionResults = [secondResult];
    const reproductionEpisodes = [second.episodeId];
    const maxAdditionalReproductions = 3;
    for (let attempt = 0;
      attempt < maxAdditionalReproductions
        && store.get(firstResult.learned.experienceId)?.status !== 'verified';
      attempt += 1) {
      const reproduction = await createSuccessfulWorkflowRun();
      const reproductionJob = scheduleExperienceLearning({
        project,
        settlementId: reproduction.settlementId,
        workflowId: reproduction.workflowId,
        agentRunId: reproduction.runId,
        task,
        provider,
        model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
        timeoutMs: 240_000,
      });
      const reproductionResult = await reproductionJob.completion;
      assert.equal(reproductionResult.operation, 'experience_reconciled');
      reproductionResults.push(reproductionResult);
      reproductionEpisodes.push(reproduction.episodeId);
    }
    assert.equal(
      store.get(firstResult.learned.experienceId)?.status,
      'verified',
      JSON.stringify(reproductionResults.map((result) => result.validations)),
    );
    const verified = store.get(firstResult.learned.experienceId);
    assert.equal(verified.status, 'verified');
    assert.ok(verified.sourceEpisodeIds.includes(first.episodeId));
    assert.ok(reproductionEpisodes.every((episodeId) => verified.sourceEpisodeIds.includes(episodeId)));
    assert.ok(verified.claims.every((claim) => {
      const workflows = new Set(claim.evidence.map((item) => item.episodeId));
      return workflows.size >= 3;
    }));

    // Third, independently worded task: consume the automatically extracted
    // Experience through the real project registry, CapabilityRuntime and ToolRuntime.
    const registry = createProjectExecutionServicesRegistry({
      processInstanceId: 'deepseek-live-learning-reuse',
    });
    try {
      const production = registry.get(root, project);
      const learnedExperience = production.experienceStore.get(verified.id);
      const runtimeMatch = learnedExperience.applicability?.runtimeMatch ?? {};
      const matchPhrase = runtimeMatch.matchPhrases?.[0]
        ?? runtimeMatch.requiredTerms?.join(' ');
      assert.ok(matchPhrase, JSON.stringify({
        applicability: learnedExperience.applicability,
        qualityAssessment: learnedExperience.qualityAssessment,
      }));
      assert.ok(Array.isArray(learnedExperience.strategy?.steps)
        && learnedExperience.strategy.steps.length >= 2,
      '自动经验必须包含至少两个结构化策略步骤');
      const available = new Set(production.capabilityRuntime.listCapabilityIds());
      const unboundSteps = learnedExperience.strategy.steps.filter((step) => {
        const abstractId = step.capability ?? step.tool ?? step.toolName;
        const capability = typeof abstractId === 'string'
          ? production.capabilityRuntime.resolveCapabilityForAbstractId(abstractId)
          : null;
        return !capability || !available.has(capability.id);
      });
      assert.deepEqual(unboundSteps, [], '自动经验的每个抽象工具步骤都必须能动态绑定授权 Capability');

      const readiness = learnedExperience.qualityAssessment?.executionReadiness;
      assert.equal(readiness?.preflightReady, true, JSON.stringify(readiness));
      assert.equal(readiness?.executionReady, false, '静态学习诊断不能越权宣称 Capability 已绑定');
      const adaptablePhrase = [
        ...(runtimeMatch.matchPhrases ?? []),
        ...(runtimeMatch.requiredTerms ?? []),
      ].map((phrase) => {
        const value = String(phrase);
        const cjkRun = value.match(/\p{Script=Han}{8,}/u)?.[0];
        if (cjkRun) return { phrase: value, anchor: [...cjkRun].slice(0, 7).join('') };
        const tokens = value.match(/[\p{L}\p{N}]+/gu) ?? [];
        for (let index = 0; index <= tokens.length - 4; index += 1) {
          const words = tokens.slice(index, index + 4);
          if (words.join('').length >= 18 && tokens.length > words.length) {
            return { phrase: value, anchor: words.join(' ') };
          }
        }
        return null;
      }).find((item) => item?.anchor);
      assert.ok(adaptablePhrase, JSON.stringify({
        reason: 'live adaptation requires a grounded contiguous CJK or multilingual word anchor shorter than its complete match phrase',
        runtimeMatch,
      }));
      const isCjkAnchor = /\p{Script=Han}/u.test(adaptablePhrase.anchor);
      const thirdTask = isCjkAnchor
        ? `请针对 ${adaptablePhrase.anchor} 的当前报告问题，读取 docs/weekly-report.md、原始来源、各项明细和统计期间，返回可复核的源内容与证据，不要推断差额原因。`
        : `Please investigate ${adaptablePhrase.anchor} in the current weekly report, read docs/weekly-report.md and its source records, compare the reporting period and detail rows, and return verifiable evidence without inferring the cause of any difference.`;
      assert.equal(thirdTask.includes(adaptablePhrase.phrase), false,
        'the adaptation case must not contain the complete direct-match phrase');
      const runtime = new AgentRuntime({
        db: project.db,
        projectId: project.projectId,
        toolRuntime: production.toolRuntime,
        experienceService: production.experienceService,
        experienceWorkPlanEngine: production.experienceWorkPlanEngine,
        workPlanRuntime: production.workPlanRuntime,
        executionControl: production.executionControl,
        sessionLifecycle: production.sessionLifecycle,
        episodeRecorder: production.episodeRecorder,
        observationRecorder: production.observationRecorder,
        rootWorkflowService: production.rootWorkflowService,
      });
      const reused = await runtime.run({
        question: thirdTask,
        provider,
        model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash',
        useTools: true,
        workPlanTaskContext: {
          path: 'docs/weekly-report.md',
          filePath: 'docs/weekly-report.md',
          capabilityInputs: {
            'tool:file.read': { path: 'docs/weekly-report.md' },
            'tool:file.search': { query: '统计窗口', kind: 'content', maxResults: 10 },
          },
        },
      });
      if (reused.workPlanPlanning?.mode === 'experience_plan') {
        assert.equal(reused.workPlanExecution?.status, 'succeeded', JSON.stringify({
          agentStatus: reused.agentStatus,
          planning: reused.workPlanPlanning,
          execution: reused.workPlanExecution,
          verification: reused.verification,
          used: reused.used,
        }, null, 2));
        assert.equal(reused.agentStatus, 'done');
        assert.equal(reused.workPlanPlanning?.modelReview, true,
          JSON.stringify(reused.workPlanPlanning));
        assert.equal(reused.workPlanPlanning?.decisions?.[0]?.selection, 'model_reviewed_adaptation',
          JSON.stringify(reused.workPlanPlanning?.decisions));
        assert.equal(reused.workPlanExecution?.status, 'succeeded',
          JSON.stringify(reused.workPlanExecution));
        assert.equal(reused.workPlan?.source?.applicability?.decision, 'adaptable');
        const requiredChecks = reused.workPlan?.source?.adaptation?.requiredChecks;
        assert.ok(Array.isArray(requiredChecks) && requiredChecks.length > 0);
        assert.ok(requiredChecks.every((check) => (
          typeof check.type === 'string'
          && typeof check.stepId === 'string'
          && typeof check.reason === 'string'
        )));
        assert.equal(reused.workPlanExecution?.adaptationVerification?.passed, true);
        assert.ok(reused.workPlanExecution?.adaptationVerification?.evidence?.length > 0);
        assert.ok(reused.used.modelCalls >= 1,
          'model-reviewed adaptation must count its planning model call');
        assert.ok(reused.used.toolCalls > 0);
        assert.ok(reused.answer.includes('125'), 'adapted execution must read the current report summary');
        assert.ok(reused.answer.includes('A 50'), 'adapted execution must read current detail rows');
        assert.ok(reused.answer.includes('2026-12-01'), 'adapted execution must preserve the current reporting window');
        assert.equal(reused.verification?.status, 'verified');
        assert.ok(reused.experienceIdsUsed?.includes(verified.id));
      } else {
        assert.fail(
          'End-to-end acceptance requires the actual automatically learned Experience to complete model-reviewed adaptation; safe fallback alone is not a pass. '
          + JSON.stringify({
            planning: reused.workPlanPlanning,
            execution: reused.workPlanExecution,
            verification: reused.verification,
            used: reused.used,
          }, null, 2),
        );
      }

      // High-confidence direct reuse must be tested separately from the
      // adaptable fallback above. Keep the learned match phrase, but change
      // the target artifact and its underlying values. Capability inputs are
      // supplied by the current task, never copied into Experience.
      const directTask = [
        matchPhrase,
        '请对 docs/quarterly-report.md 执行只读差异核对，检查汇总、明细合计与统计窗口，返回文件中的验证标记和可复核数据。',
      ].join('\n');
      const feedbackPrompts = [];
      const feedbackJobs = [];
      const feedbackProvider = new Proxy(provider, {
        get(target, property) {
          if (property === 'generate') {
            return async (request) => {
              if (typeof request?.prompt?.user === 'string') {
                feedbackPrompts.push(request.prompt.user);
              }
              return target.generate(request);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const feedbackScheduler = (event) => {
        const scheduled = scheduleExperienceLearning({
          project,
          ...event,
          provider: feedbackProvider,
          model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash',
          timeoutMs: 240_000,
        });
        feedbackJobs.push(scheduled);
        return scheduled;
      };
      const directRuntime = new AgentRuntime({
        db: project.db,
        projectId: project.projectId,
        toolRuntime: production.toolRuntime,
        experienceService: production.experienceService,
        experienceWorkPlanEngine: production.experienceWorkPlanEngine,
        workPlanRuntime: production.workPlanRuntime,
        executionControl: production.executionControl,
        sessionLifecycle: production.sessionLifecycle,
        episodeRecorder: production.episodeRecorder,
        observationRecorder: production.observationRecorder,
        rootWorkflowService: production.rootWorkflowService,
        experienceLearningScheduler: feedbackScheduler,
      });
      const directReused = await directRuntime.run({
        question: directTask,
        provider,
        model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash',
        useTools: true,
        workPlanTaskContext: {
          path: 'docs/quarterly-report.md',
          filePath: 'docs/quarterly-report.md',
          capabilityInputs: {
            'tool:file.read': { path: 'docs/quarterly-report.md', maxBytes: 65536 },
            'tool:file.search': {
              query: 'STARNIGHT-QUARTERLY-AUDIT-VERIFIED',
              kind: 'content',
              maxResults: 10,
            },
          },
        },
      });
      assert.equal(directReused.workPlanPlanning?.mode, 'experience_plan',
        JSON.stringify(directReused.workPlanPlanning));
      assert.equal(directReused.workPlanPlanning?.decisions?.[0]?.decision, 'selected',
        JSON.stringify(directReused.workPlanPlanning?.decisions));
      assert.equal(directReused.workPlanExecution?.status, 'succeeded',
        JSON.stringify(directReused.workPlanExecution));
      assert.ok(directReused.answer.includes('STARNIGHT-QUARTERLY-AUDIT-VERIFIED'),
        'direct reuse must read the new task artifact, not replay old evidence');
      assert.ok(directReused.answer.includes('汇总：87'));
      assert.ok(directReused.answer.includes('明细合计：82'));
      assert.ok(directReused.answer.includes('差额：5'));
      assert.ok(directReused.used.toolCalls > 0);
      assert.equal(directReused.used.modelCalls, 0,
        'high-confidence direct WorkPlan reuse must not call the model');
      assert.ok(directReused.experienceIdsUsed?.includes(verified.id),
        'direct execution must attribute usage to the verified Experience');
      assert.equal(feedbackJobs.length, 1,
        'a settled Runtime execution must schedule its Experience feedback reconciliation');
      const feedbackResult = await feedbackJobs[0].completion;
      const feedbackPayload = feedbackPrompts
        .map((value) => {
          try { return JSON.parse(value); } catch { return null; }
        })
        .find((payload) => (
          payload?.currentEpisode?.experienceUsages?.some((usage) => usage.experienceId === verified.id)
        ));
      assert.ok(feedbackPayload,
        'the real DeepSeek comparison prompt must contain the Experience usage feedback');
      assert.equal(feedbackPayload.currentEpisode.outcomeStatus, 'success');
      const feedbackStages = feedbackPayload.currentEpisode.experienceUsages
        .filter((usage) => usage.experienceId === verified.id)
        .map((usage) => usage.stage);
      for (const stage of ['presented', 'adopted', 'executed', 'outcome']) {
        assert.ok(feedbackStages.includes(stage), 'missing runtime feedback stage: ' + stage);
      }
      assert.equal(feedbackResult.candidateRecall?.directUsageCount, 1,
        'an actually used Experience must enter reconciliation through direct usage attribution');

      const validationTrace = reproductionResults.map((result, index) => ({
        reproduction: index + 1,
        operation: result.operation,
        validations: result.validations,
      }));
      console.log('DEEPSEEK_EXPERIENCE_TRACE ' + JSON.stringify({
        experienceId: verified.id,
        status: verified.status,
        reproductionEpisodes,
        validationTrace,
        claimSupport: verified.claims.map((claim) => ({
          claimType: claim.claimType,
          statement: claim.statement,
          independentEpisodeCount: new Set(claim.evidence.map((item) => item.episodeId)).size,
        })),
        modelReviewedAdaptation: {
          mode: reused.workPlanPlanning?.mode,
          modelReview: reused.workPlanPlanning?.modelReview ?? false,
          providerCalls: reused.workPlanPlanning?.providerCalls ?? 0,
          modelUsage: reused.workPlanPlanning?.modelUsage ?? null,
          decision: reused.workPlanPlanning?.decisions?.[0] ?? null,
          requiredChecks: reused.workPlan?.source?.adaptation?.requiredChecks ?? [],
          executionStatus: reused.workPlanExecution?.status ?? null,
          adaptationVerification: reused.workPlanExecution?.adaptationVerification ?? null,
          outcome: reused.outcome,
          verification: reused.verification?.status,
          toolCalls: reused.used?.toolCalls ?? 0,
          modelCalls: reused.used?.modelCalls ?? 0,
          experienceIdsPresented: reused.experienceIdsPresented ?? [],
          experienceIdsUsed: reused.experienceIdsUsed ?? [],
        },
        directReuse: {
          mode: directReused.workPlanPlanning?.mode,
          executionStatus: directReused.workPlanExecution?.status,
          toolCalls: directReused.used?.toolCalls ?? 0,
          inputTokens: directReused.usage?.inputTokens ?? 0,
          outputTokens: directReused.usage?.outputTokens ?? 0,
          experienceIdsUsed: directReused.experienceIdsUsed ?? [],
        },
        runtimeFeedback: {
          operation: feedbackResult.operation,
          directUsageCount: feedbackResult.candidateRecall?.directUsageCount ?? 0,
          outcomeStatus: feedbackPayload.currentEpisode.outcomeStatus,
          stages: feedbackStages,
          comparisonPromptCount: feedbackPrompts.length,
        },
      }));
    } finally {
      registry.closeAll();
    }
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
