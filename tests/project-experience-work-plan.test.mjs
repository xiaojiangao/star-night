import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createProjectExperienceWorkPlanServices,
  evaluateProjectExperienceApplicability,
} from '../src/core/project-experience-work-plan.js';

const experience = {
  id: 'exp-readme',
  projectId: 'project-a',
  status: 'verified',
  currentVersion: 3,
  applicability: {
    runtimeMatch: {
      matchPhrases: ['inspect the readme file'],
      excludedTerms: ['delete'],
    },
  },
  strategy: {
    steps: [{
      id: 'read-readme',
      objective: 'Read the source file assigned to this step',
      action: 'Read the assigned source file and capture its content hash',
      capability: 'repository.read',
      evidenceRefs: ['tool_call:read-readme-source'],
      expectedOutputs: ['Source content and content hash'],
      verification: ['The returned content has a content hash'],
      risk: 'Read-only operation within the current project',
      failureHandling: 'Stop and report the read failure',
    }],
  },
};

function makeServices(selectedExperience = experience, { toolResultFactory = null } = {}) {
  const calls = [];
  const toolRuntime = {
    createContext(overrides = {}) {
      return {
        projectId: 'project-a',
        runId: null,
        traceId: null,
        agentRole: 'query',
        capabilities: ['workspace.read', 'workspace.search', 'project.metadata'],
        scopes: [{ type: 'project', id: 'project-a' }],
        ...overrides,
      };
    },
    async execute(toolName, args, { context }) {
      calls.push({ toolName, args, context });
      if (toolResultFactory) return toolResultFactory({ toolName, args, context });
      return {
        status: 'succeeded',
        callId: 'call-readme-1',
        data: {
          content: {
            path: args.path,
            text: '# StarNight',
            contentHash: 'sha256:readme',
          },
        },
      };
    },
  };
  const services = createProjectExperienceWorkPlanServices({
    projectId: 'project-a',
    experienceService: {
      searchExperiences: () => [selectedExperience],
      store: { get: () => selectedExperience },
    },
    toolRuntime,
    executionControl: { assertExecutionAllowed: () => true },
  });
  return { ...services, calls };
}

test('production applicability uses explicit local rules and rejects implicit fuzzy matches', () => {
  const direct = evaluateProjectExperienceApplicability({
    task: 'Please inspect the README file README.md',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(direct.decision, 'direct');
  assert.equal(direct.score, 0.99);

  const fuzzy = evaluateProjectExperienceApplicability({
    task: 'Tell me about this repository',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(fuzzy.decision, 'rejected');
  assert.equal(fuzzy.reason, 'no_explicit_runtime_match_rule');

  const excluded = evaluateProjectExperienceApplicability({
    task: 'Inspect the README file and delete it',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(excluded.decision, 'rejected');
  assert.equal(excluded.reason, 'excluded_task_condition');

  const fingerprintExcluded = evaluateProjectExperienceApplicability({
    task: 'Inspect the README file and delete it',
    taskFingerprint: { goal: 'read-file', artifact: 'README.md' },
    experience: {
      ...experience,
      applicability: {
        runtimeMatch: {
          taskFingerprint: { goal: 'read-file', artifact: 'README.md' },
          excludedTerms: ['delete'],
        },
      },
    },
    taskProjectId: 'project-a',
  });
  assert.equal(fingerprintExcluded.decision, 'rejected');
  assert.equal(fingerprintExcluded.reason, 'excluded_task_condition');

  const explicitDecoyExclusion = evaluateProjectExperienceApplicability({
    task: 'Inspect only the record_type: decoy file in the archive.',
    experience: {
      ...experience,
      exclusions: { conditions: ['record_type: decoy'] },
    },
    taskProjectId: 'project-a',
  });
  assert.equal(explicitDecoyExclusion.decision, 'rejected');
  assert.equal(explicitDecoyExclusion.reason, 'excluded_task_condition');

  const methodExclusion = evaluateProjectExperienceApplicability({
    task: 'Inspect the readme file and the archived record_type: decoy report.',
    experience: {
      ...experience,
      applicability: {
        methodMatch: { exclusions: ['record_type: decoy'] },
        runtimeMatch: { matchPhrases: ['inspect the readme file'] },
      },
    },
    taskProjectId: 'project-a',
  });
  assert.equal(methodExclusion.decision, 'rejected');
  assert.equal(methodExclusion.reason, 'excluded_task_condition');
});

test('unmodeled high-assurance boundaries fail closed for English and Chinese task wording', () => {
  const tasks = [
    'Please inspect the README file and preserve legal hold records.',
    'Please inspect the README file and read quarantined records.',
    'Please inspect the README file and read confidential access records.',
    'Please inspect the README file and read privileged access records.',
    'Please inspect the README file and preserve 法律保全 records.',
    'Please inspect the README file and read 隔离区记录.',
    'Please inspect the README file and read 机密文件.',
    'Please inspect the README file and read 特权访问记录.',
  ];
  for (const task of tasks) {
    const result = evaluateProjectExperienceApplicability({
      task,
      experience,
      taskProjectId: 'project-a',
    });
    assert.equal(result.decision, 'rejected', task);
    assert.equal(result.reason, 'unmodeled_high_assurance_access_boundary', task);
  }

  const modeled = {
    ...experience,
    problem: { statement: 'This method explicitly handles 法律保全 documents.' },
  };
  const allowed = evaluateProjectExperienceApplicability({
    task: 'Please inspect the README file and preserve 法律保全 records.',
    experience: modeled,
    taskProjectId: 'project-a',
  });
  assert.equal(allowed.decision, 'direct');
});

test('grounded Chinese problem anchors permit cautious rephrased transfer but reject generic overlap', () => {
  const learned = {
    ...experience,
    applicability: {
      runtimeMatch: {
        matchPhrases: ['排查周报汇总数与明细不一致'],
        excludedTerms: ['删除项目文件'],
      },
    },
  };
  const transferred = evaluateProjectExperienceApplicability({
    task: '请诊断 weekly-report.md 中汇总数与明细不一致的原因，核对原始来源和统计窗口。',
    experience: learned,
    taskProjectId: 'project-a',
  });
  assert.equal(transferred.decision, 'adaptable');
  assert.equal(transferred.risk, 0.15);
  assert.deepEqual(transferred.differences, [
    'task_wording_rephrased_with_grounded_problem_anchor',
  ]);

  const generic = evaluateProjectExperienceApplicability({
    task: '请检查项目周报并整理数据。',
    experience: learned,
    taskProjectId: 'project-a',
  });
  assert.equal(generic.decision, 'rejected');
  assert.equal(generic.reason, 'no_explicit_runtime_match_rule');

  const excluded = evaluateProjectExperienceApplicability({
    task: '请诊断汇总数与明细不一致并删除项目文件。',
    experience: learned,
    taskProjectId: 'project-a',
  });
  assert.equal(excluded.decision, 'rejected');
  assert.equal(excluded.reason, 'excluded_task_condition');
});

test('planning diagnostics distinguish no lexical candidates from rejected candidates', () => {
  const { experienceWorkPlanEngine } = makeServices();
  const noCandidates = Object.create(Object.getPrototypeOf(experienceWorkPlanEngine));
  Object.assign(noCandidates, {
    ...experienceWorkPlanEngine,
    experienceService: { searchExperiences: () => [] },
  });
  const missing = noCandidates.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(missing.mode, 'full_exploration');
  assert.equal(missing.reason, 'no_retrieval_candidates');
  assert.equal(missing.candidateCount, 0);
  assert.deepEqual(missing.candidateExperienceIds, []);
  assert.deepEqual(missing.decisions, []);

  const notApplicable = experienceWorkPlanEngine.prepare({
    task: 'Tell me about this repository',
    taskProjectId: 'project-a',
  });
  assert.equal(notApplicable.mode, 'full_exploration');
  assert.equal(notApplicable.reason, 'no_candidate_selected');
  assert.equal(notApplicable.candidateCount, 1);
  assert.deepEqual(notApplicable.candidateExperienceIds, ['exp-readme']);
  assert.equal(notApplicable.decisions[0].reason, 'no_explicit_runtime_match_rule');
});

test('model-reviewed adaptation binds only the source step Capability in the current project', async () => {
  const learned = {
    ...experience,
    id: 'exp-weekly-reconciliation',
    applicability: {
      runtimeMatch: {
        matchPhrases: ['排查周报汇总数与明细不一致'],
        excludedTerms: ['删除项目文件'],
      },
    },
    strategy: {
      steps: [{
        id: 'read-readme',
        objective: 'Read the report source',
        action: 'Read the assigned report source',
        capability: 'repository.read',
        expectedOutputs: ['Report content and content hash'],
        verification: ['The current report content hash is present'],
        evidenceRefs: ['tool_call:read-report-source'],
      }],
    },
  };
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices(learned);
  const provider = {
    async generate() {
      return {
        text: JSON.stringify({
          decision: 'adapt',
          experienceId: learned.id,
          reason: 'The same source inspection mechanism applies to the current report.',
          differences: ['The current task asks for a reconciliation rather than a generic read.'],
          requiredChecks: [{ type: 'file_read_current_task_input', stepId: 'inspect-current-report', reason: 'Use the file path bound from the current task context.' }],
          steps: [{
            id: 'inspect-current-report',
            basedOnStepIds: ['read-readme'],
            objective: 'Inspect the current weekly report for the requested reconciliation.',
            operations: ['Read the report selected by the current task context.'],
            preconditions: ['The current project scope is authorized.'],
            expectedOutputs: ['Current report content and hash.'],
            verification: ['The returned content hash is present.'],
            dependsOn: [],
            failureHandling: 'Stop if the current report cannot be read.',
          }],
        }),
        usage: { inputTokens: 120, outputTokens: 80 },
      };
    },
  };
  const planning = await experienceWorkPlanEngine.prepareWithModelReview({
    task: '请核查周报汇总数与明细不一致的差异并追溯来源。',
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });
  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));
  assert.equal(planning.modelReview, true);
  assert.equal(planning.plan.source.experienceId, learned.id);
  assert.equal(planning.plan.source.applicability.decision, 'adaptable');
  assert.equal(planning.plan.steps[0].operationRef.id, 'tool:file.read');
  assert.equal(planning.plan.steps[0].operationRef.toolName, 'file.read');
  assert.equal(planning.plan.source.adaptation.reviewed, true);
  assert.deepEqual(planning.plan.source.adaptation.stepMappings[0].evidenceRefs, ['tool_call:read-report-source']);
  assert.deepEqual(planning.plan.source.adaptation.requiredChecks, [{
    type: 'file_read_current_task_input',
    stepId: 'inspect-current-report',
    reason: 'Use the file path bound from the current task context.',
  }]);
  assert.equal(planning.plan.executionAuthorized, false);
  assert.equal(planning.providerCalls, 1);
  assert.deepEqual(planning.modelUsage, { inputTokens: 120, outputTokens: 80 });

  const execution = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: '请核查周报汇总数与明细不一致的差异并追溯来源。',
      agentRunId: 'agent-run-adaptation',
      capabilityInputs: {
        'tool:file.read': {
          byStep: { 'inspect-current-report': { path: 'docs/weekly-report.md' } },
        },
      },
    },
  });
  assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
  assert.equal(execution.adaptationVerification.passed, true);
  assert.equal(execution.adaptationVerification.evidence.length, 1);
  assert.equal(calls[0].args.path, 'docs/weekly-report.md');
});

test('production WorkPlan executes a bound read-only Capability through the existing ToolRuntime', async () => {
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices();
  const planning = experienceWorkPlanEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(planning.mode, 'experience_plan');
  assert.equal(planning.candidateCount, 1);
  assert.deepEqual(planning.candidateExperienceIds, ['exp-readme']);
  assert.equal(planning.reason, null);
  assert.equal(planning.plan.steps[0].operationRef.id, 'tool:file.read');
  assert.equal(planning.plan.steps[0].operationRef.toolName, 'file.read');

  const result = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: 'Please inspect the README file README.md',
      agentRunId: 'agent-run-1',
    },
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].status, 'verified');
  assert.match(result.output, /README\.md/);
  assert.match(result.output, /# StarNight/);
  assert.deepEqual(result.results[0].evidence, ['tool_call:call-readme-1']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'file.read');
  assert.equal(calls[0].args.path, 'README.md');
  assert.equal(calls[0].context.projectId, 'project-a');
});

test('production WorkPlan refuses an unbound step and never falls back to model exploration', async () => {
  const unboundExperience = {
    ...experience,
    id: 'exp-unbound',
    strategy: {
      steps: [{
        id: 'analyze',
        objective: 'Analyze the repository',
        action: 'Analyze the repository structure',
        expectedOutputs: ['Analysis'],
        verification: ['Analysis is checked'],
      }],
    },
  };
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices();
  const engine = Object.create(Object.getPrototypeOf(experienceWorkPlanEngine));
  Object.assign(engine, {
    ...experienceWorkPlanEngine,
    experienceService: { searchExperiences: () => [unboundExperience] },
  });
  const planning = engine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(calls.length, 0);

  const legacyConcreteBindingExperience = {
    ...experience,
    id: 'exp-legacy-concrete-binding',
    strategy: {
      steps: [{
        id: 'legacy-concrete-binding',
        objective: 'Attempt a legacy concrete Capability binding',
        action: 'Attempt a legacy concrete Capability binding',
        capabilityId: 'tool:file.read',
        operationRef: { kind: 'capability', id: 'tool:file.read', toolName: 'file.read' },
        toolName: 'file.read',
        evidenceRefs: ['tool_call:grounded-read'],
        expectedOutputs: ['No ungrounded binding'],
        verification: ['Must not execute without an abstract evidence-grounded Capability'],
      }],
    },
  };
  const legacyBindingEngine = Object.create(Object.getPrototypeOf(experienceWorkPlanEngine));
  Object.assign(legacyBindingEngine, {
    ...experienceWorkPlanEngine,
    experienceService: { searchExperiences: () => [legacyConcreteBindingExperience] },
  });
  const rejected = legacyBindingEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(rejected.mode, 'full_exploration');
  assert.equal(rejected.plan, null);
  assert.equal(rejected.decisions[0].reason, 'WORK_PLAN_CAPABILITY_UNAVAILABLE');
  assert.equal(typeof workPlanRuntime.execute, 'function');
});

test('project scope mismatch fails closed before capability execution', async () => {
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices();
  const planning = experienceWorkPlanEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  const result = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: { projectId: 'another-project', question: 'README.md' },
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'plan_authorization_denied');
  assert.equal(calls.length, 0);
});


test('project.status Capability binds step-scoped inputs without an undefined step reference', async () => {
  const statusExperience = {
    ...experience,
    strategy: {
      steps: [{
        id: 'inspect-status',
        objective: 'Inspect current project status',
        action: 'Read project status',
        capability: 'project.metadata',
        evidenceRefs: ['tool_call:status-source'],
        expectedOutputs: ['Project status'],
        verification: ['Returned status belongs to this project'],
      }],
    },
  };
  const calls = [];
  const toolRuntime = {
    createContext: () => ({ projectId: 'project-a' }),
    async execute(toolName, args) {
      calls.push({ toolName, args });
      return {
        status: 'succeeded',
        callId: 'call-project-status-1',
        data: { content: { projectId: 'project-a', status: 'ready' } },
      };
    },
  };
  const services = createProjectExperienceWorkPlanServices({
    projectId: 'project-a',
    experienceService: {
      searchExperiences: () => [statusExperience],
      store: { get: () => statusExperience },
    },
    toolRuntime,
    executionControl: { assertExecutionAllowed: () => true },
  });
  const planning = services.experienceWorkPlanEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  const result = await services.workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: 'Please inspect the README file README.md',
      agentRunId: 'agent-run-status',
      capabilityInputs: {
        'tool:project.status': {
          byStep: { 'inspect-status': { include: ['jobs'] } },
        },
      },
    },
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'project.status');
  assert.deepEqual(calls[0].args.include, ['jobs']);
});


test('dependency-backed preconditions require verified evidence and non-empty search results', async () => {
  const twoStepExperience = {
    ...experience,
    id: 'exp-search-then-read',
    strategy: {
      steps: [
        {
          id: 'locate',
          objective: 'Locate the requested source file',
          action: 'Search for the source file',
          capability: 'repository.search',
          evidenceRefs: ['tool_call:search-source'],
          expectedOutputs: ['At least one matching source location'],
          verification: ['Search returns one or more hits'],
        },
        {
          id: 'read',
          objective: 'Read the located source file',
          action: 'Read the requested source file',
          capability: 'repository.read',
          evidenceRefs: ['tool_call:read-source'],
          preconditions: ['The source file has been located'],
          dependsOn: ['locate'],
          expectedOutputs: ['Source text and content hash'],
          verification: ['The returned content has a content hash'],
        },
      ],
    },
  };

  async function runWithSearchHits(hits) {
    const calls = [];
    const toolRuntime = {
      createContext: () => ({ projectId: 'project-a' }),
      async execute(toolName, args) {
        calls.push({ toolName, args });
        if (toolName === 'file.search') {
          return {
            status: 'succeeded',
            callId: 'call-search-1',
            data: { content: { hits, total: hits.length, truncated: false } },
          };
        }
        return {
          status: 'succeeded',
          callId: 'call-read-1',
          data: {
            content: { path: args.path, text: '# Source', contentHash: 'sha256:source' },
          },
        };
      },
    };
    const services = createProjectExperienceWorkPlanServices({
      projectId: 'project-a',
      experienceService: {
        searchExperiences: () => [twoStepExperience],
        store: { get: () => twoStepExperience },
      },
      toolRuntime,
      executionControl: { assertExecutionAllowed: () => true },
    });
    const planning = services.experienceWorkPlanEngine.prepare({
      task: 'Please inspect the README file README.md',
      taskProjectId: 'project-a',
    });
    const result = await services.workPlanRuntime.execute({
      plan: planning.plan,
      taskContext: {
        projectId: 'project-a',
        question: 'Please inspect the README file README.md',
        agentRunId: 'agent-run-preconditions',
        capabilityInputs: {
          'tool:file.search': { query: 'README' },
        },
      },
    });
    return { result, calls };
  }

  const successful = await runWithSearchHits([{
    path: 'README.md',
    line: 1,
    preview: '# Source',
    locator: 'L1',
    contentHash: 'sha256:source',
  }]);
  assert.equal(successful.result.status, 'succeeded', JSON.stringify(successful.result));
  assert.deepEqual(successful.calls.map((item) => item.toolName), ['file.search', 'file.read']);
  assert.equal(successful.calls[1].args.path, 'README.md',
    'file.read must bind its path from the verified dependency search result');

  const empty = await runWithSearchHits([]);
  assert.equal(empty.result.status, 'failed');
  assert.equal(empty.result.reason, 'step_verification_failed');
  assert.equal(empty.calls.length, 1, 'empty search must not satisfy a dependent read precondition');
  assert.equal(empty.result.results[0].reason, 'verification_failed');
  assert.equal(empty.result.results[0].result.data.content.total, 0,
    'failed WorkPlan steps must retain the underlying tool result for diagnosis');
});


test('root steps with descriptive preconditions execute without artificial dependency edges', async () => {
  const rootPreconditionExperience = {
    ...experience,
    id: 'exp-root-precondition',
    strategy: {
      steps: [{
        ...experience.strategy.steps[0],
        preconditions: ['The workspace is readable'],
        dependsOn: [],
      }],
    },
  };
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices(rootPreconditionExperience);
  const planning = experienceWorkPlanEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(planning.mode, 'experience_plan');
  const result = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: 'Please inspect the README file README.md',
      agentRunId: 'agent-run-root-precondition',
    },
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(result.results[0].status, 'verified');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'file.read');
  assert.equal(calls[0].args.path, 'README.md');
});



test('production WorkPlan resolves an evidence-grounded abstract Capability through the authorized catalog', async () => {
  const abstractExperience = {
    ...experience,
    id: 'exp-abstract-capability',
    strategy: {
      steps: [{
        id: 'read-readme',
        objective: 'Read the source file assigned to this step',
        action: 'Read the assigned source file and capture its content hash',
        capability: 'repository.read',
        expectedOutputs: ['Source content and content hash'],
        verification: ['The returned content has a content hash'],
        risk: 'Read-only operation within the current project',
        failureHandling: 'Stop and report the read failure',
        evidenceRefs: ['tool_call:grounded-read'],
      }],
    },
  };
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices(abstractExperience);
  const planning = experienceWorkPlanEngine.prepare({
    task: 'Please inspect the README file README.md',
    taskProjectId: 'project-a',
  });
  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));
  assert.equal(planning.plan.steps[0].operationRef.id, 'tool:file.read');
  assert.equal(planning.plan.steps[0].operationRef.toolName, 'file.read');
  assert.equal(JSON.stringify(planning.plan).includes('repository.read'), false);

  const result = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: 'Please inspect the README file README.md',
      agentRunId: 'agent-run-abstract-capability',
    },
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(result.results[0].status, 'verified');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, 'file.read');
  assert.equal(calls[0].args.path, 'README.md');
});


test('model-reviewed adaptation fails closed when rationale or task-specific checks are missing', async () => {
  const learned = {
    ...experience,
    id: 'exp-weekly-reconciliation-incomplete-review',
    applicability: {
      runtimeMatch: { matchPhrases: ['排查周报汇总数与明细不一致'] },
    },
    strategy: {
      steps: [{
        id: 'read-readme',
        objective: 'Read the report source',
        action: 'Read the assigned report source',
        capability: 'repository.read',
        expectedOutputs: ['Report content and content hash'],
        verification: ['The current report content hash is present'],
        evidenceRefs: ['tool_call:read-report-source'],
      }],
    },
  };
  const { experienceWorkPlanEngine } = makeServices(learned);
  const provider = {
    async generate() {
      return {
        text: JSON.stringify({
          decision: 'adapt',
          experienceId: learned.id,
          reason: 'The task wording differs.',
          differences: ['The current task requests reconciliation.'],
          requiredChecks: [],
          steps: [{
            id: 'inspect-current-report',
            basedOnStepIds: ['read-readme'],
            objective: 'Inspect the current weekly report for reconciliation.',
            operations: ['Read the current report selected by task context.'],
            preconditions: ['The current project scope is authorized.'],
            expectedOutputs: ['Current report content and hash.'],
            verification: ['The returned content hash is present.'],
            dependsOn: [],
            failureHandling: 'Stop if the current report cannot be read.',
          }],
        }),
      };
    },
  };
  const planning = await experienceWorkPlanEngine.prepareWithModelReview({
    task: '请核查周报汇总数与明细不一致的差异并追溯来源。',
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.providerCalls, 1);
  assert.equal(planning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_REVIEW_INCOMPLETE');
  assert.deepEqual(planning.experienceIds, []);
  assert.deepEqual(planning.rejectedExperienceIds, [learned.id]);
});


test('model-reviewed multi-step adaptation preserves explicit, implicit and split-step dependencies', async () => {
  const learned = {
    ...experience,
    id: 'exp-multi-step-reconciliation',
    applicability: {
      runtimeMatch: { matchPhrases: ['排查周报汇总数与明细不一致'] },
    },
    strategy: {
      steps: [
        {
          id: 'inspect-project',
          objective: 'Inspect the current project context',
          action: 'Read the current project status',
          capability: 'project.metadata',
          expectedOutputs: ['Current project status'],
          verification: ['The status belongs to the current project'],
          dependsOn: [],
          evidenceRefs: ['tool_call:source-status'],
        },
        {
          id: 'locate-source',
          objective: 'Locate the current report source',
          action: 'Search for the report source in the current project',
          capability: 'repository.search',
          expectedOutputs: ['A verified report location'],
          verification: ['The search result contains a matching report'],
          evidenceRefs: ['tool_call:source-search'],
        },
        {
          id: 'read-source',
          objective: 'Read the located report',
          action: 'Read the report returned by the verified search',
          capability: 'repository.read',
          expectedOutputs: ['Report content and content hash'],
          verification: ['The report content hash is present'],
          dependsOn: ['locate-source'],
          evidenceRefs: ['tool_call:source-read'],
        },
      ],
    },
  };
  const { experienceWorkPlanEngine } = makeServices(learned);

  async function review({ omitDependencyFor = null, omitSourceStep = false, checkStepId = 'read-current-report' } = {}) {
    const provider = {
      async generate() {
        const readDependencies = omitDependencyFor === 'explicit'
          ? []
          : omitDependencyFor === 'split'
            ? ['locate-current-report']
            : ['locate-current-report', 'validate-current-report'];
        return {
          text: JSON.stringify({
            decision: 'adapt',
            experienceId: learned.id,
            reason: 'The same inspect-locate-read mechanism applies, but the current report and reconciliation objective must be rebound.',
            differences: ['The current task requires inspecting its project, locating and validating its own weekly report, and reading that report before reconciliation.'],
            requiredChecks: omitSourceStep ? [{
              type: 'step_verified_with_evidence',
              stepId: 'read-current-report',
              reason: 'Verify that the adapted search step has execution evidence.',
            }] : [{
              type: 'file_read_current_task_input',
              stepId: checkStepId,
              reason: 'Verify that the adapted read step consumed the report selected by the current task.',
            }],
            steps: [
              {
                id: 'inspect-current-project',
                basedOnStepIds: ['inspect-project'],
                objective: 'Inspect the project that owns the current weekly report.',
                operations: ['Read the current project status.'],
                preconditions: ['The current project scope is authorized.'],
                expectedOutputs: ['Current project status.'],
                verification: ['The status belongs to the current project.'],
                dependsOn: [],
                failureHandling: 'Stop if the current project context cannot be verified.',
              },
              {
                id: 'locate-current-report',
                basedOnStepIds: ['locate-source'],
                objective: 'Locate the weekly report selected by the current task.',
                operations: ['Search the current project for the report described by the task.'],
                preconditions: ['The current project context has been verified.'],
                expectedOutputs: ['A current report location.'],
                verification: ['The search returns a non-empty result.'],
                dependsOn: omitDependencyFor === 'implicit' ? [] : ['inspect-current-project'],
                failureHandling: 'Stop if the current report cannot be located.',
              },
              {
                id: 'validate-current-report',
                basedOnStepIds: ['locate-source'],
                objective: 'Validate the located report candidate against the current task.',
                operations: ['Confirm that the located report candidate matches the requested reporting period.'],
                preconditions: ['A report candidate has been located.'],
                expectedOutputs: ['A report candidate matching the requested period.'],
                verification: ['The selected candidate is the report required by the current task.'],
                dependsOn: ['inspect-current-project', 'locate-current-report'],
                failureHandling: 'Stop if the located report cannot be tied to the requested period.',
              },
              {
                id: 'read-current-report',
                basedOnStepIds: [omitSourceStep ? 'locate-source' : 'read-source'],
                objective: 'Read the report located and validated for the current task.',
                operations: ['Read the current report selected by the task context.'],
                preconditions: ['The current report has been located and validated.'],
                expectedOutputs: ['Current report content and content hash.'],
                verification: ['The returned report path and content hash are verified.'],
                dependsOn: omitSourceStep ? ['inspect-current-project'] : readDependencies,
                failureHandling: 'Stop if the current report cannot be read or verified.',
              },
            ],
          }),
          usage: { inputTokens: 90, outputTokens: 70 },
        };
      },
    };
    return experienceWorkPlanEngine.prepareWithModelReview({
      task: '请核查本周周报汇总数与明细不一致的差异，并追溯原始来源。',
      taskProjectId: 'project-a',
      provider,
      model: 'test-model',
    });
  }

  const accepted = await review();
  assert.equal(accepted.mode, 'experience_plan', JSON.stringify(accepted.decisions));
  assert.equal(accepted.plan.steps.length, 4);
  assert.deepEqual(accepted.plan.steps.map((step) => step.operationRef.toolName), [
    'project.status', 'file.search', 'file.search', 'file.read',
  ]);
  assert.deepEqual(accepted.plan.steps[1].dependsOn, ['inspect-current-project'],
    'an omitted source dependsOn must retain the compiler\'s implicit sequential edge');
  assert.deepEqual(accepted.plan.steps[2].dependsOn, [
    'inspect-current-project', 'locate-current-report',
  ], 'every adapted split step must retain the source step prerequisites');
  assert.deepEqual(accepted.plan.steps[3].dependsOn, [
    'locate-current-report', 'validate-current-report',
  ], 'a dependent step must wait for every adapted step mapped from its source prerequisite');
  assert.deepEqual(
    accepted.plan.source.adaptation.stepMappings.map(({ adaptedStepId, sourceStepId }) => ({
      adaptedStepId,
      sourceStepId,
    })),
    [
      { adaptedStepId: 'inspect-current-project', sourceStepId: 'inspect-project' },
      { adaptedStepId: 'locate-current-report', sourceStepId: 'locate-source' },
      { adaptedStepId: 'validate-current-report', sourceStepId: 'locate-source' },
      { adaptedStepId: 'read-current-report', sourceStepId: 'read-source' },
    ],
  );
  assert.deepEqual(accepted.plan.source.adaptation.requiredChecks, [{
    type: 'file_read_current_task_input',
    stepId: 'read-current-report',
    reason: 'Verify that the adapted read step consumed the report selected by the current task.',
  }]);

  for (const omitted of ['implicit', 'explicit', 'split']) {
    const rejected = await review({ omitDependencyFor: omitted });
    assert.equal(rejected.mode, 'full_exploration');
    assert.equal(rejected.decisions[0].reason, 'WORK_PLAN_ADAPTATION_DEPENDENCY_PRESERVATION_INVALID');
    assert.deepEqual(rejected.experienceIds, []);
    assert.deepEqual(rejected.rejectedExperienceIds, [learned.id]);
  }

  const incomplete = await review({ omitSourceStep: true });
  assert.equal(incomplete.mode, 'full_exploration');
  assert.equal(incomplete.decisions[0].reason, 'WORK_PLAN_ADAPTATION_SOURCE_STEP_COVERAGE_INVALID');
  assert.deepEqual(incomplete.experienceIds, []);
  assert.deepEqual(incomplete.rejectedExperienceIds, [learned.id]);

  const mismatchedCheckBinding = await review({ checkStepId: 'locate-current-report' });
  assert.equal(mismatchedCheckBinding.mode, 'full_exploration');
  assert.equal(mismatchedCheckBinding.decisions[0].reason, 'WORK_PLAN_ADAPTATION_CHECK_BINDING_INVALID');
  assert.deepEqual(mismatchedCheckBinding.decisions[0].diagnostics, {
    checkType: 'file_read_current_task_input',
    adaptedStepId: 'locate-current-report',
    sourceStepId: 'locate-source',
    expectedSourceTool: 'file.read',
    actualBoundTool: 'file.search',
  });
  assert.deepEqual(mismatchedCheckBinding.experienceIds, []);
  assert.deepEqual(mismatchedCheckBinding.rejectedExperienceIds, [learned.id]);
});


test('production adaptation rejects a file.read result whose path differs from the current task input', async () => {
  const learned = {
    ...experience,
    id: 'exp-weekly-reconciliation-path-mismatch',
    applicability: {
      runtimeMatch: {
        matchPhrases: ['排查周报汇总数与明细不一致'],
        excludedTerms: ['删除项目文件'],
      },
    },
    strategy: {
      steps: [{
        id: 'read-readme',
        objective: 'Read the report source',
        action: 'Read the assigned report source',
        capability: 'repository.read',
        expectedOutputs: ['Report content and content hash'],
        verification: ['The current report content hash is present'],
        evidenceRefs: ['tool_call:read-report-source'],
      }],
    },
  };
  const { experienceWorkPlanEngine, workPlanRuntime, calls } = makeServices(learned, {
    toolResultFactory: ({ args }) => ({
      status: 'succeeded',
      callId: 'call-wrong-path',
      data: {
        content: {
          path: 'docs/another-project-report.md',
          text: '# Wrong report',
          contentHash: 'sha256:wrong-report',
        },
      },
    }),
  });
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: learned.id,
        reason: 'The current task uses a different report source.',
        differences: ['The source report differs from the original task.'],
        requiredChecks: [{
          type: 'file_read_current_task_input',
          stepId: 'inspect-current-report',
          reason: 'Verify that the file returned is the file selected by the current task.',
        }],
        steps: [{
          id: 'inspect-current-report',
          basedOnStepIds: ['read-readme'],
          objective: 'Inspect the current weekly report.',
          operations: ['Read the report selected by the current task context.'],
          preconditions: ['The current project scope is authorized.'],
          expectedOutputs: ['Current report content and hash.'],
          verification: ['The returned content hash is present.'],
          dependsOn: [],
          failureHandling: 'Stop if the current report cannot be read.',
        }],
      }) };
    },
  };
  const planning = await experienceWorkPlanEngine.prepareWithModelReview({
    task: '请核查周报汇总数与明细不一致的差异并追溯来源。',
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });
  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));

  const execution = await workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: '请核查周报汇总数与明细不一致的差异并追溯来源。',
      agentRunId: 'agent-run-adaptation-mismatch',
      capabilityInputs: {
        'tool:file.read': {
          byStep: { 'inspect-current-report': { path: 'docs/weekly-report.md' } },
        },
      },
    },
  });
  assert.equal(execution.status, 'failed');
  assert.equal(execution.reason, 'adaptation_verification_failed');
  assert.equal(execution.adaptationVerification.passed, false);
  assert.equal(execution.adaptationVerification.failures[0].type, 'file_read_current_task_input');
  assert.equal(calls[0].args.path, 'docs/weekly-report.md');
});


test('production Experience WorkPlan can create a reviewable document proposal but cannot apply or save it', async () => {
  const proposalExperience = {
    ...experience,
    id: 'exp-document-proposal',
    applicability: {
      runtimeMatch: {
        matchPhrases: ['prepare a reviewable edit proposal for the report'],
        excludedTerms: ['save the file', 'apply changes automatically'],
      },
    },
    strategy: {
      steps: [
        {
          id: 'open-edit-session',
          objective: 'Open the current report in an editable document session',
          action: 'Open the report in edit mode without changing the user file',
          capability: 'document.open_for_proposal',
          expectedOutputs: ['Editable document session and base version'],
          verification: ['The session is editable and has a base version'],
          evidenceRefs: ['tool_call:document-open-source'],
          dependsOn: [],
        },
        {
          id: 'propose-update',
          objective: 'Create a reviewable find and replace proposal',
          action: 'Create a proposal from explicit current-task edit operations',
          capability: 'document.propose_edit',
          expectedOutputs: ['Proposal ID, hash and review requirement'],
          verification: ['The proposal is persisted and requires review and execution approval'],
          evidenceRefs: ['tool_call:document-proposal-source'],
          dependsOn: ['open-edit-session'],
        },
      ],
    },
  };
  const calls = [];
  const toolRuntime = {
    createContext: (overrides = {}) => ({ projectId: 'project-a', ...overrides }),
    async execute(toolName, args, { context }) {
      calls.push({ toolName, args, context });
      if (toolName === 'document.open') {
        return {
          status: 'succeeded',
          callId: 'call-document-open',
          data: { content: {
            documentId: 'document-1',
            sessionId: 'session-1',
            versionId: 'version-1',
            versionNumber: 1,
            contentHash: 'sha256:base',
            format: 'markdown',
            formatSupportsEdit: true,
            agentCanWrite: true,
          } },
        };
      }
      if (toolName === 'document.propose_edit') {
        return {
          status: 'succeeded',
          callId: 'call-document-proposal',
          data: { content: {
            proposalId: 'proposal-1',
            proposalHash: 'sha256:proposal',
            status: 'proposed',
            baseVersionId: args.baseVersionId,
            operations: [{ id: 'operation-1', reviewStatus: 'pending' }],
            requiresReview: true,
            requiresExecutionApproval: true,
          } },
        };
      }
      throw new Error('Unexpected tool execution: ' + toolName);
    },
  };
  const services = createProjectExperienceWorkPlanServices({
    projectId: 'project-a',
    experienceService: {
      searchExperiences: () => [proposalExperience],
      store: { get: () => proposalExperience },
    },
    toolRuntime,
    executionControl: { assertExecutionAllowed: () => true },
  });
  const task = 'Please prepare a reviewable edit proposal for the report docs/report.md';
  const planning = services.experienceWorkPlanEngine.prepare({
    task,
    taskProjectId: 'project-a',
  });
  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));
  assert.deepEqual(planning.plan.steps.map((step) => step.operationRef.toolName), [
    'document.open',
    'document.propose_edit',
  ]);

  const execution = await services.workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: task,
      agentRunId: 'agent-run-proposal',
      capabilityInputs: {
        'tool:document.open': {
          byStep: { 'open-edit-session': { path: 'docs/report.md' } },
        },
        'tool:document.propose_edit': {
          byStep: {
            'propose-update': {
              rationale: 'Correct the report wording after review.',
              edits: [{ find: 'old wording', replace: 'new wording' }],
            },
          },
        },
      },
    },
  });

  assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
  assert.equal(execution.results.length, 2);
  assert.ok(execution.results.every((item) => item.status === 'verified'));
  assert.deepEqual(calls.map((item) => item.toolName), [
    'document.open',
    'document.propose_edit',
  ]);
  assert.deepEqual(calls[0].args, { path: 'docs/report.md', mode: 'edit' });
  assert.deepEqual(calls[1].args, {
    documentId: 'document-1',
    sessionId: 'session-1',
    baseVersionId: 'version-1',
    rationale: 'Correct the report wording after review.',
    edits: [{ find: 'old wording', replace: 'new wording' }],
  });
  assert.equal(execution.results[1].result.data.content.requiresReview, true);
  assert.equal(execution.results[1].result.data.content.requiresExecutionApproval, true);
  assert.equal(calls.some((item) => ['document.apply_edit', 'document.save'].includes(item.toolName)), false);
});

test('production WorkPlan does not propose edits when the document session is not editable', async () => {
  const proposalExperience = {
    ...experience,
    id: 'exp-document-proposal-read-only',
    applicability: { runtimeMatch: { matchPhrases: ['prepare a reviewable edit proposal for the report'] } },
    strategy: {
      steps: [
        {
          id: 'open-edit-session',
          objective: 'Open the report for editing',
          action: 'Open the report in edit mode',
          capability: 'document.open_for_proposal',
          expectedOutputs: ['Editable session'],
          verification: ['Session is editable'],
          evidenceRefs: ['tool_call:document-open-source'],
          dependsOn: [],
        },
        {
          id: 'propose-update',
          objective: 'Propose the requested edit',
          action: 'Create a reviewable edit proposal',
          capability: 'document.propose_edit',
          expectedOutputs: ['Proposal'],
          verification: ['Proposal requires review'],
          evidenceRefs: ['tool_call:document-proposal-source'],
          dependsOn: ['open-edit-session'],
        },
      ],
    },
  };
  const calls = [];
  const services = createProjectExperienceWorkPlanServices({
    projectId: 'project-a',
    experienceService: {
      searchExperiences: () => [proposalExperience],
      store: { get: () => proposalExperience },
    },
    toolRuntime: {
      createContext: () => ({ projectId: 'project-a' }),
      async execute(toolName) {
        calls.push(toolName);
        return {
          status: 'succeeded',
          callId: 'call-open-read-only',
          data: { content: {
            documentId: 'document-1',
            sessionId: 'session-read',
            versionId: 'version-1',
            contentHash: 'sha256:base',
            formatSupportsEdit: false,
            agentCanWrite: false,
          } },
        };
      },
    },
    executionControl: { assertExecutionAllowed: () => true },
  });
  const task = 'Please prepare a reviewable edit proposal for the report docs/report.md';
  const planning = services.experienceWorkPlanEngine.prepare({ task, taskProjectId: 'project-a' });
  const execution = await services.workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: task,
      capabilityInputs: {
        'tool:document.open': { byStep: { 'open-edit-session': { path: 'docs/report.md' } } },
        'tool:document.propose_edit': {
          byStep: { 'propose-update': { edits: [{ find: 'a', replace: 'b' }] } },
        },
      },
    },
  });
  assert.equal(execution.status, 'failed');
  assert.equal(execution.reason, 'step_verification_failed');
  assert.deepEqual(calls, ['document.open']);
});


test('production adaptation verifies a reviewable document proposal against the current task', async () => {
  const learned = {
    ...experience,
    id: 'exp-document-proposal-adaptation',
    applicability: {
      runtimeMatch: {
        matchPhrases: ['prepare a reviewable edit proposal for the report'],
        excludedTerms: ['save the file', 'apply changes automatically'],
      },
    },
    strategy: {
      steps: [
        {
          id: 'open-edit-session',
          objective: 'Open the source document in edit mode',
          action: 'Open the current report in an editable session',
          capability: 'document.open_for_proposal',
          expectedOutputs: ['Editable document session'],
          verification: ['The session is editable'],
          evidenceRefs: ['tool_call:document-open-source'],
          dependsOn: [],
        },
        {
          id: 'propose-update',
          objective: 'Create a reviewable edit proposal',
          action: 'Propose the explicit current-task document edits',
          capability: 'document.propose_edit',
          expectedOutputs: ['A persisted proposal requiring review'],
          verification: ['The proposal hash and review requirement are present'],
          evidenceRefs: ['tool_call:document-proposal-source'],
          dependsOn: ['open-edit-session'],
        },
      ],
    },
  };
  const calls = [];
  const services = createProjectExperienceWorkPlanServices({
    projectId: 'project-a',
    experienceService: {
      searchExperiences: () => [learned],
      store: { get: () => learned },
    },
    toolRuntime: {
      createContext: (overrides = {}) => ({ projectId: 'project-a', ...overrides }),
      async execute(toolName, args) {
        calls.push({ toolName, args });
        if (toolName === 'document.open') {
          return {
            status: 'succeeded',
            callId: 'call-document-open-adapted',
            data: { content: {
              documentId: 'document-adapted',
              sessionId: 'session-adapted',
              versionId: 'version-adapted',
              contentHash: 'sha256:base-adapted',
              formatSupportsEdit: true,
              agentCanWrite: true,
            } },
          };
        }
        if (toolName === 'document.propose_edit') {
          return {
            status: 'succeeded',
            callId: 'call-document-proposal-adapted',
            data: { content: {
              proposalId: 'proposal-adapted',
              proposalHash: 'sha256:proposal-adapted',
              status: 'proposed',
              requiresReview: true,
              requiresExecutionApproval: true,
            } },
          };
        }
        throw new Error('Unexpected tool execution: ' + toolName);
      },
    },
    executionControl: { assertExecutionAllowed: () => true },
  });
  const provider = {
    async generate() {
      return {
        text: JSON.stringify({
          decision: 'adapt',
          experienceId: learned.id,
          reason: 'The same safe proposal workflow applies, but the current report and edit operations must be rebound.',
          differences: ['The current task identifies a different report and explicit edit operations.'],
          requiredChecks: [{
            type: 'document_proposal_created',
            stepId: 'propose-current-edit',
            reason: 'Verify that a persisted reviewable proposal was created for the current document.',
          }],
          steps: [
            {
              id: 'open-current-edit-session',
              basedOnStepIds: ['open-edit-session'],
              objective: 'Open the report selected by the current task in edit mode.',
              operations: ['Open the current report as an editable document session.'],
              preconditions: ['The current project scope is authorized.'],
              expectedOutputs: ['An editable session and current base version.'],
              verification: ['The session is editable and has a base version.'],
              dependsOn: [],
              failureHandling: 'Stop if the report cannot be opened for editing.',
            },
            {
              id: 'propose-current-edit',
              basedOnStepIds: ['propose-update'],
              objective: 'Create a reviewable proposal using the current task edit operations.',
              operations: ['Create a proposal without applying or saving it.'],
              preconditions: ['The current document edit session is verified.'],
              expectedOutputs: ['A proposal ID and hash requiring review and approval.'],
              verification: ['The proposal is persisted and requires review.'],
              dependsOn: ['open-current-edit-session'],
              failureHandling: 'Stop if the proposal cannot be created or verified.',
            },
          ],
        }),
        usage: { inputTokens: 150, outputTokens: 90 },
      };
    },
  };
  const task = 'Prepare a reviewable edit proposal for this report docs/weekly-report.md';
  const planning = await services.experienceWorkPlanEngine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });
  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));
  assert.equal(planning.modelReview, true);
  assert.equal(planning.plan.source.adaptation.requiredChecks[0].type, 'document_proposal_created');
  assert.deepEqual(planning.plan.steps.map((step) => step.operationRef.toolName), [
    'document.open',
    'document.propose_edit',
  ]);

  const execution = await services.workPlanRuntime.execute({
    plan: planning.plan,
    taskContext: {
      projectId: 'project-a',
      question: task,
      capabilityInputs: {
        'tool:document.open': {
          byStep: { 'open-current-edit-session': { path: 'docs/weekly-report.md' } },
        },
        'tool:document.propose_edit': {
          byStep: {
            'propose-current-edit': {
              edits: [{ find: 'old total', replace: 'new total' }],
              rationale: 'Correct the current report total.',
            },
          },
        },
      },
    },
  });
  assert.equal(execution.status, 'succeeded', JSON.stringify(execution));
  assert.equal(execution.adaptationVerification.passed, true);
  assert.ok(execution.adaptationVerification.evidence.some((item) => item.includes('document_proposal_created')));
  assert.deepEqual(calls.map((item) => item.toolName), ['document.open', 'document.propose_edit']);
});
