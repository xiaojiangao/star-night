import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createExperienceModelAdapter,
  ExperienceModelAdapterError,
} from '../src/core/experience-model-adapter.js';

test('extractCandidate prompt matches the capability-agnostic method contract', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request ??= input;
        return { text: JSON.stringify({ title: 'candidate', summary: 'summary', claims: [] }) };
      },
    },
    model: 'test-model',
  });

  await adapter.extractCandidate({
    episode: {
      id: 'episode-method-1',
      task: 'Review docs/evidence/source and include record_type: source.',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['tool_call:call-1'],
  });

  assert.match(request.prompt.system, /"causal":\{"statement"/);
  assert.match(request.prompt.system, /"methodMatch":\{"operationClass"/);
  assert.match(request.prompt.system, /"sourceQuotes":\{"operationClass":string/);
  assert.match(request.prompt.system, /"exclusions":\{"conditions":\[string\]\}/);
  assert.match(request.prompt.system, /"dependsOn":\[string\]/);
  assert.match(request.prompt.system, /"failureHandling":string/);
  assert.match(request.prompt.system, /步骤不得输出 tool 或 capability 字段/);
  assert.match(request.prompt.system, /不得由模型自行指定具体工具或发明 capability ID/);
  assert.equal(request.maxTokens, 16000);
  assert.match(request.prompt.system, /输出预算必须严格控制/);
  assert.match(request.prompt.system, /claims 最多 5 条/);
  assert.match(request.prompt.system, /路径、marker、实体名、决策码和必含短语视为每个 Episode 的动态验收数据/);
  assert.match(request.prompt.system, /按当前任务的 answer contract 逐项核对来源引用与验证收据/);
  assert.match(request.prompt.system, /不同 Episode 中选择了不同分支，不代表方法不同/);
  assert.match(request.prompt.system, /不得把本次单一分支的根因、风险后果或恢复动作单独提炼/);
   assert.match(request.prompt.system, /具体事故 ID、服务名、版本号/);
   assert.match(request.prompt.system, /必须尝试填写 applicability.methodMatch/);
   assert.match(request.prompt.system, /每条 claimType=strategy 的 evidenceRefs 也必须至少包含/);
  assert.match(request.prompt.system, /输出一个综合 strategy Claim/);
  assert.match(request.prompt.system, /strategy.steps 最多 5 步/);
  assert.match(request.prompt.system, /excludedTerms 只允许保存 task 原文/);
  assert.match(request.prompt.system, /没有证据时允许空数组，不得编造/);
  const payload = JSON.parse(request.prompt.user);
  assert.equal(payload.episode.id, 'episode-method-1');
  assert.deepEqual(payload.episode.toolCalls, [
    { id: 'call-1', tool: 'file.search', status: 'succeeded' },
  ]);
});

test('extractCandidate keeps conditional method structure in the bounded JSON retry', async () => {
  let calls = 0;
  let retrySystem = '';
  const candidate = {
    title: 'Conditional recovery method',
    summary: 'Inspect evidence and choose the safe branch.',
    problem: {
      statement: 'Determine the safe incident recovery branch.',
      evidenceRefs: ['agent_run:run-conditional-retry'],
    },
    problemEvidenceRefs: ['agent_run:run-conditional-retry'],
    strategy: { steps: [{
      id: 'inspect-and-decide',
      objective: 'Inspect the decision predicates',
      action: 'Check migration, compatibility and tested down-migration evidence',
      dependsOn: [],
      verification: ['The selected branch follows the inspected predicates'],
      risk: 'A missing predicate may make rollback unsafe',
      failureHandling: 'Stop and preserve evidence if a predicate cannot be verified',
      evidenceRefs: ['tool_call:call-1'],
    }] },
    applicability: { methodMatch: {
      operationClass: 'read_only_incident_recovery',
      scope: 'Current project incident evidence',
      selection: { kind: 'identifier_prefix', field: 'incident_id', value: 'INC-' },
      sourceQuotes: { operationClass: 'Read-only incident recovery analysis', scope: 'incident recovery analysis', selection: 'frontmatter incident_id with INC- identifier prefix' },
      exclusions: [],
    }, runtimeMatch: { matchPhrases: ['Read-only incident recovery analysis'], requiredTerms: [], excludedTerms: [] } },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Inspect recovery predicates and select the corresponding safe branch.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-1'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) return { text: 'truncated response {' };
        retrySystem = prompt.system;
        return { text: JSON.stringify(candidate) };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-conditional-retry',
      task: 'Read-only incident recovery analysis. Select target using frontmatter incident_id with INC- identifier prefix.',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-conditional-retry', 'tool_call:call-1'],
  });

  assert.equal(calls, 2);
  assert.match(retrySystem, /必须输出 applicability.methodMatch/);
  assert.match(retrySystem, /统一的条件化 strategy/);
  assert.equal(result.applicability.methodMatch.selection.kind, 'identifier_prefix');
  assert.equal(result._extractionRepair.attempted, false);
});

test('extractCandidate repairs missing problem statement and exact runtime match anchors', async () => {
  let calls = 0;
  let repairSystem = '';
  const task = 'Inspect migration state for incident INC-2042. Select the incident using incident_id: INC-2042.';
  const initial = {
    title: 'Conditional incident investigation',
    summary: 'Inspect migration evidence and select the safe branch.',
    strategy: { steps: [{
      id: 'inspect-migration',
      objective: 'Inspect migration evidence',
      action: 'Check migration state and compatibility evidence',
      dependsOn: [],
      verification: ['The selected branch is supported by inspected evidence'],
      risk: 'Missing migration evidence can make the decision unsafe',
      failureHandling: 'Stop and preserve evidence when a predicate is unknown',
      evidenceRefs: ['tool_call:call-1'],
    }] },
    applicability: {
      methodMatch: {
        operationClass: 'read_only_incident_investigation',
        scope: 'Current incident migration evidence',
        selection: { kind: 'identifier_prefix', field: 'incident_id', value: 'INC-' },
        sourceQuotes: {
          operationClass: 'Inspect migration state for incident INC-2042',
          scope: 'migration state for incident INC-2042',
          selection: 'incident_id: INC-2042',
        },
        exclusions: [],
      },
      runtimeMatch: { matchPhrases: [], requiredTerms: [], excludedTerms: [] },
    },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Inspect migration predicates before selecting a recovery branch.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-1'],
    }],
  };
  const repaired = {
    problem: {
      statement: 'Determine the safe incident recovery branch from current migration evidence.',
      evidenceRefs: ['agent_run:run-1'],
    },
    problemEvidenceRefs: ['agent_run:run-1'],
    applicability: {
      runtimeMatch: {
        matchPhrases: ['Inspect migration state for incident INC-2042'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 2) {
          repairSystem = prompt.system;
          assert.match(prompt.system, /missingFields 包含 problem\.statement/);
          assert.match(prompt.system, /missingFields 包含 applicability\.runtimeMatch/);
        }
        return { text: JSON.stringify(calls === 1 ? initial : repaired) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-problem-runtime-repair',
      task,
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-1', 'tool_call:call-1'],
  });
  assert.equal(calls, 2);
  assert.match(repairSystem, /逐字摘录至少一个连续短语/);
  assert.match(repairSystem, /answer contract 中的路径、marker、实体名、决策码和必含短语是本 Episode 的动态验收数据/);
  assert.equal(result.problem.statement, repaired.problem.statement);
  assert.deepEqual(result.applicability.runtimeMatch.matchPhrases, repaired.applicability.runtimeMatch.matchPhrases);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
  assert.equal(result._extractionRepair.repaired, true);
});

test('extractCandidate replaces malformed Claim entries with valid evidence-grounded repair Claims', async () => {
  let calls = 0;
  const initial = {
    title: 'Original title',
    summary: 'Original summary',
    problem: { statement: 'Investigate a constrained incident', evidenceRefs: ['agent_run:run-1'] },
    strategy: { steps: [{
      id: 'step-1', objective: 'Search evidence', action: 'Search the scoped records',
      dependsOn: [], verification: ['Relevant records are found'], risk: 'Scope may be too broad',
      failureHandling: 'Keep the scope unchanged', evidenceRefs: ['tool_call:call-1'],
    }] },
    applicability: { methodMatch: {
      operationClass: 'scoped_read_only_investigation', scope: 'Current project evidence',
      selection: { kind: 'exact_text', value: 'record_type: incident' },
      sourceQuotes: { operationClass: 'Review record_type: incident evidence', scope: 'record_type: incident evidence', selection: 'record_type: incident' },
      exclusions: [],
    }, runtimeMatch: { matchPhrases: ['Review record_type: incident evidence'], requiredTerms: [], excludedTerms: [] } },
    exclusions: { conditions: [] },
    claims: [{ type: 'strategy', text: 'Malformed aliases must not be persisted' }],
  };
  const repaired = {
    title: 'Replacement title',
    summary: 'Replacement summary',
    claims: [{
      claimType: 'strategy',
      statement: 'Search each authorized record type independently and preserve empty results.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-1'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 2) {
          assert.match(prompt.system, /不得用 type、kind、content、text 等别名替代 claimType\/statement/);
          assert.match(prompt.system, /claims 每项必须使用 claimType、statement、stage、scope、evidenceRefs/);
        }
        return { text: JSON.stringify(calls === 1 ? initial : repaired) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-malformed-claims',
      task: 'Review record_type: incident evidence',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-1', 'tool_call:call-1'],
  });
  assert.equal(calls, 2);
  assert.equal(result.title, 'Original title');
  assert.deepEqual(result.claims.map((claim) => claim.claimType), ['strategy']);
  assert.match(result.claims[0].statement, /independently/);
  assert.equal(result._extractionRepair.repaired, true);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
});

test('extractCandidate repairs fragmented one-step strategy Claims into one evidence-grounded method Claim', async () => {
  let calls = 0;
  let repairSystem = '';
  const task = 'Review weekly report evidence for docs/weekly-report.md and compare the source records.';
  const initial = {
    title: 'Evidence-led report reconciliation',
    summary: 'Locate the report source and compare its records.',
    problem: {
      statement: 'Reconcile the weekly report against its source records.',
      evidenceRefs: ['agent_run:run-report-method'],
    },
    problemEvidenceRefs: ['agent_run:run-report-method'],
    strategy: {
      objective: 'Reconcile report values against source records',
      steps: [
        {
          id: 'locate-sources',
          objective: 'Locate the report and source records',
          action: 'Find the authoritative report and source records',
          dependsOn: [],
          verification: ['The report and source records are identified'],
          risk: 'A non-authoritative file may be selected',
          failureHandling: 'Stop when authoritative sources cannot be identified',
          evidenceRefs: ['tool_call:call-search'],
        },
        {
          id: 'compare-records',
          objective: 'Compare report values with source records',
          action: 'Read and compare the relevant records',
          dependsOn: ['locate-sources'],
          verification: ['The comparison is supported by the source records'],
          risk: 'The comparison may omit a relevant record',
          failureHandling: 'Do not conclude while source coverage is incomplete',
          evidenceRefs: ['tool_call:call-read'],
        },
      ],
    },
    applicability: {
      methodMatch: {
        operationClass: 'read_only_report_reconciliation',
        scope: 'weekly report evidence',
        selection: { kind: 'exact_text', value: 'docs/weekly-report.md' },
        sourceQuotes: {
          operationClass: 'Review weekly report evidence',
          scope: 'weekly report evidence',
          selection: 'docs/weekly-report.md',
        },
        exclusions: [],
      },
      runtimeMatch: {
        matchPhrases: ['Review weekly report evidence'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
    exclusions: { conditions: [] },
    claims: [
      {
        claimType: 'strategy',
        statement: 'Locate the authoritative report and source records.',
        stage: 'workflow',
        scope: { durability: 'reusable' },
        evidenceRefs: ['tool_call:call-search'],
      },
      {
        claimType: 'strategy',
        statement: 'Compare report values with the source records.',
        stage: 'workflow',
        scope: { durability: 'reusable' },
        evidenceRefs: ['tool_call:call-read'],
      },
    ],
  };
  const repaired = {
    claims: [{
      claimType: 'strategy',
      statement: 'Locate authoritative report and source records, then compare the report values against those records before concluding.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-search', 'tool_call:call-read'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 2) {
          repairSystem = prompt.system;
          assert.match(prompt.system, /claims\.strategyMethodCoverage/);
          assert.match(prompt.system, /不要保留逐步骤拆分的 strategy Claim/);
        }
        return { text: JSON.stringify(calls === 1 ? initial : repaired) };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-report-method',
      task,
      outcomeStatus: 'success',
      toolCalls: [
        { id: 'call-search', tool: 'file.search', status: 'succeeded' },
        { id: 'call-read', tool: 'file.read', status: 'succeeded' },
      ],
    },
    evidence: [
      'agent_run:run-report-method',
      'tool_call:call-search',
      'tool_call:call-read',
    ],
  });

  assert.equal(calls, 2);
  assert.match(repairSystem, /statement 必须概括这些步骤的完整顺序/);
  assert.equal(result.claims.length, 1);
  assert.equal(result.claims[0].statement, repaired.claims[0].statement);
  assert.deepEqual(result.claims[0].evidenceRefs, [
    'tool_call:call-search',
    'tool_call:call-read',
  ]);
  assert.deepEqual(result._extractionRepair.missingBefore, ['claims.strategyMethodCoverage']);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
  assert.equal(result._extractionRepair.repaired, true);
});

test('extractCandidate retains structured Experience usage feedback in its model payload', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request = input;
        return {
          text: JSON.stringify({
            title: 'Recoverable multi-step method',
            summary: 'Use prior execution feedback to refine the method.',
            claims: [],
          }),
        };
      },
    },
  });
  await adapter.extractCandidate({
    episode: {
      id: 'episode-usage-extraction',
      task: 'Retry the failed cross-check after correcting the source.',
      outcomeStatus: 'success',
      experienceUsages: [{
        id: 'usage-1',
        experienceId: 'experience-1',
        experienceVersionId: 'version-2',
        stage: 'executed',
        decision: 'failed',
        outcome: 'failed',
        detail: { stepId: 'cross-check', stepStatus: 'failed', verificationStatus: 'failed' },
      }],
      evidenceRefs: ['experience_usage:usage-1'],
    },
    evidence: ['experience_usage:usage-1'],
  });
  const payload = JSON.parse(request.prompt.user);
  assert.deepEqual(payload.episode.experienceUsages, [{
    id: 'usage-1',
    experienceId: 'experience-1',
    experienceVersionId: 'version-2',
    stage: 'executed',
    decision: 'failed',
    outcome: 'failed',
    detail: { stepId: 'cross-check', stepStatus: 'failed', verificationStatus: 'failed' },
  }]);
  assert.match(request.prompt.system, /episode\.experienceUsages 是本次 Episode/);
});

test('compareEpisode calls the configured provider with bounded, explicit comparison instructions', async () => {
  let request;
  const controller = new AbortController();
  const adapter = createExperienceModelAdapter({
    provider: {
      name: 'test-provider',
      async generate(input) {
        request = input;
        return {
          text: JSON.stringify({
            assessments: [{
              claimId: 'claim-1',
              relation: 'supports',
              evidenceRefs: ['tool_call:call-2'],
            }],
          }),
        };
      },
    },
    model: 'test-model',
    compareMaxChars: 2000,
  });

  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-2',
      task: '完成报表导出',
      outcomeStatus: 'success',
      evidenceRefs: ['tool_call:call-2'],
      methodEvidence: [{ claimId: 'claim-1', observedCurrentCalls: [{ ref: 'tool_call:call-2' }] }],
      experienceUsages: [{
        id: 'usage-1',
        experienceId: 'experience-1',
        experienceVersionId: 'version-3',
        stage: 'executed',
        decision: 'direct',
        outcome: 'failed',
        detail: { stepId: 'cross-check', verificationStatus: 'failed' },
      }],
      events: [{ type: 'tool', result: 'saved' }],
    },
    signal: controller.signal,
    experience: {
      id: 'experience-1',
      title: '报表导出经验',
      summary: '先检查数据范围再导出',
      claims: [{ id: 'claim-1', claimType: 'strategy', statement: '先检查数据范围' }],
    },
  });

  assert.deepEqual(result.assessments[0], {
    claimId: 'claim-1',
    relation: 'supports',
    evidenceRefs: ['tool_call:call-2'],
  });
  assert.equal(request.model, 'test-model');
  assert.equal(request.signal, controller.signal);
  assert.match(request.prompt.system, /supports\|contradicts\|extends\|new_claim\|not_applicable\|insufficient_evidence/);
  assert.match(request.prompt.system, /不得引用旧 Episode 的证据/);
  assert.match(request.prompt.system, /同一可复用命题/);
  assert.match(request.prompt.system, /strategy Claim 的正向支持证据必须至少包含/);
  assert.match(request.prompt.system, /明确确认某条件不存在/);
  assert.match(request.prompt.system, /比较的是核验程序及其适用范围，不是每次任务的验收数据/);
  assert.match(request.prompt.system, /不得仅因动态验收值不同返回 insufficient_evidence/);
   assert.match(request.prompt.system, /不得把当前 Episode 的分支结果/);
   assert.match(request.prompt.system, /methodEvidence 是 Runtime 根据既有 Claim/);
  assert.match(request.prompt.system, /relation=contradicts/);
  const payload = JSON.parse(request.prompt.user);
  assert.equal(payload.currentEpisode.id, 'episode-2');
  assert.deepEqual(payload.currentEpisode.methodEvidence, [{ claimId: 'claim-1', observedCurrentCalls: [{ ref: 'tool_call:call-2' }] }]);
  assert.deepEqual(payload.currentEpisode.experienceUsages, [{
    id: 'usage-1',
    experienceId: 'experience-1',
    experienceVersionId: 'version-3',
    stage: 'executed',
    decision: 'direct',
    outcome: 'failed',
    detail: { stepId: 'cross-check', verificationStatus: 'failed' },
  }]);
  assert.equal(payload.existingExperience.claims[0].id, 'claim-1');
});

test('compareEpisode retries one malformed JSON completion without changing the comparison payload', async () => {
  const requests = [];
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        requests.push(input);
        if (requests.length === 1) {
          return { text: '{"assessments":[{"claimId":"claim-parse","relation":"supports"' };
        }
        return { text: JSON.stringify({ assessments: [{
          claimId: 'claim-parse',
          relation: 'supports',
          evidenceRefs: ['tool_call:current-parse'],
        }] }) };
      },
    },
    model: 'test-model',
  });

  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-parse-retry',
      task: 'Inspect current evidence and compare the reusable method.',
      outcomeStatus: 'success',
      evidenceRefs: ['tool_call:current-parse'],
    },
    experience: {
      id: 'experience-parse-retry',
      claims: [{
        id: 'claim-parse',
        claimType: 'strategy',
        statement: 'Inspect current evidence before deciding.',
      }],
    },
  });

  assert.equal(requests.length, 2);
  assert.match(requests[1].prompt.system, /上一次响应不是合法 JSON/);
  assert.equal(requests[1].prompt.user, requests[0].prompt.user,
    'format retry must preserve the exact comparison payload');
  assert.equal(requests[1].model, 'test-model');
  assert.deepEqual(result.assessments, [{
    claimId: 'claim-parse',
    relation: 'supports',
    evidenceRefs: ['tool_call:current-parse'],
  }]);
});

test('compareEpisode increases only the bounded retry budget when the first response is length-truncated', async () => {
  const requests = [];
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        requests.push(input);
        if (requests.length === 1) {
          return {
            text: '{"assessments":[',
            raw: { choices: [{ finish_reason: 'length' }] },
            usage: { outputTokens: 4096 },
          };
        }
        return { text: JSON.stringify({ assessments: [] }) };
      },
    },
    model: 'test-model',
  });

  const result = await adapter.compareEpisode({ episode: {}, experience: {} });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].maxTokens, 4096);
  assert.equal(requests[1].maxTokens, 8192);
  assert.deepEqual(result.assessments, []);
});

test('compareEpisode accepts fenced JSON and rejects a missing assessments array', async () => {
  const fenced = createExperienceModelAdapter({
    provider: {
      async generate() {
        return { text: '\`\`\`json\n{"assessments":[]}\n\`\`\`' };
      },
    },
  });
  assert.deepEqual(await fenced.compareEpisode({ episode: {}, experience: {} }), { assessments: [] });

  const malformed = createExperienceModelAdapter({
    provider: {
      async generate() {
        return { text: '{"result":[]}' };
      },
    },
  });
  await assert.rejects(
    () => malformed.compareEpisode({ episode: {}, experience: {} }),
    (error) => error instanceof ExperienceModelAdapterError
      && error.code === 'EXPERIENCE_MODEL_COMPARISON_INVALID',
  );
});


test('compareEpisode retries when the model omits an existing Claim assessment', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) return { text: JSON.stringify({ assessments: [
          { claimId: 'claim-1', relation: 'supports', evidenceRefs: ['tool_call:call-2'] },
        ] }) };
        assert.match(prompt.system, /必须只评估这一条/);
        assert.match(prompt.system, /claim-2/);
        const retryPayload = JSON.parse(prompt.user);
        assert.deepEqual(retryPayload.existingExperience.claims.map((claim) => claim.id), ['claim-2'],
          'retry payload must contain only the omitted Claim');
        return { text: JSON.stringify({ assessments: [
          { claimId: 'claim-2', relation: 'not_relevant', evidenceRefs: [] },
        ] }) };
      },
    },
    model: 'test-model',
  });
  const result = await adapter.compareEpisode({
    episode: { id: 'episode-2', evidenceRefs: ['tool_call:call-2'] },
    experience: { id: 'experience-1', claims: [
      { id: 'claim-1', claimType: 'strategy', statement: 'method A' },
      { id: 'claim-2', claimType: 'risk', statement: 'risk B' },
    ] },
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.assessments.map((item) => item.claimId), ['claim-1', 'claim-2']);
  assert.equal(result.assessments[0].relation, 'supports',
    'the first-pass support must survive the omitted-Claim retry');
  assert.deepEqual(result.assessments[0].evidenceRefs, ['tool_call:call-2']);
  assert.equal(result.assessments[1].relation, 'not_relevant');
});

test('compareEpisode retries from the structured payload when the first-pass context is truncated', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) {
          assert.match(prompt.user, /"truncated":true/);
          return { text: JSON.stringify({ assessments: [] }) };
        }
        const retryPayload = JSON.parse(prompt.user);
        assert.deepEqual(retryPayload.existingExperience.claims.map((claim) => claim.id), ['claim-missing']);
        assert.equal(retryPayload.currentEpisode.id, 'episode-large');
        return { text: JSON.stringify({ assessments: [
          { claimId: 'claim-missing', relation: 'not_relevant', evidenceRefs: [] },
        ] }) };
      },
    },
    model: 'test-model',
    compareMaxChars: 1800,
  });
  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-large',
      task: 'compare the current workflow',
      outcomeStatus: 'success',
      events: [{ text: 'x'.repeat(5000) }],
      evidenceRefs: ['tool_call:current'],
    },
    experience: {
      id: 'experience-large',
      claims: [{ id: 'claim-missing', claimType: 'strategy', statement: 'Reusable method' }],
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.assessments[0].claimId, 'claim-missing');
  assert.equal(result.assessments[0].relation, 'not_relevant');
});

test('compareEpisode retries each omitted Claim with compact evidence under the context budget', async () => {
  const calls = [];
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls.push(prompt);
        if (calls.length === 1) {
          assert.match(prompt.user, /"truncated":true/);
          return { text: JSON.stringify({ assessments: [
            { claimId: 'claim-1', relation: 'supports', evidenceRefs: ['tool_call:call-1'] },
          ] }) };
        }
        const payload = JSON.parse(prompt.user);
        assert.equal(payload.existingExperience.claims.length, 1);
        assert.ok(prompt.user.length <= 2400);
        assert.equal(payload.currentEpisode.id, 'episode-compact');
        const claimIndex = Number(payload.existingExperience.claims[0].id.split('-')[1]) - 1;
        const expectedRef = 'tool_call:call-' + (claimIndex + 1);
        assert.deepEqual(payload.currentEpisode.evidenceRefs, [expectedRef]);
        assert.deepEqual(payload.currentEpisode.toolCalls.map((call) => call.id), ['call-' + (claimIndex + 1)]);
        assert.deepEqual(payload.currentEpisode.evidenceCatalog.map((item) => item.ref), [expectedRef]);
        assert.ok(payload.currentEpisode.evidenceCatalog.every((item) => (
          item.metadata.largePayload === undefined
        )));
        return { text: JSON.stringify({ assessments: [{
          claimId: payload.existingExperience.claims[0].id,
          relation: 'not_relevant',
          evidenceRefs: [],
        }] }) };
      },
    },
    model: 'test-model',
    compareMaxChars: 2400,
  });
  const claims = ['claim-1', 'claim-2', 'claim-3', 'claim-4'].map((id) => ({
    id, claimType: 'strategy', statement: 'Reusable strategy ' + id,
  }));
  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-compact',
      task: 'compare a long workflow',
      outcomeStatus: 'success',
      answer: 'answer '.repeat(500),
      events: [{ text: 'x'.repeat(12000) }],
      toolCalls: claims.map((claim, index) => ({
        id: 'call-' + (index + 1), tool: 'file.read', status: 'succeeded',
        argsRedacted: { payload: 'x'.repeat(2000) },
      })),
      evidenceRefs: claims.map((claim, index) => 'tool_call:call-' + (index + 1)),
      evidenceCatalog: claims.map((claim, index) => ({
        ref: 'tool_call:call-' + (index + 1),
        sourceType: 'tool_call',
        sourceHash: 'hash-' + index,
        metadata: { runId: 'run-' + index, largePayload: 'x'.repeat(4000) },
      })),
      methodEvidence: claims.map((claim, index) => ({
        claimId: claim.id,
        linkedSourceSteps: [{ objective: 'inspect', action: 'read' }],
        observedCurrentCalls: [{ ref: 'tool_call:call-' + (index + 1), tool: 'file.read', status: 'succeeded' }],
      })),
    },
    experience: { id: 'experience-compact', claims },
  });
  assert.equal(calls.length, 4);
  assert.deepEqual(result.assessments.map((item) => item.claimId), claims.map((claim) => claim.id));
  assert.equal(result.assessments[0].relation, 'supports');
});


test('compareEpisode bounds oversized Claim and Episode fields before the per-Claim retry', async () => {
  const prompts = [];
  const expectedClaimStatement = 'Reusable claim '.repeat(100);
  const expectedClaimScope = { durability: 'reusable', conditions: ['condition '.repeat(50)] };
  const expectedClaimEvidenceRefs = ['tool_call:old-evidence', ...Array.from({ length: 14 }, (_, i) => 'episode:evidence-' + i)];
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        prompts.push(prompt);
        if (prompts.length === 1) return { text: JSON.stringify({ assessments: [] }) };
        const payload = JSON.parse(prompt.user);
        assert.ok(prompt.user.length <= 16000);
        assert.equal(payload.existingExperience.claims.length, 1);
        assert.equal(payload.existingExperience.claims[0].id, 'claim-oversized');
        assert.equal(payload.existingExperience.claims[0].statement, expectedClaimStatement);
        assert.deepEqual(payload.existingExperience.claims[0].scope, expectedClaimScope);
        assert.deepEqual(payload.existingExperience.claims[0].evidenceRefs, expectedClaimEvidenceRefs);
        assert.equal(payload.existingExperience.claims[0].internalLargeField, undefined);
        assert.ok(payload.currentEpisode.task.length <= 1200);
        assert.ok(payload.currentEpisode.answer.length <= 1200);
        assert.ok(payload.currentEpisode.methodEvidence[0].linkedSourceSteps[0].objective.length <= 180);
        assert.deepEqual(payload.currentEpisode.evidenceRefs, ['tool_call:call-oversized']);
        return { text: JSON.stringify({ assessments: [{
          claimId: 'claim-oversized',
          relation: 'supports',
          evidenceRefs: ['tool_call:call-oversized'],
        }] }) };
      },
    },
    compareMaxChars: 16000,
  });
  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-oversized',
      task: 'Task '.repeat(2000),
      outcomeStatus: 'success',
      answer: 'Answer '.repeat(2000),
      events: [{ summary: 'event '.repeat(1000), content: 'content '.repeat(1000) }],
      toolCalls: [{ id: 'call-oversized', tool: 'file.read', status: 'succeeded' }],
      methodEvidence: [{
        claimId: 'claim-oversized',
        linkedSourceSteps: [{ objective: 'objective '.repeat(200), action: 'action '.repeat(200) }],
        observedCurrentCalls: [{ ref: 'tool_call:call-oversized', tool: 'file.read', status: 'succeeded' }],
      }],
      evidenceCatalog: [{
        ref: 'tool_call:call-oversized',
        sourceType: 'tool_call',
        sourceHash: 'hash',
        metadata: { workflowId: 'workflow-oversized', status: 'succeeded' },
      }],
      evidenceRefs: ['tool_call:call-oversized'],
    },
    experience: {
      id: 'experience-oversized',
      claims: [{
        id: 'claim-oversized',
        claimType: 'strategy',
        statement: expectedClaimStatement,
        stage: 'workflow',
        scope: expectedClaimScope,
        evidenceRefs: expectedClaimEvidenceRefs,
        internalLargeField: 'must not be forwarded '.repeat(1000),
      }],
    },
  });
  assert.equal(prompts.length, 2);
  assert.equal(result.assessments[0].relation, 'supports');
});

test('compareEpisode preserves first-pass assessments and neutralizes only claims still omitted after retry', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        if (calls === 1) return { text: JSON.stringify({ assessments: [
          { claimId: 'claim-1', relation: 'supports', evidenceRefs: ['tool_call:call-2'] },
        ] }) };
        return { text: '{"assessments":[]}' };
      },
    },
  });
  const result = await adapter.compareEpisode({
    episode: { id: 'episode-2', evidenceRefs: ['tool_call:call-2'] },
    experience: { id: 'experience-1', claims: [
      { id: 'claim-1', claimType: 'strategy', statement: 'method A' },
      { id: 'claim-2', claimType: 'risk', statement: 'risk B' },
    ] },
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.assessments, [
    {
      claimId: 'claim-1',
      relation: 'supports',
      evidenceRefs: ['tool_call:call-2'],
    },
    {
      claimId: 'claim-2',
      relation: 'insufficient_evidence',
      claimType: 'risk',
      statement: '',
      scope: null,
      confidence: null,
      evidenceRefs: [],
      assessmentSource: 'runtime_missing_assessment',
    },
  ]);
});
test('compareEpisode rejects invalid JSON and propagates provider failures', async () => {
  const invalidJson = createExperienceModelAdapter({
    provider: { async generate() { return { text: 'not json' }; } },
  });
  await assert.rejects(
    () => invalidJson.compareEpisode({ episode: {}, experience: {} }),
    (error) => error instanceof ExperienceModelAdapterError
      && error.code === 'EXPERIENCE_MODEL_NO_JSON',
  );

  const providerFailure = new Error('provider timeout');
  const failing = createExperienceModelAdapter({
    provider: { async generate() { throw providerFailure; } },
  });
  await assert.rejects(
    () => failing.compareEpisode({ episode: {}, experience: {} }),
    (error) => error === providerFailure,
  );
});

test('compareEpisode marks oversized context and enforces a bounded prompt payload', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request = input;
        return { text: '{"assessments":[]}' };
      },
    },
    compareMaxChars: 220,
  });
  await adapter.compareEpisode({
    episode: { id: 'episode-large', events: [{ text: 'x'.repeat(2000) }] },
    experience: { id: 'experience-large', claims: [] },
  });
  assert.ok(request.prompt.user.length < 400);
  assert.match(request.prompt.user, /"truncated":true/);
});


test('matchExperiences retries one malformed JSON response and then returns parsed matches', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) return { text: 'temporary non-JSON response' };
        assert.match(prompt.system, /上一次响应不是合法 JSON/);
        return { text: JSON.stringify({ matches: [] }) };
      },
    },
  });
  assert.deepEqual(await adapter.matchExperiences({ task: '修订报表', candidates: [] }), { matches: [] });
  assert.equal(calls, 2);
});

test('matchExperiences stops after one malformed JSON retry', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        return { text: 'still not JSON' };
      },
    },
  });
  await assert.rejects(
    () => adapter.matchExperiences({ task: '修订报表', candidates: [] }),
    (error) => error instanceof ExperienceModelAdapterError
      && error.code === 'EXPERIENCE_MODEL_NO_JSON',
  );
  assert.equal(calls, 2);
});


test('extractCandidate retries one transient empty provider response and records both calls', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) {
          const error = new Error('OpenAI-compatible provider returned empty content');
          error.code = 'PROVIDER_EMPTY';
          throw error;
        }
        assert.match(prompt.system, /上一次响应为空/);
        return {
          text: JSON.stringify({
            title: 'candidate',
            summary: 'summary',
            claims: [],
          }),
          usage: { inputTokens: 11, outputTokens: 7 },
        };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: { id: 'episode-empty-retry', task: 'review the evidence' },
    evidence: [],
  });

  assert.equal(result.title, 'candidate');
  assert.equal(calls, 2);
  assert.deepEqual(result._modelUsage, {
    calls: 2,
    inputTokens: 11,
    outputTokens: 7,
  });
});

test('extractCandidate fails closed after one empty provider retry', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        const error = new Error('empty provider response');
        error.code = 'PROVIDER_EMPTY';
        throw error;
      },
    },
  });

  await assert.rejects(
    () => adapter.extractCandidate({ episode: {}, evidence: [] }),
    (error) => error.code === 'PROVIDER_EMPTY',
  );
  assert.equal(calls, 2);
});

test('extractCandidate exposes finish reason and token diagnostics for truncated JSON', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt, maxTokens }) {
        calls += 1;
        assert.equal(maxTokens, 16000);
        if (calls === 2) {
          assert.match(prompt.system, /采用最小字段集/);
          assert.match(prompt.system, /每个文本字段不超过 60 字/);
        }
        return {
          text: '{"title":"partial',
          usage: { outputTokens: 8000 },
          raw: {
            model: 'deepseek-flash',
            choices: [{ finish_reason: 'length' }],
            usage: { completion_tokens: 8000 },
          },
        };
      },
    },
  });

  await assert.rejects(
    () => adapter.extractCandidate({ episode: { task: 'inspect evidence' }, evidence: [] }),
    (error) => error.code === 'EXPERIENCE_MODEL_NO_JSON'
      && /finish_reason=length/.test(error.message)
      && /completion_tokens=8000/.test(error.message)
      && /首次响应/.test(error.message)
      && /重试响应/.test(error.message),
  );
  assert.equal(calls, 2);
});


test('compareEpisode gives omitted non-strategy Claims bounded current evidence on retry', async () => {
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 1) return { text: JSON.stringify({ assessments: [] }) };
        const payload = JSON.parse(prompt.user);
        assert.deepEqual(payload.existingExperience.claims.map((claim) => claim.id), ['risk-claim']);
        assert.deepEqual(payload.currentEpisode.evidenceRefs, [
          'tool_call:current-read',
          'observation:current-observation',
        ]);
        assert.equal(payload.currentEpisode.toolCalls[0].id, 'current-read');
        assert.ok(payload.currentEpisode.events.some((event) => (
          event.type === 'observation' && event.content === 'schema rollback path is untested'
        )));
        return { text: JSON.stringify({ assessments: [{
          claimId: 'risk-claim',
          relation: 'supports',
          evidenceRefs: ['observation:current-observation'],
        }] }) };
      },
    },
    model: 'test-model',
  });

  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-risk-retest',
      task: 'Assess rollback safety after schema migration',
      outcomeStatus: 'success',
      answer: 'Rollback path is not tested.',
      events: [{
        type: 'observation',
        content: 'schema rollback path is untested',
        observationId: 'current-observation',
      }],
      toolCalls: [{ id: 'current-read', tool: 'file.read', status: 'succeeded' }],
      methodEvidence: [],
      evidenceRefs: ['tool_call:current-read', 'observation:current-observation'],
      evidenceCatalog: [
        { ref: 'tool_call:current-read', sourceType: 'tool_call', sourceHash: 'hash-1', metadata: {} },
        { ref: 'observation:current-observation', sourceType: 'observation', sourceHash: 'hash-2', metadata: {} },
      ],
    },
    experience: {
      id: 'experience-risk',
      claims: [{
        id: 'risk-claim',
        claimType: 'risk',
        statement: 'Do not assume rollback is safe without a tested schema rollback path.',
      }],
    },
  });

  assert.equal(calls, 2);
  assert.equal(result.assessments[0].relation, 'supports');
  assert.deepEqual(result.assessments[0].evidenceRefs, ['observation:current-observation']);
});


test('extractCandidate merges only missing repaired fields and preserves original grounded claims', async () => {
  let calls = 0;
  let repairPrompt = null;
  const initial = {
    title: 'Original title',
    summary: 'Original summary',
    claims: [{
      claimType: 'risk',
      statement: 'Preserve the original risk claim',
      evidenceRefs: ['tool_call:call-1'],
    }],
    strategy: {
      steps: [{
        id: 'step-search',
        objective: 'Original objective',
        action: 'Search the authorized scope',
        evidenceRefs: ['tool_call:call-1'],
      }],
    },
  };
  const repair = {
    title: 'Rewritten title must not replace original',
    summary: 'Rewritten summary must not replace original',
    claims: [{
      claimType: 'strategy',
      statement: 'Search within the authorized scope before reading',
      evidenceRefs: ['tool_call:call-1'],
    }],
    strategy: {
      steps: [{
        id: 'step-search',
        objective: 'Changed objective must not replace original',
        action: 'Changed action must not replace original',
        dependsOn: [],
        verification: ['Search returns scoped evidence'],
        risk: 'Search may return unrelated records',
        failureHandling: 'Stop and preserve the failed search evidence',
        evidenceRefs: ['tool_call:call-1'],
      }],
    },
    applicability: {
      methodMatch: {
        operationClass: 'read_only_evidence_search',
        scope: 'Search only within the current project evidence scope',
        selection: { kind: 'exact_text', value: 'record_type: source' },
      sourceQuotes: { operationClass: 'Review docs/evidence/source', scope: 'docs/evidence/source', selection: 'record_type: source' },
        exclusions: [],
      },
      runtimeMatch: { matchPhrases: ['Review docs/evidence/source and include record_type: source.'], requiredTerms: [], excludedTerms: [] },
    },
    exclusions: { conditions: [] },
    problem: {
      statement: 'A reusable evidence selection problem',
      evidenceRefs: ['agent_run:run-1'],
    },
    problemEvidenceRefs: ['agent_run:run-1'],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 2) repairPrompt = prompt;
        return { text: JSON.stringify(calls === 1 ? initial : repair) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-repair-merge',
      task: 'Review docs/evidence/source and include record_type: source.',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-1', 'tool_call:call-1'],
  });

  assert.equal(calls, 2);
  assert.equal(result.title, 'Original title');
  assert.equal(result.summary, 'Original summary');
  assert.equal(result.strategy.steps[0].objective, 'Original objective');
  assert.equal(result.strategy.steps[0].action, 'Search the authorized scope');
  assert.deepEqual(result.strategy.steps[0].verification, ['Search returns scoped evidence']);
  assert.equal(result.applicability.methodMatch.operationClass, 'read_only_evidence_search');
  assert.equal(result.applicability.methodMatch.selection.value, 'record_type: source');
  assert.match(repairPrompt.system, /必须补齐 methodMatch/);
  assert.match(repairPrompt.system, /sourceQuotes\.operationClass、sourceQuotes\.scope、sourceQuotes\.selection/);
  assert.deepEqual(result.applicability.methodMatch.sourceQuotes, {
    operationClass: 'Review docs/evidence/source', scope: 'docs/evidence/source', selection: 'record_type: source',
  });
  assert.match(repairPrompt.system, /selection.kind 仅可为 frontmatter_field、identifier_prefix 或 exact_text/);
  assert.deepEqual(result.claims.map((claim) => claim.claimType), ['risk', 'strategy']);
  assert.equal(result.claims[0].statement, 'Preserve the original risk claim');
  assert.equal(result._extractionRepair.repaired, true);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
});



test('extractCandidate keeps the complete task and immutable tool evidence within the expanded extraction budget', async () => {
  const toolCalls = Array.from({ length: 12 }, (_, index) => ({
    id: `budget-call-${index + 1}`,
    tool: index % 2 === 0 ? 'file.search' : 'file.read',
    status: 'succeeded',
  }));
  const evidenceRefs = toolCalls.map((call) => `tool_call:${call.id}`);
  const candidate = {
    title: 'Bounded evidence method',
    summary: 'A compact evidence-grounded method.',
    problem: null,
    causal: null,
    strategy: { steps: [] },
    applicability: null,
    exclusions: null,
    claims: [],
  };
  let receivedPayload = null;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        receivedPayload = JSON.parse(prompt.user);
        return { text: JSON.stringify(candidate) };
      },
    },
  });

  const longTask = 'Investigate the authoritative incident evidence and preserve all source references. '.repeat(180);
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-expanded-budget',
      task: longTask,
      outcomeStatus: 'success',
      toolCalls,
      evidenceCatalog: evidenceRefs.map((ref) => ({ ref, sourceType: 'tool_call' })),
      evidenceRefs,
    },
    evidence: evidenceRefs,
  });

  assert.equal(result.title, candidate.title);
  assert.equal(receivedPayload.episode.task, longTask);
  assert.equal(receivedPayload.episode.toolCalls.length, toolCalls.length);
  assert.deepEqual(receivedPayload.episode.toolCalls.map((call) => call.id), toolCalls.map((call) => call.id));
  assert.deepEqual(receivedPayload.evidence, evidenceRefs);
});

test('extractCandidate preserves tool-call evidence when a long answer exceeds the context budget', async () => {
  let calls = 0;
  const toolCalls = Array.from({ length: 12 }, (_, index) => ({
    id: `call-${index + 1}`,
    tool: index % 2 === 0 ? 'file.search' : 'file.read',
    status: 'succeeded',
  }));
  const evidenceRefs = toolCalls.map((call) => `tool_call:${call.id}`);
  const evidenceCatalog = evidenceRefs.map((ref) => ({
    ref,
    sourceType: 'tool_call',
    sourceHash: 'a'.repeat(64),
    metadata: { status: 'succeeded', workflowId: 'workflow-long-answer' },
  }));
  const initial = {
    title: 'Evidence-led investigation',
    summary: 'A bounded investigation method.',
    problem: { statement: 'Select a safe recovery decision from authoritative evidence.' },
    strategy: { steps: [] },
    applicability: { methodMatch: {
      operationClass: 'scoped_incident_investigation',
      scope: 'Current incident evidence',
      selection: { kind: 'exact_text', value: 'record_type: incident' },
      sourceQuotes: { operationClass: 'Investigate record_type: incident', scope: 'incident recovery evidence', selection: 'record_type: incident' },
      exclusions: [],
    } },
    exclusions: { conditions: [] },
    claims: [],
  };
  const repaired = {
    ...initial,
    strategy: { steps: [{
      id: 'search-authoritative-records',
      objective: 'Find authoritative records',
      action: 'Search the task-defined record scope',
      dependsOn: [],
      verification: ['The returned records match the authoritative scope'],
      risk: 'The search may return decoy records',
      failureHandling: 'Stop when authoritative evidence is unavailable',
      evidenceRefs: ['tool_call:call-1'],
    }] },
    applicability: {
      ...initial.applicability,
      runtimeMatch: { matchPhrases: ['Investigate record_type: incident recovery evidence.'], requiredTerms: [], excludedTerms: [] },
    },
    claims: [{
      claimType: 'strategy',
      statement: 'Search the authoritative record scope before drawing a recovery conclusion.',
      stage: 'task',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-1'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        const payload = JSON.parse(prompt.user);
        assert.equal(payload.episode.toolCalls.length, toolCalls.length);
        assert.ok(payload.evidence.includes('tool_call:call-1'));
        assert.ok(payload.episode.evidenceCatalog.some((item) => item.ref === 'tool_call:call-12'));
        assert.ok((payload.episode.answer ?? '').length <= 2400);
        if (calls === 1) return { text: JSON.stringify(initial) };
        assert.match(prompt.system, /经验结构修复器/);
        return { text: JSON.stringify(repaired) };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-long-answer',
      task: 'Investigate record_type: incident recovery evidence.',
      outcomeStatus: 'success',
      answer: 'A'.repeat(12000),
      toolCalls,
      evidenceCatalog,
      evidenceRefs,
    },
    evidence: evidenceRefs,
  });

  assert.equal(calls, 3);
  assert.equal(result.strategy.steps.length, 1);
  assert.deepEqual(result.strategy.steps[0].evidenceRefs, ['tool_call:call-1']);
  assert.equal(result._extractionRepair.attempted, true);
  assert.equal(result._extractionRepair.repaired, true);
});



test('extractCandidate replaces malformed placeholders and merges repaired evidence into duplicate claims', async () => {
  let calls = 0;
  const task = 'Review incident record_type: sealed for incident INC-9001 and verify the recovery decision.';
  const initial = {
    title: 'Incident evidence method',
    summary: 'Use authoritative records to make a recovery decision.',
    problem: { statement: '', evidenceRefs: [] },
    strategy: {
      steps: [
        null,
        {
          id: 'read-records',
          objective: '',
          action: '',
          dependsOn: [],
          verification: [''],
          risk: '',
          failureHandling: '',
          evidenceRefs: ['tool_call:not-owned'],
        },
      ],
    },
    applicability: {
      methodMatch: {
        operationClass: 'incident evidence review',
        scope: 'incident INC-9001',
        selection: { kind: 'frontmatter_field', field: 'record_type', value: 'sealed' },
        sourceQuotes: {
          operationClass: 'Review incident record_type: sealed',
          scope: 'incident INC-9001',
          selection: 'record_type: sealed',
        },
        exclusions: [],
      },
      runtimeMatch: {
        matchPhrases: ['Review incident record_type: sealed'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Read authoritative incident records before deciding recovery.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:not-owned'],
    }],
  };
  const repaired = {
    problem: {
      statement: 'Determine the safe recovery decision from authoritative incident records.',
      evidenceRefs: ['agent_run:run-9001'],
    },
    problemEvidenceRefs: ['agent_run:run-9001'],
    strategy: {
      steps: [
        {
          id: 'locate-records',
          objective: 'Locate authoritative records',
          action: 'Search the task-defined incident record scope',
          dependsOn: [],
          verification: ['At least one authoritative record is found'],
          risk: 'Search may include non-authoritative records',
          failureHandling: 'Stop if no authoritative record is found',
          evidenceRefs: ['tool_call:call-9001'],
        },
        {
          id: 'read-records',
          objective: 'Read the selected records',
          action: 'Read the authoritative records and capture their contents',
          dependsOn: ['locate-records'],
          verification: ['The selected records are read successfully'],
          risk: 'A selected record may be unavailable',
          failureHandling: 'Stop and retain the read failure evidence',
          evidenceRefs: ['tool_call:call-9001'],
        },
      ],
    },
    claims: [{
      claimType: 'strategy',
      statement: 'Read authoritative incident records before deciding recovery.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-9001'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        return { text: JSON.stringify(calls === 1 ? initial : repaired) };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-malformed-placeholders',
      task,
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-9001', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-9001', 'tool_call:call-9001'],
  });

  assert.equal(calls, 2);
  assert.equal(result.problem.statement, repaired.problem.statement);
  assert.equal(result.strategy.steps.length, 2);
  assert.equal(result.strategy.steps[0].id, 'locate-records');
  assert.deepEqual(result.strategy.steps[1].verification, [
    'The selected records are read successfully',
  ]);
  assert.deepEqual(result.strategy.steps[1].evidenceRefs, ['tool_call:call-9001']);
  assert.deepEqual(result.claims[0].evidenceRefs, ['tool_call:call-9001']);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
  assert.equal(result._extractionRepair.repaired, true);
});


test('extractCandidate grounds selector field and value independently in the original task', async () => {
  let calls = 0;
  const candidate = {
    title: 'Scoped selection',
    summary: 'Select the requested record type.',
    problem: {
      statement: 'Select the authoritative record type.',
      evidenceRefs: ['agent_run:run-selector'],
    },
    problemEvidenceRefs: ['agent_run:run-selector'],
    strategy: { steps: [{
      id: 'select-record',
      objective: 'Select the requested record',
      action: 'Search by the task-specified record type',
      dependsOn: [],
      verification: ['The selected record has the requested type'],
      risk: 'Other record types may be returned',
      failureHandling: 'Stop if the requested record type is unavailable',
      evidenceRefs: ['tool_call:call-selector'],
    }] },
    applicability: {
      methodMatch: {
        operationClass: 'incident record review',
        scope: 'incident INC-9002',
        selection: { kind: 'frontmatter_field', field: 'record_type', value: 'sealed' },
        sourceQuotes: {
          operationClass: 'Review incident records',
          scope: 'incident INC-9002',
          selection: 'record_type is sealed',
        },
        exclusions: [],
      },
      runtimeMatch: {
        matchPhrases: ['Review incident records for incident INC-9002'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Select records using the explicit record_type field.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-selector'],
    }],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        return { text: JSON.stringify(candidate) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-selector-fragments',
      task: 'Review incident records for incident INC-9002; select where record_type is sealed.',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-selector', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-selector', 'tool_call:call-selector'],
  });
  assert.equal(calls, 1);
  assert.deepEqual(result._extractionRepair.missingBefore, []);
  assert.equal(result._extractionRepair.attempted, false);
});



test('extractCandidate repairs a problem whose statement exists but has no Episode-owned evidence', async () => {
  let calls = 0;
  const task = 'Investigate the incident records and determine a safe recovery path.';
  const initial = {
    title: 'Recovery decision method',
    summary: 'Inspect evidence before choosing a recovery path.',
    problem: { statement: 'Determine a safe recovery path from the incident evidence.' },
    strategy: { steps: [{
      id: 'inspect',
      objective: 'Inspect authoritative incident records',
      action: 'Search and read the incident evidence',
      dependsOn: [],
      verification: ['The required evidence is collected'],
      risk: 'Incomplete evidence may lead to an unsafe decision',
      failureHandling: 'Stop if authoritative evidence is missing',
      evidenceRefs: ['tool_call:call-problem'],
    }] },
    applicability: {
      methodMatch: {
        operationClass: 'incident recovery analysis',
        scope: 'incident records',
        selection: { kind: 'exact_text', value: 'incident records' },
        sourceQuotes: {
          operationClass: 'Investigate the incident records',
          scope: 'incident records',
          selection: 'incident records',
        },
        exclusions: [],
      },
      runtimeMatch: {
        matchPhrases: ['Investigate the incident records'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Inspect authoritative incident evidence before choosing recovery.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-problem'],
    }],
  };
  const repaired = {
    problemEvidenceRefs: ['agent_run:run-problem'],
    problem: {
      evidenceRefs: ['agent_run:run-problem'],
    },
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        calls += 1;
        if (calls === 2) assert.match(prompt.system, /problem\.evidenceRefs/);
        return { text: JSON.stringify(calls === 1 ? initial : repaired) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-problem-evidence',
      task,
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-problem', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-problem', 'tool_call:call-problem'],
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.problemEvidenceRefs, ['agent_run:run-problem']);
  assert.deepEqual(result.problem.evidenceRefs, ['agent_run:run-problem']);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
});


test('extractCandidate replaces a non-empty but ungrounded selector with a task-grounded repaired methodMatch', async () => {
  let calls = 0;
  const task = 'Read-only incident recovery analysis within the current project. Select the incident using incident_id: INC-2042.';
  const initial = {
    title: 'Conditional incident recovery',
    summary: 'Inspect incident evidence and choose a safe recovery branch.',
    problem: { statement: 'Determine the safe recovery branch.', evidenceRefs: ['agent_run:run-selector'] },
    problemEvidenceRefs: ['agent_run:run-selector'],
    strategy: { steps: [{
      id: 'inspect', objective: 'Inspect evidence', action: 'Read scoped incident evidence',
      dependsOn: [], verification: ['Evidence supports the selected branch'],
      risk: 'A stale selector may target another incident',
      failureHandling: 'Stop when the selector cannot be grounded',
      evidenceRefs: ['tool_call:call-selector'],
    }] },
    applicability: {
      methodMatch: {
        operationClass: 'Read-only incident recovery analysis',
        scope: 'within the current project',
        selection: { kind: 'identifier_prefix', field: 'incident_id', value: 'INC-2041' },
        sourceQuotes: {
          operationClass: 'Read-only incident recovery analysis',
          scope: 'within the current project',
          selection: 'incident_id: INC-2042',
        },
        exclusions: [],
      },
      runtimeMatch: { matchPhrases: ['Read-only incident recovery analysis'], requiredTerms: [], excludedTerms: [] },
    },
    exclusions: { conditions: [] },
    claims: [{
      claimType: 'strategy',
      statement: 'Inspect scoped incident evidence before selecting a recovery branch.',
      stage: 'workflow',
      scope: { durability: 'reusable' },
      evidenceRefs: ['tool_call:call-selector'],
    }],
  };
  const repairedMethodMatch = {
    operationClass: 'Read-only incident recovery analysis',
    scope: 'within the current project',
    selection: { kind: 'identifier_prefix', field: 'incident_id', value: 'INC-2042' },
    sourceQuotes: {
      operationClass: 'Read-only incident recovery analysis',
      scope: 'within the current project',
      selection: 'incident_id: INC-2042',
    },
    exclusions: [],
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        return { text: JSON.stringify(calls === 1
          ? initial
          : { applicability: { methodMatch: repairedMethodMatch } }) };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-selector-repair',
      task,
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-selector', tool: 'file.search', status: 'succeeded' }],
    },
    evidence: ['agent_run:run-selector', 'tool_call:call-selector'],
  });
  assert.equal(calls, 2);
  assert.equal(result.applicability.methodMatch.selection.value, 'INC-2042');
  assert.deepEqual(result._extractionRepair.missingAfter, []);
  assert.equal(result._extractionRepair.repaired, true);
});


test('compareEpisode preserves every Claim-mapped evidence reference beyond the former 12-item retry cap', async () => {
  const count = 15;
  const refs = Array.from({ length: count }, (_, index) => 'tool_call:call-' + (index + 1));
  const calls = refs.map((ref, index) => ({
    id: 'call-' + (index + 1),
    tool: index % 2 ? 'file.read' : 'file.search',
    status: 'succeeded',
  }));
  const observedCurrentCalls = calls.map((call) => ({
    ref: 'tool_call:' + call.id,
    tool: call.tool,
    status: call.status,
  }));
  let requests = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        requests += 1;
        if (requests === 1) {
          assert.match(prompt.user, /"truncated":true/);
          return { text: JSON.stringify({ assessments: [] }) };
        }
        const payload = JSON.parse(prompt.user);
        assert.deepEqual(payload.existingExperience.claims[0].evidenceRefs, refs);
        assert.deepEqual(payload.currentEpisode.evidenceRefs, refs);
        assert.deepEqual(payload.currentEpisode.toolCalls.map((call) => call.id), calls.map((call) => call.id));
        assert.deepEqual(payload.currentEpisode.evidenceCatalog.map((item) => item.ref), refs);
        assert.deepEqual(payload.currentEpisode.methodEvidence[0].observedCurrentCalls.map((call) => call.ref), refs);
        return { text: JSON.stringify({ assessments: [{
          claimId: 'claim-many-evidence',
          relation: 'supports',
          evidenceRefs: refs,
        }] }) };
      },
    },
    compareMaxChars: 16000,
  });

  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-many-evidence',
      task: 'Compare every mapped execution receipt.',
      outcomeStatus: 'success',
      events: [{ summary: 'x'.repeat(20000) }],
      toolCalls: calls,
      evidenceRefs: refs,
      evidenceCatalog: refs.map((ref) => ({
        ref,
        sourceType: 'tool_call',
        sourceHash: 'hash-' + ref,
        metadata: { status: 'succeeded' },
      })),
      methodEvidence: [{
        claimId: 'claim-many-evidence',
        linkedSourceSteps: [{ objective: 'Inspect each receipt', action: 'Read the mapped evidence' }],
        observedCurrentCalls,
      }],
    },
    experience: {
      id: 'experience-many-evidence',
      claims: [{
        id: 'claim-many-evidence',
        claimType: 'strategy',
        statement: 'Use all mapped execution receipts when assessing the method.',
        stage: 'workflow',
        scope: { durability: 'reusable', conditions: ['Evidence mapping is explicit'] },
        evidenceRefs: refs,
      }],
    },
  });

  assert.equal(requests, 2);
  assert.deepEqual(result.assessments[0].evidenceRefs, refs);
});


test('compareEpisode fails closed for an irreducibly oversized Claim and continues retrying later Claims', async () => {
  let requests = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate({ prompt }) {
        requests += 1;
        if (requests === 1) {
          assert.match(prompt.user, /"truncated":true/);
          return { text: JSON.stringify({ assessments: [] }) };
        }
        assert.match(prompt.user, /claim-small/);
        return { text: JSON.stringify({ assessments: [{
          claimId: 'claim-small',
          relation: 'insufficient_evidence',
          evidenceRefs: [],
        }] }) };
      },
    },
    compareMaxChars: 16000,
  });

  const result = await adapter.compareEpisode({
    episode: {
      id: 'episode-oversized-claim',
      task: 'Assess the reusable claims against this workflow.',
      outcomeStatus: 'success',
      events: [],
      evidenceRefs: [],
    },
    experience: {
      id: 'experience-oversized-claim',
      claims: [
        {
          id: 'claim-irreducible',
          claimType: 'strategy',
          statement: 'x'.repeat(17000),
          stage: 'workflow',
          scope: { durability: 'reusable', conditions: ['condition'] },
          evidenceRefs: [],
        },
        {
          id: 'claim-small',
          claimType: 'strategy',
          statement: 'Inspect authoritative records before deciding.',
          stage: 'workflow',
          scope: { durability: 'reusable', conditions: ['condition'] },
          evidenceRefs: [],
        },
      ],
    },
  });

  assert.equal(requests, 2, 'the oversized Claim retry is skipped but the next Claim is still assessed');
  assert.equal(result.assessments.length, 2);
  assert.equal(result.assessments[0].claimId, 'claim-irreducible');
  assert.equal(result.assessments[0].relation, 'insufficient_evidence');
  assert.equal(result.assessments[0].assessmentSource, 'runtime_retry_context_too_large');
  assert.ok(result.assessments[0].contextChars > 16000);
  assert.equal(result.assessments[0].contextBudgetChars, 16000);
  assert.equal(result.assessments[1].claimId, 'claim-small');
  assert.equal(result.assessments[1].relation, 'insufficient_evidence');
});

test('extractCandidate completes a partially repaired strategy in one bounded follow-up pass', async () => {
  let calls = 0;
  const task = 'Investigate the report discrepancy and verify the source records.';
  const initial = {
    title: 'Report discrepancy method',
    summary: 'Inspect source records before concluding.',
    problem: {
      statement: 'Determine why the report values differ from source records.',
      evidenceRefs: ['agent_run:run-progress'],
    },
    problemEvidenceRefs: ['agent_run:run-progress'],
    strategy: { steps: [] },
    applicability: {},
    exclusions: { conditions: [] },
    claims: [],
  };
  const partial = {
    strategy: { steps: [
      {
        id: 'inspect-report', objective: 'Inspect the report values',
        action: 'Read the report and identify the differing values',
        dependsOn: [], verification: [], risk: 'The report may omit source context',
        failureHandling: 'Stop if the report cannot be read',
        evidenceRefs: ['tool_call:call-progress-1'],
      },
      {
        id: 'inspect-source', objective: 'Inspect the source records',
        action: 'Read the authoritative source records and compare their values',
        dependsOn: ['inspect-report'], verification: [], risk: 'The source records may be incomplete',
        failureHandling: 'Preserve the discrepancy and report missing evidence',
        evidenceRefs: ['tool_call:call-progress-2'],
      },
    ] },
    applicability: {
      methodMatch: {
        operationClass: 'report discrepancy investigation',
        scope: 'Current report and its source records',
        selection: { kind: 'exact_text', value: 'report discrepancy' },
        sourceQuotes: {
          operationClass: 'Investigate the report discrepancy',
          scope: 'report discrepancy and verify the source records',
          selection: 'report discrepancy',
        },
      },
    },
    claims: [{
      claimType: 'strategy',
      statement: 'Compare report values against authoritative source records before concluding.',
      stage: 'workflow',
      scope: { durability: 'reusable', conditions: ['A report and its source records are available'] },
      evidenceRefs: ['tool_call:call-progress-1', 'tool_call:call-progress-2'],
    }],
  };
  const completion = {
    strategy: { steps: [
      { id: 'inspect-report', verification: ['The differing report values are identified'] },
      { id: 'inspect-source', verification: ['The source values are compared with the report'] },
    ] },
    applicability: {
      methodMatch: { exclusions: [] },
      runtimeMatch: {
        matchPhrases: ['Investigate the report discrepancy'],
        requiredTerms: [],
        excludedTerms: [],
      },
    },
  };
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        calls += 1;
        return { text: JSON.stringify(calls === 1 ? initial : calls === 2 ? partial : completion) };
      },
    },
  });

  const result = await adapter.extractCandidate({
    episode: {
      id: 'episode-repair-progress',
      task,
      outcomeStatus: 'success',
      toolCalls: [
        { id: 'call-progress-1', tool: 'file.read', status: 'succeeded' },
        { id: 'call-progress-2', tool: 'file.read', status: 'succeeded' },
      ],
    },
    evidence: [
      'agent_run:run-progress',
      'tool_call:call-progress-1',
      'tool_call:call-progress-2',
    ],
  });

  assert.equal(calls, 3);
  assert.equal(result.strategy.steps.length, 2);
  assert.ok(result.strategy.steps.every((step) => step.verification.length > 0));
  assert.deepEqual(result.applicability.methodMatch.exclusions, []);
  assert.deepEqual(result.applicability.runtimeMatch.matchPhrases, [
    'Investigate the report discrepancy',
  ]);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
  assert.equal(result._extractionRepair.repaired, true);
  assert.equal(result._extractionRepair.repairAttempts, 2);
  assert.equal(result._modelUsage.calls, 3);
});

test('all model adapter prompt paths redact structured and inline secrets before provider calls', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request = input;
        return { text: JSON.stringify({ matches: [{
          experienceId: 'experience-secret-test',
          decision: 'reference',
          relevance: 0.5,
          applicability: 0.5,
          risk: 0,
          reason: 'limited match',
          differences: [],
          requiredChecks: [],
        }] }) };
      },
    },
  });

  await adapter.matchExperiences({
    task: 'Review this task; api_key=inline-task-secret-123',
    candidates: [{
      id: 'experience-secret-test',
      title: 'Example',
      summary: 'Authorization: Bearer inline-auth-secret-456',
      status: 'verified',
      strategy: {
        steps: [{
          id: 'step-1',
          objective: 'Inspect',
          action: 'Read the source',
          credential: 'nested-credential-secret-789',
          api_key: 'nested-api-secret-012',
        }],
      },
    }],
  });

  const serialized = request.prompt.user;
  for (const secret of [
    'inline-task-secret-123',
    'inline-auth-secret-456',
    'nested-credential-secret-789',
    'nested-api-secret-012',
  ]) {
    assert.equal(serialized.includes(secret), false, `prompt leaked ${secret}`);
  }
  const payload = JSON.parse(serialized);
  assert.equal(payload.task.includes('[REDACTED]'), true);
  assert.equal(payload.candidates[0].summary.includes('[REDACTED]'), true);
  assert.equal(payload.candidates[0].strategy.steps[0].credential, '[REDACTED]');
  assert.equal(payload.candidates[0].strategy.steps[0].api_key, '[REDACTED]');
});

test('adaptWorkPlan prompt binds executable checks to the mapped source Capability', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request = input;
        return { text: JSON.stringify({
          decision: 'reject',
          experienceId: 'experience-check-binding',
          reason: 'The available source method cannot safely satisfy the task-specific check.',
          differences: ['The required read operation is not grounded by a source read step.'],
          requiredChecks: [],
          steps: [],
        }) };
      },
    },
  });

  const result = await adapter.adaptWorkPlan({
    task: 'Read the current report and verify its contents.',
    experience: {
      id: 'experience-check-binding',
      status: 'verified',
      strategy: {
        steps: [{
          id: 'search-source',
          objective: 'Locate the report',
          action: 'Search the project for the report',
          tool: 'file.search',
          capability: 'repository.search',
          evidenceRefs: ['tool_call:search-source'],
        }],
      },
    },
    sourceCapabilityBindings: [{
      stepId: 'search-source',
      abstractCapabilityId: 'repository.search',
      toolName: 'file.search',
    }],
  });

  assert.equal(result.decision, 'reject');
  assert.match(request.prompt.system, /file_read_current_task_input 只能绑定源工具 file\.read/);
  assert.match(request.prompt.system, /file_search_nonempty 只能绑定源工具 file\.search/);
  assert.match(request.prompt.system, /不得仅因任务需要读取文件就把 file\.read 检查绑定到 file\.search 步骤/);
  assert.match(request.prompt.system, /生产模式（Capability-backed Runtime）要求 requiredChecks 至少包含一项 step_verified_with_evidence 以外的任务专属可执行检查/);
  assert.match(request.prompt.system, /sourceCapabilityBindings 是 Runtime 从当前授权 CapabilityRuntime 解析出的可信映射/);
  assert.match(request.prompt.system, /仅有通用步骤完成检查永远不够/);
  assert.match(request.prompt.system, /必须 decision=reject/);
  const payload = JSON.parse(request.prompt.user);
  assert.equal(payload.experience.strategy.steps[0].tool, 'file.search');
  assert.deepEqual(payload.sourceCapabilityBindings, [{
    stepId: 'search-source',
    abstractCapabilityId: 'repository.search',
    toolName: 'file.search',
  }]);
});

test('compareEpisode requires every risk Claim applicability condition before support', async () => {
  let request;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate(input) {
        request = input;
        return { text: JSON.stringify({ assessments: [{
          claimId: 'risk-condition-claim',
          relation: 'not_applicable',
          evidenceRefs: ['observation:compatible-down-migration'],
        }] }) };
      },
    },
  });

  await adapter.compareEpisode({
    episode: {
      id: 'episode-compatible-schema',
      task: 'Assess rollback safety for a backward-compatible schema migration.',
      outcomeStatus: 'success',
      events: [{
        type: 'observation',
        content: 'The previous writer remains compatible and the down migration is tested.',
        observationId: 'compatible-down-migration',
      }],
      evidenceRefs: ['observation:compatible-down-migration'],
      evidenceCatalog: [{
        ref: 'observation:compatible-down-migration',
        sourceType: 'observation',
        sourceHash: 'hash-compatible-down-migration',
        metadata: {},
      }],
    },
    experience: {
      id: 'experience-risk-conditions',
      claims: [{
        id: 'risk-condition-claim',
        claimType: 'risk',
        statement: 'Rollback may be rejected when the schema is incompatible and no tested down migration exists.',
        scope: {
          durability: 'reusable',
          conditions: [
            'The current schema is incompatible with the previous application or writer.',
            'No tested down migration exists.',
          ],
        },
        evidenceRefs: [],
      }],
    },
  });

  assert.match(request.prompt.system, /risk Claim 必须逐项核对 existing Claim 的 scope\.conditions/);
  assert.match(request.prompt.system, /向后兼容且已有 tested down migration 的当前条件不能支持该 Claim/);
  const payload = JSON.parse(request.prompt.user);
  assert.deepEqual(payload.existingExperience.claims[0].scope.conditions, [
    'The current schema is incompatible with the previous application or writer.',
    'No tested down migration exists.',
  ]);
});
