import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import {
  analyzeImpact,
  formatImpactForPrompt,
  isImpactQuestion,
  mergeImpactEvidence,
} from '../src/core/impact-analysis.js';
import { indexProject } from '../src/core/indexer.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { getTrace } from '../src/core/trace.js';
import { assessAnswerSupport } from '../src/core/verifier.js';

const QUESTION = '如果修改 src/core/provider.js 中的 Provider 创建和调用逻辑，会影响哪些模块、函数和用户功能？';

const PROVIDER = `export class ProviderOne {
  constructor(options) { this.options = options; }
  async generate({ prompt }) {
    if (!prompt) throw new Error('prompt required');
    return { text: 'ok', usage: {} };
  }
  async generateStream() { return this.generate({ prompt: 'x' }); }
}
export function createProvider(options = {}) { return new ProviderOne(options); }
export function listProviders() { return ['one']; }
`;

const ROUTER = `import { createProvider } from './provider.js';
export class ModelRouter {
  create(route) {
    const provider = createProvider({ provider: route.provider });
    return { client: provider };
  }
}
export function createDefaultRouter(options = {}) { return new ModelRouter(options); }
`;

const SERVER = `import {
  createDefaultRouter,
} from './core/model-router.js';
import {
  listProviders,
} from './core/provider.js';
const modelRouter = createDefaultRouter({});
const ANALYSIS_QUESTION = /'[^']+'/;
function handleAsk(req) {
  const { client } = modelRouter.create({ provider: 'one' });
  return client.generate({ prompt: req.question });
}
function handleProviders() { return listProviders(); }
if (url.pathname === '/api/ask') return handleAsk(req);
if (url.pathname === '/api/providers') return handleProviders();
`;

const TEST_FILE = `import { createProvider } from '../src/core/provider.js';
test('provider', () => { createProvider({}); });
`;

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-impact-'));
  mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'core', 'provider.js'), PROVIDER);
  writeFileSync(path.join(root, 'src', 'core', 'model-router.js'), ROUTER);
  writeFileSync(path.join(root, 'src', 'server.js'), SERVER);
  writeFileSync(path.join(root, 'tests', 'provider.test.js'), TEST_FILE);
  writeFileSync(path.join(root, 'docs', 'provider.md'), '# Provider\n修改 provider.js 会影响模型生成。\n');
  return { root, project: openProject(root) };
}

test('影响分析：识别“修改 X 会影响什么”的问题', () => {
  assert.equal(isImpactQuestion(QUESTION), true);
  assert.equal(isImpactQuestion('支付回调怎么验签？'), false);

  // A path-qualified file in the question must match the same indexed path,
  // not only a bare basename.
  const support = assessAnswerSupport({
    question: QUESTION,
    evidence: [{
      evidenceId: 'E1',
      file: 'src/core/provider.js',
      content: 'export function createProvider(options) {}',
    }],
    citations: [{ evidenceId: 'E1' }],
  });
  assert.equal(support.status, 'supported');
});

test('影响分析：直接、间接、测试分离、用户入口与风险分级', () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const impact = analyzeImpact(project.db, {
      projectId: project.projectId,
      question: QUESTION,
    });
    assert.ok(impact);
    assert.equal(impact.target.file, 'src/core/provider.js');
    assert.equal(impact.target.sourceKind, 'production');

    const productionDirect = impact.direct.filter((item) => item.sourceKind === 'production');
    assert.ok(productionDirect.some((item) => (
      item.file === 'src/core/model-router.js'
      && item.caller === 'create'
      && item.callerOwner === 'ModelRouter'
      && item.callee === 'createProvider'
      && item.certainty === 'confirmed'
    )));
    assert.ok(productionDirect.some((item) => (
      item.file === 'src/server.js'
      && item.caller === 'handleProviders'
      && item.callee === 'listProviders'
      && item.certainty === 'confirmed'
    )));
    assert.ok(productionDirect.every((item) => item.sourceKind === 'production'));

    const testDirect = impact.direct.filter((item) => item.sourceKind === 'test');
    assert.ok(testDirect.length >= 1);
    assert.ok(productionDirect.every((item) => item.file !== 'tests/provider.test.js'));

    assert.ok(impact.indirect.some((item) => (
      item.file === 'src/server.js'
      && item.caller === 'handleAsk'
      && item.depth >= 2
      && item.sourceKind === 'production'
    )));

    const askFeature = impact.features.find((feature) => feature.name === 'handleAsk');
    assert.ok(askFeature);
    assert.ok(askFeature.routes.some((route) => route.path === '/api/ask'));
    assert.ok(!askFeature.routes.some((route) => route.path === '/api/providers'));

    assert.ok(impact.risks.some((risk) => risk.kind === 'signature'));
    assert.ok(impact.risks.some((risk) => risk.kind === 'exception'));
    assert.ok(impact.risks.some((risk) => risk.kind === 'stream'));
    assert.ok(impact.risks.some((risk) => risk.kind === 'reachability'));

    const prompt = formatImpactForPrompt(impact, mergeImpactEvidence(impact.evidence, []));
    assert.match(prompt, /直接影响（生产代码）/);
    assert.match(prompt, /间接受影响/);
    assert.match(prompt, /用户入口/);
    assert.match(prompt, /盲区/);
    assert.match(prompt, /ModelRouter\.create/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('影响分析：进入 Agent 链路，证据保留 impact 字段并写入提示词', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: QUESTION,
      provider: new MockProvider(),
      model: 'mock',
      limit: 20,
    });
    assert.ok(result.impact);
    assert.equal(result.impact.target.file, 'src/core/provider.js');
    assert.ok(result.impact.counts.directProduction >= 2);
    assert.ok(result.evidence.some((item) => item.impact?.role === 'target'));
    assert.ok(result.evidence.some((item) => item.impact?.role === 'direct'));
    assert.ok(result.evidence.filter((item) => item.impact).every((item) => item.file && item.locator));
    assert.notEqual(result.verification.status, 'not_found');

    const trace = getTrace(project.db, result.runId);
    const promptStep = trace.steps.find((step) => step.kind === 'prompt');
    assert.ok(promptStep?.output?.user.includes('影响分析'));
    assert.ok(promptStep.output.user.includes('直接影响（生产代码）'));

    const unrelated = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.ok(unrelated.impact == null);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
