import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

let server = null;
let browser = null;
let root = '';
let skipReason = '';

function listen(httpServer) {
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => resolve(httpServer.address().port));
  });
}

function closeServer(httpServer) {
  return new Promise((resolve) => httpServer.close(resolve));
}

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }

  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-change-ui-'));
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  cpSync(path.resolve('src', 'core'), path.join(root, 'src', 'core'), { recursive: true });
  cpSync(path.resolve('src', 'server.js'), path.join(root, 'src', 'server.js'));
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
  } finally {
    closeProject(project);
  }

  const fakeClient = {
    async generate({ prompt }) {
      const user = JSON.parse(prompt.user);
      const file = user.files.find((item) => item.path === 'src/core/tool-gateway.js')
        || user.files[0];
      return {
        text: JSON.stringify({
          files: [{
            path: file.path,
            fileHash: file.fileHash,
            edits: [{
              search: 'export function createToolGateway(options) {',
              replace: '// candidate ui test marker\nexport function createToolGateway(options) {',
              reason: 'ui test',
            }],
          }],
        }),
        usage: { provider: 'fake', model: 'fake-model' },
      };
    },
  };
  const fakeRouter = {
    fetchImpl: null,
    listProfiles: () => ({
      initialized: true,
      defaultProfileId: 'fake-profile',
      profiles: [{ id: 'fake-profile', name: 'Fake', provider: 'openai', model: 'fake-model' }],
    }),
    listProviders: () => [{
      name: 'openai',
      locality: 'cloud',
      label: 'Fake OpenAI',
      defaultModel: 'fake-model',
      configured: true,
      available: true,
    }],
    route: () => ({
      task: 'chat',
      profileId: null,
      provider: 'openai',
      model: 'fake-model',
      locality: 'cloud',
      sensitivity: 'L1',
      reason: 'test',
    }),
    create: () => ({ client: fakeClient }),
  };
  const fakeSandbox = () => ({
    async validate(candidateId) {
      return {
        status: 'PASS',
        candidateId,
        staticChecks: {
          status: 'pass',
          detail: '所有修改文件通过本次静态检查',
          source: 'sandbox_applied_copy',
          historical: 'pass',
          files: [],
        },
        apply: { status: 'pass', files: [], error: null },
        targetedTests: {
          status: 'pass',
          cases: [{ name: 'SBOX-TOOL-01', status: 'pass' }],
          detail: '1/1 通过',
          timedOut: false,
        },
        regressionTests: {
          status: 'pass',
          suites: [{
            file: 'tests/fake.test.mjs',
            status: 'pass',
            testCount: 1,
            failedCount: 0,
            detail: '1/1 通过',
          }],
          detail: '1/1 套件通过',
        },
        originalIntegrity: { unchanged: true, changedFiles: [], snapshotComplete: true },
        sandbox: {
          isolationLevel: 'L0',
          copyCleanup: { status: 'pass', detail: '临时项目副本已清理' },
          processTreeCleanup: { status: 'not_needed', detail: '测试进程均正常结束' },
        },
        limitations: ['L0 不是安全沙箱'],
        logs: [],
        reportMarkdown: '# fake sandbox report',
        error: null,
      };
    },
  });
  server = createServer({
    providerServices: { providerConfig: {}, modelRouter: fakeRouter },
    sandboxValidationFactory: fakeSandbox,
  });
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('变更提案 UI：生成、审阅、批准，且不写项目文件', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate } = browser;
  const setTextValue = async (selector, value, textarea = false) => {
    await evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      if (!field) throw new Error('missing ${selector}');
      const proto = ${textarea ? 'window.HTMLTextAreaElement' : 'window.HTMLInputElement'}.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 80));
  };

  await waitFor(() => evaluate('!!document.querySelector("#projectSwitchBtn")'), 15000);
  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    input.value = ${JSON.stringify(root)};
    document.querySelector('#rootOpenBtn').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('(document.querySelector("#statusIndex")?.textContent || "").includes("索引就绪")'),
    30000,
    120,
  );

  await waitFor(() => evaluate('!!document.querySelector("#changeProposalBtn")'), 15000);
  await evaluate('document.querySelector("#changeProposalBtn").click()');
  await waitFor(
    () => evaluate('document.querySelector("#changeProposalDialog")?.open === true'),
    10000,
  );
  await setTextValue(
    '#changeProposalDialog textarea',
    '调整 ToolGateway 的审批行为',
    true,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('#changeProposalDialog button')]
      .find((item) => item.textContent.includes('生成文件级变更提案'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalDialog .sn-dock-detail .sn-change-section")'),
    20000,
  );

  const detail = await evaluate('document.querySelector("#changeProposalDialog .sn-dock-detail").textContent');
  assert.match(detail, /文件级变更计划/);
  assert.match(detail, /验证方案/);
  assert.match(detail, /批准只表示计划通过/);

  const targetBefore = readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('#changeProposalDialog .sn-dock-actions button')]
      .find((item) => item.textContent.includes('标记已审阅'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector("#changeProposalDialog .sn-dock-actions")?.textContent.includes("已审阅")'),
    10000,
  );

  await waitFor(
    () => evaluate(`[...document.querySelectorAll('#changeProposalDialog button')]
      .some((item) => item.textContent.includes('生成候选 Diff'))`),
    10000,
  );
  await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('#changeProposalDialog button')];
    const button = buttons.find((item) => item.textContent.includes('生成候选 Diff'));
    if (!button) {
      throw new Error('missing generate button: ' + buttons.map((item) => item.textContent).join(' | '))
    }
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalDialog .sn-candidate-checks")'),
    20000,
  );
  const candidateText = await evaluate(
    'document.querySelector("#changeProposalDialog .sn-candidate-detail").textContent',
  );
  assert.match(candidateText, /候选代码行为测试：未执行/);
  assert.match(candidateText, /候选代码实际影响：尚未验证/);
  assert.match(candidateText, /项目文件写入：否/);
  assert.match(candidateText, /候选 Diff 检查：PASS/);

  await evaluate(`(() => {
    const button = document.querySelector('#changeProposalSandboxBtn');
    if (!button) throw new Error('missing sandbox button');
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalDialog .sn-sandbox-result")'),
    20000,
  );
  const sandboxText = await evaluate(
    'document.querySelector("#changeProposalDialog .sn-sandbox-result").textContent',
  );
  assert.match(sandboxText, /沙箱验证：PASS/);
  assert.match(sandboxText, /静态检查：pass/);
  assert.match(sandboxText, /原项目完整性：未变化/);
  assert.match(sandboxText, /Save 才会写项目文件/);
  assert.match(sandboxText, /INCOMPLETE \/ BLOCKED 不是成功/);

  await evaluate(`(() => {
    const button = [...document.querySelectorAll('#changeProposalDialog .sn-dock-actions button')]
      .find((item) => item.textContent.includes('批准计划'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector("#changeProposalDialog .sn-dock-actions")?.textContent.includes("已批准")'),
    10000,
  );

  const finalText = await evaluate('document.querySelector("#changeProposalDialog .sn-dock-detail").textContent');
  assert.match(finalText, /提案记录中的写入标记：否/);
  assert.equal(
    readFileSync(path.join(root, 'src', 'core', 'tool-gateway.js'), 'utf8'),
    targetBefore,
  );
});

test('变更提案 UI：Apply 只写工作副本，Save 才写项目文件', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate } = browser;
  const file = path.join(root, 'src', 'core', 'tool-gateway.js');
  const before = readFileSync(file, 'utf8');

  const dialogOpen = await evaluate(
    'document.querySelector("#changeProposalDialog")?.open === true',
  );
  if (!dialogOpen) {
    await waitFor(() => evaluate('!!document.querySelector("#changeProposalBtn")'), 10000);
    await evaluate('document.querySelector("#changeProposalBtn").click()');
  }
  await waitFor(
    () => evaluate('document.querySelector("#changeProposalDialog")?.open === true'),
    10000,
  );
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalSandboxBtn")'),
    15000,
  );
  await evaluate('document.querySelector("#changeProposalSandboxBtn").click()');
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalDialog .sn-sandbox-result")'),
    20000,
  );
  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalApplyBtn")'),
    10000,
  );
  await evaluate('document.querySelector("#changeProposalApplyBtn").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#changeProposalDialog .sn-sandbox-result")?.textContent || "").includes("Apply 状态")'),
    20000,
  );
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.match(
    await evaluate('document.querySelector("#changeProposalDialog .sn-sandbox-result").textContent'),
    /尚未写入项目文件/,
  );

  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalSaveBtn")'),
    10000,
  );
  await evaluate('document.querySelector("#changeProposalSaveBtn").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#changeProposalDialog .sn-sandbox-result")?.textContent || "").includes("已保存到项目")'),
    20000,
  );
  const after = readFileSync(file, 'utf8');
  assert.notEqual(after, before);
  assert.match(after, /candidate ui test marker/);

  await waitFor(
    () => evaluate('!!document.querySelector("#changeProposalRollbackBtn")'),
    10000,
  );
  await evaluate('document.querySelector("#changeProposalRollbackBtn").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#changeProposalDialog .sn-sandbox-result")?.textContent || "").includes("已回滚")'),
    20000,
  );
  assert.equal(readFileSync(file, 'utf8'), before);
});
