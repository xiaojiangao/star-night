import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CandidateDiffError,
  createCandidateDiffService,
  parseUnifiedDiff,
  runBaselineTests,
  validateCandidatePath,
} from '../src/core/candidate-diff-service.js';
import { createChangeProposalService } from '../src/core/change-proposal-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { textHash } from '../src/core/search-replace-diff.js';

const TOOL_GATEWAY = `export class ToolGateway {
  constructor({ policyEngine }) { this.policyEngine = policyEngine; }
  _decision(tool) { return this.policyEngine.evaluate({ tool }); }
  async execute(tool, args = {}, { approvalId = null } = {}) {
    const decision = this._decision(tool);
    if (decision.policy === 'deny') throw new Error('denied');
    if (decision.policy === 'ask' && !approvalId) throw new Error('approval required');
    return { tool, args };
  }
  approve(id, token) { return { id, token }; }
  deny(id) { return { id, status: 'denied' }; }
  listTools() { return ['file.read', 'file.write']; }
}
export function createToolGateway(options) { return new ToolGateway(options); }
`;

const AGENT_RUNTIME = `import { createToolGateway } from './tool-gateway.js';
export function createAgentRuntime() {
  const gateway = createToolGateway({});
  return { gateway };
}
`;

const SERVER = `import {
  createToolGateway,
} from './core/tool-gateway.js';
import { createAgentRuntime } from './core/agent-runtime.js';
function handleAsk() {
  const agent = createAgentRuntime();
  return agent.gateway.listTools();
}
function handleTools() {
  return createToolGateway({}).listTools();
}
if (url.pathname === '/api/ask') return handleAsk();
if (url.pathname === '/api/tools') return handleTools();
`;

const TEST_FILE = `import { createToolGateway } from '../src/core/tool-gateway.js';
test('gateway', () => { createToolGateway({}); });
`;

function writePackage(root, testScript = 'node -e "process.exit(0)"') {
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'candidate-fixture',
    private: true,
    type: 'module',
    scripts: { test: testScript },
  }, null, 2));
}

function makeProject({ testScript } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-candidate-'));
  mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), TOOL_GATEWAY);
  writeFileSync(path.join(root, 'src', 'core', 'agent-runtime.js'), AGENT_RUNTIME);
  writeFileSync(path.join(root, 'src', 'server.js'), SERVER);
  writeFileSync(path.join(root, 'tests', 'tool-gateway.test.js'), TEST_FILE);
  writePackage(root, testScript);
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  return { root, project };
}

async function reviewedProposal(project, root) {
  const proposals = createChangeProposalService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const proposal = proposals.create({ goal: '调整 ToolGateway 的审批行为' });
  return proposals.review(proposal.id);
}

test('候选 Diff：fixture normal 生成、验证、基线测试且不写项目文件', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const targetBefore = readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8');
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const candidate = await service.generate(proposal.id, { fixture: 'normal' });

    assert.equal(candidate.status, 'validated');
    assert.equal(candidate.version, 1);
    assert.equal(candidate.checks.candidateDiff.status, 'pass');
    assert.equal(candidate.checks.static.status, 'pass');
    assert.equal(candidate.checks.baselineTest.status, 'pass');
    assert.equal(candidate.checks.behavior.status, 'not_run');
    assert.equal(candidate.checks.projectWrite.status, 'none');
    assert.equal(candidate.files.length, 1);
    assert.match(candidate.files[0].after, /candidate fixture \(normal\)/);
    assert.match(candidate.files[0].diff, /^--- a\/src\/core\/tool-gateway\.js/m);
    assert.equal(candidate.files[0].stats.added, 1);
    assert.equal(candidate.impact.basis, 'current_code');
    assert.equal(readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8'), targetBefore);
    assert.equal(service.list(proposal.id).length, 1);

    const second = await service.generate(proposal.id, { fixture: 'normal' });
    assert.equal(second.version, 2);
    assert.equal(service.list(proposal.id).length, 2);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：多文件 fixture 覆盖多个提案内文件', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const candidate = await service.generate(proposal.id, { fixture: 'multi' });
    assert.equal(candidate.status, 'validated');
    assert.equal(candidate.files.length, 2);
    assert.ok(candidate.files.some((file) => file.path === 'src/core/tool-gateway.js'));
    assert.ok(candidate.files.some((file) => file.path === 'src/core/agent-runtime.js'));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：Search/Replace provider 由系统生成 unified diff', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const targetPath = path.join(root, 'src', 'core', 'tool-gateway.js');
    const before = readFileSync(targetPath, 'utf8');
    const provider = {
      id: 'structured-test',
      async generate() {
        return {
          files: [{
            path: 'src/core/tool-gateway.js',
            fileHash: textHash(before),
            edits: [{
              search: "listTools() { return ['file.read', 'file.write']; }",
              replace: "listTools() { return ['file.read']; }",
              reason: '测试结构化操作',
            }],
          }],
        };
      },
    };
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const candidate = await service.generate(proposal.id, {
      provider,
      runBaseline: false,
    });
    assert.equal(candidate.status, 'validated');
    assert.equal(candidate.generationProtocol, 'search-replace');
    assert.equal(candidate.files.length, 1);
    assert.match(candidate.files[0].after, /return \['file.read'\]/);
    assert.equal(readFileSync(targetPath, 'utf8'), before);
    assert.equal(candidate.checks.baselineTest.status, 'not_run');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：Search/Replace 文件哈希不匹配进入 failed', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const candidate = await service.generate(proposal.id, {
      provider: {
        id: 'structured-test',
        async generate() {
          return {
            files: [{
              path: 'src/core/tool-gateway.js',
              fileHash: 'not-the-current-hash',
              edits: [{ search: 'class ToolGateway', replace: 'class ToolGateway' }],
            }],
          };
        },
      },
      runBaseline: false,
    });
    assert.equal(candidate.status, 'failed');
    assert.equal(candidate.error.code, 'FILE_HASH_MISMATCH');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：越界、绝对路径、路径穿越进入 out_of_scope', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    for (const fixture of ['out_of_scope', 'absolute_path', 'traversal']) {
      const candidate = await service.generate(proposal.id, { fixture });
      assert.equal(candidate.status, 'out_of_scope', fixture);
      assert.equal(candidate.files.length, 0, fixture);
      assert.ok(candidate.scope.violations.length >= 1, fixture);
      assert.equal(candidate.checks.candidateDiff.status, 'out_of_scope', fixture);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：格式错误和空 Diff 进入 failed', async () => {
  const { root, project } = makeProject();
  try {
    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const malformed = await service.generate(proposal.id, { fixture: 'malformed' });
    assert.equal(malformed.status, 'failed');
    assert.equal(malformed.checks.candidateDiff.status, 'fail');
    assert.ok(malformed.error.code);

    const empty = await service.generate(proposal.id, { fixture: 'empty' });
    assert.equal(empty.status, 'failed');
    assert.equal(empty.error.code, 'DIFF_EMPTY');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：只有 reviewed 提案可以生成', async () => {
  const { root, project } = makeProject();
  try {
    const proposals = createChangeProposalService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const draft = proposals.create({ goal: '调整 ToolGateway 的审批行为' });
    await assert.rejects(
      service.generate(draft.id),
      (err) => err instanceof CandidateDiffError && err.code === 'PROPOSAL_NOT_REVIEWED',
    );
    const reviewed = proposals.review(draft.id);
    const approved = proposals.approve(reviewed.id);
    await assert.rejects(
      service.generate(approved.id),
      (err) => err instanceof CandidateDiffError && err.code === 'PROPOSAL_NOT_REVIEWED',
    );
    const rejectedProposal = proposals.create({ goal: '调整 ToolGateway 的审批行为' });
    proposals.reject(rejectedProposal.id);
    await assert.rejects(
      service.generate(rejectedProposal.id),
      (err) => err instanceof CandidateDiffError && err.code === 'PROPOSAL_NOT_REVIEWED',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：基线测试失败与候选 Diff 检查分开报告', async () => {
  const { root, project } = makeProject({ testScript: 'node -e "process.exit(1)"' });
  try {
    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const candidate = await service.generate(proposal.id, { fixture: 'normal' });
    assert.equal(candidate.status, 'validated');
    assert.equal(candidate.checks.candidateDiff.status, 'pass');
    assert.equal(candidate.checks.baselineTest.status, 'fail');
    assert.equal(candidate.checks.baselineTest.execution, 'temp_copy');
    assert.equal(candidate.checks.baselineTest.projectUnchanged, true);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：基线测试在临时副本中执行，副本写入不影响原项目', async () => {
  const { root, project } = makeProject();
  const marker = path.join(os.tmpdir(), `startnight-baseline-cwd-${process.pid}-${Date.now()}.txt`);
  try {
    const configPath = path.join(root, 'config.json');
    const configBefore = '{"enabled":true}\n';
    writeFileSync(configPath, configBefore);
    writeFileSync(
      path.join(root, 'tests', 'mutate-test.js'),
      [
        "import { appendFileSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        `writeFileSync(${JSON.stringify(marker)}, process.cwd());`,
        "appendFileSync(path.join(process.cwd(), 'config.json'), '// mutated by baseline test');",
        "writeFileSync(path.join(process.cwd(), 'generated.txt'), 'generated by baseline test');",
      ].join('\n'),
    );
    writePackage(root, 'node tests/mutate-test.js');

    const proposal = await reviewedProposal(project, root);
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const entriesBefore = readdirSync(root).sort();
    const candidate = await service.generate(proposal.id, { fixture: 'normal' });

    assert.equal(candidate.status, 'validated');
    assert.equal(candidate.checks.baselineTest.status, 'pass');
    assert.equal(candidate.checks.baselineTest.execution, 'temp_copy');
    assert.equal(candidate.checks.baselineTest.copy.status, 'pass');
    assert.equal(candidate.checks.baselineTest.cleanup.status, 'pass');
    assert.equal(candidate.checks.baselineTest.projectUnchanged, true);
    assert.deepEqual(candidate.checks.baselineTest.changedFiles, []);

    const executedCwd = path.resolve(readFileSync(marker, 'utf8').trim());
    assert.notEqual(executedCwd, path.resolve(root));
    assert.equal(existsSync(executedCwd), false, '临时副本应在测试结束后清理');
    assert.equal(readFileSync(configPath, 'utf8'), configBefore);
    assert.equal(existsSync(path.join(root, 'generated.txt')), false);
    assert.deepEqual(readdirSync(root).sort(), entriesBefore);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(marker, { force: true });
  }
});

test('候选 Diff：基线副本创建失败时明确报告原因', async () => {
  const { root, project } = makeProject();
  try {
    const missingParent = path.join(os.tmpdir(), `startnight-no-such-${process.pid}-${Date.now()}`, 'nested');
    const result = await runBaselineTests(root, { tempRoot: missingParent });
    assert.equal(result.status, 'error');
    assert.equal(result.testStatus, 'not_run');
    assert.equal(result.execution, 'temp_copy');
    assert.equal(result.copy.status, 'fail');
    assert.match(result.detail, /临时项目副本创建失败/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：临时副本清理失败时准确报告', async () => {
  const { root, project } = makeProject();
  const tempParent = mkdtempSync(path.join(os.tmpdir(), 'startnight-baseline-cleanup-'));
  try {
    const result = await runBaselineTests(root, {
      tempRoot: tempParent,
      removeCopy: () => {
        throw new Error('模拟清理失败');
      },
    });
    assert.equal(result.status, 'error');
    assert.equal(result.testStatus, 'pass');
    assert.equal(result.cleanup.status, 'fail');
    assert.match(result.detail, /临时副本清理失败：模拟清理失败/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(tempParent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('候选 Diff：符号链接逃逸被拒绝', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-candidate-link-'));
  const outside = path.join(os.tmpdir(), `startnight-outside-${Date.now()}.js`);
  try {
    mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
    writeFileSync(outside, 'export const outside = true;\n');
    const link = path.join(root, 'src', 'core', 'link.js');
    try {
      symlinkSync(outside, link, 'file');
    } catch (error) {
      t.skip(`当前环境无法创建符号链接：${error.code || error.message}`);
      return;
    }
    assert.throws(
      () => validateCandidatePath(root, 'src/core/link.js', ['src/core/link.js']),
      (err) => err instanceof CandidateDiffError && err.code === 'OUT_OF_SCOPE',
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outside, { force: true });
  }
});

test('候选 Diff：解析 unified diff 并还原 before/after', () => {
  const before = 'alpha\nbeta\n';
  const diff = [
    '--- a/src/example.js',
    '+++ b/src/example.js',
    '@@ -1,2 +1,3 @@',
    ' alpha',
    ' beta',
    '+gamma',
    '',
  ].join('\n');
  const parsed = parseUnifiedDiff('src/example.js', diff, before);
  assert.equal(parsed.before, before);
  assert.equal(parsed.after, 'alpha\nbeta\ngamma\n');
  assert.equal(parsed.stats.added, 1);
  assert.equal(parsed.stats.removed, 0);
});
