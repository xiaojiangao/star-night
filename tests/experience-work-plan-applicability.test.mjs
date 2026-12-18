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
      },
      {
        id: 'compare-details',
        objective: '对照明细与统计窗口并解释差额',
        action: '对照明细与统计窗口并解释差额',
        expectedOutputs: ['可复核的差异诊断'],
        verification: ['结论由来源证据支持'],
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
