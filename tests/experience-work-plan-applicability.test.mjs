import test from 'node:test';
import assert from 'node:assert/strict';

import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { evaluateProjectExperienceApplicability } from '../src/core/project-experience-work-plan.js';
import { compileExperienceWorkPlan } from '../src/core/experience-work-plan.js';

const experience = {
  id: 'exp-weekly-report-diagnosis',
  projectId: 'project-a',
  status: 'verified',
  currentVersion: 2,
  applicability: {
    runtimeMatch: {
      matchPhrases: ['排查周报汇总数与明细不一致'],
      excludedTerms: ['删除项目文件'],
    },
  },
  strategy: {
    steps: [
      {
        id: 'locate-sources',
        objective: '定位周报汇总和原始来源',
        action: '定位周报汇总和原始来源',
        expectedOutputs: ['来源清单'],
        verification: ['来源均可追溯'],
        evidenceRefs: ['tool_call:source-locate-1'],
      },
      {
        id: 'compare-details',
        objective: '对照明细与统计窗口并解释差额',
        action: '对照明细与统计窗口并解释差额',
        expectedOutputs: ['可复核的差异诊断'],
        verification: ['结论由来源证据支持'],
        evidenceRefs: ['tool_call:source-compare-1'],
      },
    ],
  },
};

const task = '请诊断 weekly-report.md 中汇总数与明细不一致的原因，核对原始来源和统计窗口。';

test('an adaptable match is not executed without model-mediated comparison and revalidation', () => {
  const applicability = evaluateProjectExperienceApplicability({
    task,
    experience,
    taskProjectId: 'project-a',
  });
  assert.deepEqual(
    { decision: applicability.decision, score: applicability.score, risk: applicability.risk },
    { decision: 'adaptable', score: 0.82, risk: 0.15 },
  );

  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = engine.prepare({ task, taskProjectId: 'project-a' });

  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(planning.experienceIds.length, 0);
  assert.equal(planning.decisions[0].decision, 'rejected');
  assert.equal(planning.decisions[0].reason, 'adaptation_requires_model_review');
});


test('an exact grounded runtime phrase remains eligible for deterministic direct reuse', () => {
  const exactTask = '请排查周报汇总数与明细不一致。';
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = engine.prepare({ task: exactTask, taskProjectId: 'project-a' });

  assert.equal(planning.mode, 'experience_plan');
  assert.equal(planning.decisions[0].decision, 'selected');
  assert.equal(planning.plan.source.applicability.decision, 'direct');
  assert.equal(planning.plan.steps.length, 2);
});

test('model review builds a task-specific plan only from grounded source steps', async () => {
  const generated = {
    decision: 'adapt',
    experienceId: experience.id,
    reason: 'The same reconciliation mechanism applies, with the current task requiring an explicit window comparison.',
    differences: ['The current artifact is weekly-report.md rather than the original report.'],
    requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'inspect-current-sources', reason: 'Confirm current report and ledger sources were verified.' }],
    steps: [
      {
        id: 'inspect-current-sources',
        basedOnStepIds: ['locate-sources'],
        objective: 'Locate the current weekly report and its authoritative ledger.',
        operations: ['Resolve the current report source and the corresponding raw ledger.'],
        preconditions: ['The current project scope is authorized.'],
        expectedOutputs: ['Current report and ledger references.'],
        verification: ['Both references resolve within the current project.'],
        dependsOn: [],
        failureHandling: 'Stop if either source is missing or outside the project.',
      },
      {
        id: 'reconcile-current-window',
        basedOnStepIds: ['compare-details'],
        objective: 'Reconcile the current report details using the same reporting window.',
        operations: ['Compare each detail total and explain the measured difference.'],
        preconditions: ['The report and ledger references have been verified.'],
        expectedOutputs: ['A task-specific reconciliation with a quantified difference.'],
        verification: ['Every comparison is supported by current source evidence.'],
        dependsOn: ['inspect-current-sources'],
        failureHandling: 'Do not infer a cause when the source evidence is incomplete.',
      },
    ],
  };
  const calls = [];
  const provider = {
    async generate(request) {
      calls.push(request);
      return { text: JSON.stringify(generated) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });
  assert.equal(calls.length, 1);
  assert.equal(planning.mode, 'experience_plan');
  assert.equal(planning.modelReview, true);
  assert.equal(planning.providerCalls, 1);
  assert.equal(planning.plan.source.applicability.decision, 'adaptable');
  assert.deepEqual(planning.plan.steps.map((step) => step.id), [
    'inspect-current-sources',
    'reconcile-current-window',
  ]);
  assert.match(planning.plan.steps[0].objective, /current weekly report/);
  assert.notEqual(planning.plan.steps[0].objective, experience.strategy.steps[0].objective);
  assert.deepEqual(planning.plan.steps[1].dependsOn, ['inspect-current-sources']);
  assert.equal(planning.plan.executionAuthorized, false);
  assert.equal(planning.decisions[0].selection, 'model_reviewed_adaptation');
  assert.equal(planning.plan.source.adaptation.reviewed, true);
  assert.equal(planning.plan.source.adaptation.stepMappings.length, 2);
  assert.deepEqual(planning.plan.source.adaptation.stepMappings[0].evidenceRefs, ['tool_call:source-locate-1']);
});

test('model review receives trusted concrete bindings for abstract learned Capabilities', async () => {
  const learnedExperience = {
    ...experience,
    strategy: {
      steps: [
        {
          ...experience.strategy.steps[0],
          _sourceCapability: 'repository.search',
        },
        {
          ...experience.strategy.steps[1],
          capability: 'repository.read',
        },
      ],
    },
  };
  const bindings = {
    'repository.search': { id: 'tool:file.search', toolName: 'file.search' },
    'repository.read': { id: 'tool:file.read', toolName: 'file.read' },
  };
  const capabilityRuntime = {
    listCapabilityIds: () => Object.values(bindings).map((item) => item.id),
    resolveCapabilityForTool: () => null,
    resolveCapabilityForAbstractId: (id) => bindings[id] ?? null,
  };
  let request;
  const provider = {
    async generate(input) {
      request = input;
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: learnedExperience.id,
        reason: 'The source method transfers when its current-task search and read checks are bound to the authorized source Capabilities.',
        differences: ['The current task supplies a new report path and requires both source discovery and content verification.'],
        requiredChecks: [
          { type: 'file_search_nonempty', stepId: 'locate-current-source', reason: 'Verify the current task search returns at least one source hit.' },
          { type: 'file_read_current_task_input', stepId: 'read-current-source', reason: 'Verify the current task file was read with content hash and evidence.' },
        ],
        steps: [
          {
            id: 'locate-current-source',
            basedOnStepIds: ['locate-sources'],
            objective: 'Locate the source selected by the current task.',
            operations: ['Search within the current project for the requested report source.'],
            preconditions: ['The current project scope is authorized.'],
            expectedOutputs: ['At least one current report source hit.'],
            verification: ['The current task search returns a non-empty result.'],
            dependsOn: [],
            failureHandling: 'Stop if the current task source cannot be located.',
          },
          {
            id: 'read-current-source',
            basedOnStepIds: ['compare-details'],
            objective: 'Read and verify the current task report source.',
            operations: ['Read the current task report and preserve its content hash.'],
            preconditions: ['The current source has been located.'],
            expectedOutputs: ['Current report content and content hash.'],
            verification: ['The returned path matches the current task input and includes a content hash.'],
            dependsOn: ['locate-current-source'],
            failureHandling: 'Stop if the current report cannot be read or verified.',
          },
        ],
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [learnedExperience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
    capabilityRuntime,
    requireCapabilities: true,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
    model: 'test-model',
  });

  assert.equal(planning.mode, 'experience_plan', JSON.stringify(planning.decisions));
  assert.equal(planning.decisions[0].selection, 'model_reviewed_adaptation');
  assert.deepEqual(JSON.parse(request.prompt.user).sourceCapabilityBindings, [
    { stepId: 'locate-sources', abstractCapabilityId: 'repository.search', toolName: 'file.search' },
    { stepId: 'compare-details', abstractCapabilityId: 'repository.read', toolName: 'file.read' },
  ]);
  assert.deepEqual(planning.plan.steps.map((step) => step.operationRef.toolName), [
    'file.search',
    'file.read',
  ]);
  assert.deepEqual(planning.plan.steps[1].dependsOn, ['locate-current-source']);
  assert.deepEqual(planning.plan.source.adaptation.requiredChecks.map((check) => check.type), [
    'file_search_nonempty',
    'file_read_current_task_input',
  ]);
});

test('model adaptation rejects natural-language branch conditions unsupported by the production runtime', async () => {
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: experience.id,
        reason: 'Conditional branch cannot be evaluated by the production host.',
        differences: ['The current task wording and evidence scope differ from the source task.'],
        requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'conditional', reason: 'Verify the conditional source step.' }],
        steps: [{
          id: 'conditional',
          basedOnStepIds: ['locate-sources'],
          objective: 'Inspect the current source.',
          operations: ['Read the current source.'],
          expectedOutputs: ['Current source content.'],
          verification: ['Source content is evidenced.'],
          dependsOn: [],
          branchConditions: ['Only continue if the report is current.'],
          failureHandling: 'Stop when the report is stale.',
        }],
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(planning.decisions[0].decision, 'rejected');
  assert.equal(planning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_FIELDS_INVALID');
});

test('model review cannot invent source steps, tools, or capability bindings', async () => {
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: experience.id,
        reason: 'attempted tool injection',
        differences: ['The current task wording and evidence scope differ from the source task.'],
        requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'injected', reason: 'Verify the injected step.' }],
        steps: [{
          id: 'injected',
          basedOnStepIds: ['not-a-real-source-step'],
          objective: 'Run an invented operation',
          operations: ['Run it'],
          expectedOutputs: ['Done'],
          verification: ['Check it'],
          dependsOn: [],
          failureHandling: 'Stop',
          toolName: 'filesystem.delete',
        }],
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(planning.decisions[0].decision, 'rejected');
  assert.equal(planning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_FIELDS_INVALID');
});

test('model rejection or missing model provider keeps adaptable Experience out of execution', async () => {
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'reject',
        experienceId: experience.id,
        reason: 'The current task constraints differ materially.',
        differences: ['The source window cannot be reconciled.'],
        requiredChecks: [],
        steps: [],
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const rejected = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(rejected.mode, 'full_exploration');
  assert.equal(rejected.plan, null);
  assert.equal(rejected.decisions[0].reason, 'model_review_rejected');

  const unavailable = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
  });
  assert.equal(unavailable.mode, 'full_exploration');
  assert.equal(unavailable.decisions[0].reason, 'adaptation_requires_model_review');
});

test('model review usage counts provider requests that fail before returning a response', async () => {
  let calls = 0;
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider: {
      async generate() {
        calls += 1;
        throw new Error('provider request failed');
      },
    },
  });

  assert.equal(calls, 1);
  assert.equal(planning.providerCalls, 1);
  assert.deepEqual(planning.modelUsage, { inputTokens: 0, outputTokens: 0 });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.decisions[0].reason, 'model_adaptation_failed');
});

test('model review work is bounded when multiple adaptable Experiences are retrieved', async () => {
  const candidates = [0, 1, 2].map((index) => ({
    ...experience,
    id: `exp-adaptable-${index}`,
  }));
  let calls = 0;
  const provider = {
    async generate() {
      calls += 1;
      return {
        text: JSON.stringify({
          decision: 'reject',
          experienceId: candidates[calls - 1].id,
          reason: 'Not sufficiently transferable.',
          differences: [],
          requiredChecks: [],
          steps: [],
        }),
      };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => candidates },
    evaluateApplicability: evaluateProjectExperienceApplicability,
    maxModelReviews: 2,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(calls, 2);
  assert.equal(planning.providerCalls, 2);
  assert.equal(planning.modelReview, true);
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.decisions.filter((item) => item.reason === 'model_review_rejected').length, 2);
  assert.equal(planning.decisions.filter((item) => item.reason === 'adaptation_requires_model_review').length, 1);
});

test('model adaptation rejects source steps without persisted evidence references', async () => {
  const ungrounded = {
    ...experience,
    strategy: {
      steps: experience.strategy.steps.map(({ evidenceRefs, ...step }) => step),
    },
  };
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: ungrounded.id,
        reason: 'The strategy appears reusable.',
        differences: ['The current task wording and evidence scope differ from the source task.'],
        requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'adapted-step', reason: 'Verify grounded current source evidence.' }],
        steps: [{
          id: 'adapted-step',
          basedOnStepIds: ['locate-sources'],
          objective: 'Inspect current report sources.',
          operations: ['Locate the current report sources.'],
          expectedOutputs: ['Current source references.'],
          verification: ['Every current source has a reference.'],
          dependsOn: [],
          failureHandling: 'Stop if a source is missing.',
        }],
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [ungrounded] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(planning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_SOURCE_EVIDENCE_MISSING');
});

test('model adaptation cannot expand beyond a bounded multiple of grounded source steps', async () => {
  const provider = {
    async generate() {
      return { text: JSON.stringify({
        decision: 'adapt',
        experienceId: experience.id,
        reason: 'Attempted oversized expansion.',
        differences: ['The current task wording and evidence scope differ from the source task.'],
        requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'adapted-1', reason: 'Verify the first adapted step.' }],
        steps: Array.from({ length: 5 }, (_, index) => ({
          id: `adapted-${index + 1}`,
          basedOnStepIds: [index % 2 ? 'compare-details' : 'locate-sources'],
          objective: `Current task step ${index + 1}`,
          operations: ['Inspect current task evidence.'],
          expectedOutputs: ['Current task output.'],
          verification: ['Output is grounded.'],
          dependsOn: [],
          failureHandling: 'Stop on missing evidence.',
        })),
      }) };
    },
  };
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const planning = await engine.prepareWithModelReview({
    task,
    taskProjectId: 'project-a',
    provider,
  });
  assert.equal(planning.mode, 'full_exploration');
  assert.equal(planning.plan, null);
  assert.equal(planning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_STEP_LIMIT');
});

test('adaptable compilation still rejects scores below its floor and excessive risk', () => {
  const base = {
    experience,
    task,
    taskProjectId: 'project-a',
  };
  assert.throws(() => compileExperienceWorkPlan({
    ...base,
    applicability: { decision: 'adaptable', score: 0.79, risk: 0.15 },
  }), (error) => error.code === 'WORK_PLAN_NOT_APPLICABLE');

  assert.throws(() => compileExperienceWorkPlan({
    ...base,
    applicability: { decision: 'adaptable', score: 0.82, risk: 0.21 },
  }), (error) => error.code === 'WORK_PLAN_NOT_APPLICABLE');
});

test('adaptable transfer remains excluded when an explicit exclusion condition matches', () => {
  const applicability = evaluateProjectExperienceApplicability({
    task: '请诊断汇总数与明细不一致并删除项目文件。',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(applicability.decision, 'rejected');
  assert.equal(applicability.reason, 'excluded_task_condition');
});


test('quoted Experience phrases in translation or explanation requests do not activate execution', () => {
  const translation = evaluateProjectExperienceApplicability({
    task: '请把“排查周报汇总数与明细不一致”这句话翻译成英文，不要执行排查。',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(translation.decision, 'rejected');
  assert.equal(translation.reason, 'non_execution_task_intent');

  const explanation = evaluateProjectExperienceApplicability({
    task: '请解释这句话“排查周报汇总数与明细不一致”的含义。',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(explanation.decision, 'rejected');
  assert.equal(explanation.reason, 'non_execution_task_intent');
});

test('explicitly negated operational requests do not activate an Experience', () => {
  const applicability = evaluateProjectExperienceApplicability({
    task: '不要排查周报汇总数与明细不一致，只记录这句话。',
    experience,
    taskProjectId: 'project-a',
  });
  assert.equal(applicability.decision, 'rejected');
  assert.equal(applicability.reason, 'non_execution_task_intent');
});


test('model adaptation rejects unsupported and Capability-mismatched executable checks', async () => {
  const cases = [
    {
      check: { type: 'invented_runtime_check', stepId: 'adapted-step', reason: 'Unregistered check.' },
      reason: 'WORK_PLAN_ADAPTATION_CHECKS_INVALID',
    },
    {
      check: {
        type: 'file_read_current_task_input',
        stepId: 'adapted-step',
        reason: 'Require the current task file input.',
      },
      reason: 'WORK_PLAN_ADAPTATION_CHECK_BINDING_INVALID',
    },
  ];

  for (const item of cases) {
    const provider = {
      async generate() {
        return { text: JSON.stringify({
          decision: 'adapt',
          experienceId: experience.id,
          reason: 'The method can transfer only with an executable current-task check.',
          differences: ['The current source differs from the original source.'],
          requiredChecks: [item.check],
          steps: [{
            id: 'adapted-step',
            basedOnStepIds: ['locate-sources'],
            objective: 'Inspect the current source.',
            operations: ['Read the current task source.'],
            expectedOutputs: ['Current source content.'],
            verification: ['Current source evidence is present.'],
            dependsOn: [],
            failureHandling: 'Stop if current source evidence is missing.',
          }, {
            id: 'adapted-compare-step',
            basedOnStepIds: ['compare-details'],
            objective: 'Compare current source details.',
            operations: ['Compare the current report and ledger values.'],
            expectedOutputs: ['A source-backed comparison.'],
            verification: ['The comparison is supported by current evidence.'],
            dependsOn: ['adapted-step'],
            failureHandling: 'Stop if the source comparison cannot be verified.',
          }],
        }) };
      },
    };
    const engine = new ExperienceWorkPlanEngine({
      experienceService: { searchExperiences: () => [experience] },
      evaluateApplicability: evaluateProjectExperienceApplicability,
    });
    const planning = await engine.prepareWithModelReview({
      task,
      taskProjectId: 'project-a',
      provider,
    });

    assert.equal(planning.mode, 'full_exploration');
    assert.equal(planning.plan, null);
    assert.equal(planning.decisions[0].reason, item.reason);
    assert.deepEqual(planning.rejectedExperienceIds, [experience.id]);
  }
});
