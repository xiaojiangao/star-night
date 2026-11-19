#!/usr/bin/env node

/**
 * M4.1 local configuration acceptance.
 *
 * Runs the real Electron desktop app in an isolated STARTNIGHT_HOME and
 * userData directory, with fake keys only. No provider/network request is made:
 * the inspector replaces fetch with a capture/throw implementation.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = require('electron');
const evidenceDir = process.env.STARTNIGHT_M4_EVIDENCE
  ? path.resolve(process.env.STARTNIGHT_M4_EVIDENCE)
  : path.join('C:\\p2-evidence', 'm4_1_local_config');

const KEY1 = 'sk-m41-fake-0000000000000041';
const KEY2 = 'sk-m41-fake-0000000000000042';
const PROVIDER_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'STARTNIGHT_ANTHROPIC_AUTH_TOKEN',
  'STARTNIGHT_ANTHROPIC_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'STARTNIGHT_OPENAI_MODEL',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL',
  'STARTNIGHT_DEEPSEEK_MODEL',
  'STARTNIGHT_MODEL',
  'OLLAMA_HOST',
  'STARTNIGHT_PROVIDER_KEY',
  'STARTNIGHT_REAL_HOME',
];
const PROFILE_NAME = 'M4.1 Fake Provider';
const PROFILE_PROVIDER = 'deepseek';
const PROFILE_MODEL = 'deepseek-chat';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 15000, interval = 80) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  throw new Error(`等待超时（${timeout}ms）${lastError ? `：${lastError.message}` : ''}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function connectCDP(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket 连接失败'));
    }, { once: true });
  });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message || 'CDP 调用失败'));
      else resolve(message.result);
    }
  });
  return {
    opened,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      try {
        ws.close();
      } catch {
        // already closed
      }
    },
  };
}

function appEnv(paths, port, ollamaHost) {
  const env = { ...process.env };
  for (const key of PROVIDER_ENV_KEYS) delete env[key];
  Object.assign(env, {
    STARTNIGHT_HOME: paths.home,
    STARTNIGHT_PROJECT_ROOT: paths.project,
    STARTNIGHT_DESKTOP_PORT: String(port),
    LOCALAPPDATA: paths.localAppData,
    STARTNIGHT_UPDATE_CONFIG: path.join(paths.localAppData, 'update-config.json'),
    // Point Ollama discovery at the isolated local stub, never a real daemon.
    OLLAMA_HOST: ollamaHost,
  });
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function waitExit(child, timeout) {
  if (child.exitCode !== null) return true;
  return Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    delay(timeout).then(() => false),
  ]);
}

async function launchApp(paths, ollamaHost) {
  const port = await freePort();
  const portFile = path.join(paths.userData, 'DevToolsActivePort');
  try {
    rmSync(portFile, { force: true });
  } catch {
    // best effort
  }
  const child = spawn(electronPath, [
    '--no-sandbox',
    '--disable-gpu',
    '--remote-debugging-port=0',
    `--user-data-dir=${paths.userData}`,
    'desktop/main.js',
  ], {
    cwd: repo,
    env: appEnv(paths, port, ollamaHost),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const cdpPort = await waitFor(() => {
    if (!existsSync(portFile)) return null;
    const line = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0];
    return line ? Number(line) : null;
  }, 30000, 100).catch((error) => {
    child.kill('SIGKILL');
    throw new Error(`Electron 未启动：${error.message}\n${stderr.slice(-2000)}`);
  });

  let target = null;
  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const targets = await response.json();
      target = targets.find((item) => item.type === 'page' && item.url.startsWith(`http://127.0.0.1:${port}`))
        || targets.find((item) => item.type === 'page')
        || null;
      return target;
    } catch {
      return null;
    }
  }, 30000, 150);

  const cdp = connectCDP(target.webSocketDebuggerUrl);
  await cdp.opened;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  async function evaluate(expression) {
    const result = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  await waitFor(
    () => evaluate('document.readyState === "complete" && !!document.querySelector("#settingsBtn")'),
    30000,
    100,
  );

  async function close() {
    try {
      await cdp.send('Target.closeTarget', { targetId: target.id });
    } catch {
      // fall through to process termination
    }
    if (!(await waitExit(child, 8000))) {
      child.kill('SIGTERM');
      if (!(await waitExit(child, 3000))) child.kill('SIGKILL');
    }
    cdp.close();
    await delay(500);
    return { stdout, stderr };
  }

  async function screenshot(name) {
    const image = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(evidenceDir, `${name}.png`);
    writeFileSync(file, Buffer.from(image.data, 'base64'));
    return file;
  }

  return { child, cdp, evaluate, screenshot, close, port, getOutput: () => ({ stdout, stderr }) };
}

async function openSettings(app) {
  await app.evaluate('document.querySelector("#settingsBtn").click()');
  await waitFor(
    () => app.evaluate('document.querySelector("#settingsDialog")?.open === true'),
    10000,
  );
}

function providerFormExpression() {
  return `[...document.querySelectorAll('.sn-provider-form')]
    .find((form) => form.querySelector('input[placeholder^="API Key"]'))`;
}

async function setFormValue(app, selector, value) {
  await app.evaluate(`(() => {
    const form = ${providerFormExpression()};
    const el = form?.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到 Provider 表单控件');
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  })()`);
}

function rowExpression(name) {
  return `(() => {
    const row = [...document.querySelectorAll('.sn-provider-row')]
      .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(name)});
    return !!row;
  })()`;
}

async function waitForRow(app, name, present = true) {
  await waitFor(
    async () => Boolean(await app.evaluate(rowExpression(name))) === present,
    15000,
  );
}

async function fillProfileForm(app, apiKey) {
  await setFormValue(app, 'input[placeholder^="名称"]', PROFILE_NAME);
  await setFormValue(app, 'select', PROFILE_PROVIDER);
  await setFormValue(app, 'input[placeholder^="模型"]', PROFILE_MODEL);
  await setFormValue(app, 'input[placeholder^="Base URL"]', '');
  await setFormValue(app, 'input[placeholder^="API Key"]', apiKey);
  await setFormValue(app, 'input[placeholder^="Auth Token"]', '');
}

async function clickSave(app) {
  await app.evaluate(`(() => {
    const form = ${providerFormExpression()};
    form?.querySelector('button.btn-primary')?.click();
    return true;
  })()`);
}

async function debugUi(app) {
  return app.evaluate(`(() => {
    const form = ${providerFormExpression()};
    const input = form?.querySelector('input[placeholder^="API Key"]');
    return {
      dialogOpen: document.querySelector('#settingsDialog')?.open === true,
      formCount: document.querySelectorAll('.sn-provider-form').length,
      inputCount: document.querySelectorAll('.sn-provider-form input').length,
      manager: document.querySelector('.sn-provider-manager')?.textContent?.slice(0, 200) || '',
      hint: form?.querySelector('.help-text')?.textContent || '',
      name: form?.querySelector('input[placeholder^="名称"]')?.value || '',
      provider: form?.querySelector('select')?.value || '',
      model: form?.querySelector('input[placeholder^="模型"]')?.value || '',
      apiKeyEmpty: !input?.value,
      apiKeyLength: input?.value?.length || 0,
      inputs: [...document.querySelectorAll('input')].map((item) => ({
        placeholder: item.placeholder,
        valueLength: item.value.length,
      })).slice(0, 20),
      rows: [...document.querySelectorAll('.sn-provider-row')]
        .map((row) => row.querySelector('strong')?.textContent || ''),
    };
  })()`);
}

async function scrollToProviderRow(app, name = PROFILE_NAME) {
  await app.evaluate(`(() => {
    const row = [...document.querySelectorAll('.sn-provider-row')]
      .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(name)});
    if (row) row.scrollIntoView({ block: 'center' });
    else document.querySelector('.sn-provider-manager')?.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await delay(250);
}

async function readUiState(app) {
  return app.evaluate(`(() => {
    const row = [...document.querySelectorAll('.sn-provider-row')]
      .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(PROFILE_NAME)});
    const form = ${providerFormExpression()};
    const input = form?.querySelector('input[placeholder^="API Key"]');
    return {
      rowText: row?.textContent || '',
      rowExists: Boolean(row),
      allRows: [...document.querySelectorAll('.sn-provider-row')]
        .map((item) => item.querySelector('strong')?.textContent || ''),
      bodyText: document.body.innerText,
      apiInputValue: input?.value || '',
      apiInputType: input?.type || '',
    };
  })()`);
}

function readConfig(home) {
  const file = path.join(home, 'providers.json');
  if (!existsSync(file)) return { file, raw: '', parsed: null };
  const raw = readFileSync(file, 'utf8');
  return { file, raw, parsed: JSON.parse(raw) };
}

function findProfile(config, name = PROFILE_NAME) {
  return config.parsed?.profiles?.find((profile) => profile.name === name) || null;
}

function cipherDigest(profile) {
  const data = profile?.apiKeyEnc?.data;
  if (typeof data !== 'string') return null;
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}

async function runInspector(paths, {
  mode,
  profileId = '',
  expectedKey = '',
  forbiddenKey = '',
  label,
  home = paths.home,
  ollamaHost,
}) {
  const resultFile = path.join(paths.root, `inspect-${label}.json`);
  const env = {
    ...appEnv(paths, 0, ollamaHost),
    STARTNIGHT_HOME: home,
    STARTNIGHT_ACCEPTANCE_MODE: mode,
    STARTNIGHT_EXPECT_PROFILE_ID: profileId,
    STARTNIGHT_EXPECT_KEY: expectedKey,
    STARTNIGHT_FORBIDDEN_KEY: forbiddenKey,
    STARTNIGHT_ACCEPTANCE_RESULT_FILE: resultFile,
    STARTNIGHT_ACCEPTANCE_USER_DATA: paths.userData,
  };
  delete env.STARTNIGHT_DESKTOP_PORT;
  const child = spawn(electronPath, [
    '--no-sandbox',
    '--disable-gpu',
    `--user-data-dir=${paths.userData}`,
    'scripts/m4-local-config-inspect.mjs',
  ], {
    cwd: repo,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const exited = await waitExit(child, 30000);
  if (!exited) {
    child.kill('SIGKILL');
    throw new Error(`Inspector ${label} 超时\n${stderr.slice(-2000)}`);
  }
  if (!existsSync(resultFile)) {
    throw new Error(`Inspector ${label} 未产出结果\n${stdout}\n${stderr}`);
  }
  const report = JSON.parse(readFileSync(resultFile, 'utf8'));
  return { report, output: `${stdout}\n${stderr}` };
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function findNeedles(roots, needles) {
  const matches = [];
  for (const root of roots) {
    for (const file of walkFiles(root)) {
      try {
        if (statSync(file).size > 20 * 1024 * 1024) continue;
        const buffer = readFileSync(file);
        if (needles.some((needle) => buffer.includes(Buffer.from(needle, 'utf8')))) {
          matches.push(file);
        }
      } catch {
        // best effort
      }
    }
  }
  return matches;
}

function gitCheck(paths) {
  const tracked = spawnSync('git', [
    '-C', repo, 'ls-files', '--', 'providers.json', 'provider.key',
  ], { encoding: 'utf8' });
  const ignored = spawnSync('git', [
    '-C', repo, 'check-ignore', '-v', 'providers.json', 'provider.key',
  ], { encoding: 'utf8' });
  const status = spawnSync('git', ['-C', repo, 'status', '--porcelain'], {
    encoding: 'utf8',
  });
  const statusConfig = (status.stdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((line) => /(^|\/)(providers\.json|provider\.key)$/.test(line.slice(3).trim()));
  const relative = path.relative(repo, paths.root);
  return {
    ok:
      !tracked.stdout.trim()
      && (ignored.stdout || '').includes('providers.json')
      && (ignored.stdout || '').includes('provider.key')
      && statusConfig.length === 0
      && relative.startsWith('..'),
    tracked: tracked.stdout.trim(),
    ignored: ignored.stdout.trim(),
    statusConfig,
    tempOutsideRepo: relative.startsWith('..'),
    relativeTemp: relative,
  };
}

async function main() {
  mkdirSync(evidenceDir, { recursive: true });
  const ollamaRequests = [];
  const ollamaStub = http.createServer((req, res) => {
    ollamaRequests.push(`${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url === '/api/tags') {
      const body = JSON.stringify({ models: [] });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise((resolve, reject) => {
    ollamaStub.once('error', reject);
    ollamaStub.listen(0, '127.0.0.1', resolve);
  });
  const ollamaHost = `http://127.0.0.1:${ollamaStub.address().port}`;

  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m4-1-'));
  const paths = {
    root,
    home: path.join(root, 'home'),
    userData: path.join(root, 'userData'),
    localAppData: path.join(root, 'localAppData'),
    project: path.join(root, 'project'),
    homeUnavailable: path.join(root, 'home-unavailable'),
  };
  for (const dir of [paths.home, paths.userData, paths.localAppData, paths.project, paths.homeUnavailable]) {
    mkdirSync(dir, { recursive: true });
  }

  const startedAt = new Date().toISOString();
  const result = {
    phase: 'M4.1',
    status: 'FAIL',
    startedAt,
    evidenceDir,
    tempRoot: root,
    fakeOnly: true,
    phases: {},
    checks: {},
  };
  const outputs = [];

  try {
    // 1. First save through the real React settings UI.
    let app = await launchApp(paths, ollamaHost);
    try {
      await openSettings(app);
      await fillProfileForm(app, KEY1);
      const beforeSave = await debugUi(app);
      await clickSave(app);
      try {
        await waitForRow(app, PROFILE_NAME, true);
      } catch (error) {
        throw new Error([
          error.message,
          `BEFORE_SAVE=${JSON.stringify(beforeSave)}`,
          `AFTER_SAVE=${JSON.stringify(await debugUi(app))}`,
          `APP_OUTPUT=${JSON.stringify(app.getOutput())}`,
        ].join('\n'));
      }
      const ui = await readUiState(app);
      const config = readConfig(paths.home);
      const profile = findProfile(config);
      const maskedOk = ui.rowText.includes('••••0041');
      await scrollToProviderRow(app);
      result.phases.firstSave = {
        uiMasked: maskedOk,
        inputCleared: ui.apiInputValue === '',
        passwordInput: ui.apiInputType === 'password',
        fullKeyInDom: ui.bodyText.includes(KEY1),
        envProfilesVisible: ui.allRows.some((name) => name.includes('环境变量')),
        cipherVersion: profile?.apiKeyEnc?.v ?? null,
        cipherBackend: profile?.apiKeyEnc?.backend ?? null,
        cipherPresent: typeof profile?.apiKeyEnc?.data === 'string'
          && profile.apiKeyEnc.data.length > 0,
        plaintextOnDisk: config.raw.includes(KEY1),
        providerKeyPresent: existsSync(path.join(paths.home, 'provider.key')),
        profileId: profile?.id || null,
        screenshot: await app.screenshot('01-first-save'),
      };
      assert(result.phases.firstSave.uiMasked, '首次保存后 UI 未显示掩码');
      assert(result.phases.firstSave.inputCleared, '首次保存后表单仍保留 Key');
      assert(result.phases.firstSave.passwordInput, 'API Key 输入框不是 password 类型');
      assert(!result.phases.firstSave.fullKeyInDom, 'UI DOM 出现完整 Key');
      assert(!result.phases.firstSave.envProfilesVisible, '隔离环境仍出现环境变量 Provider');
      assert(result.phases.firstSave.cipherVersion === 2, '首次保存不是 v2 密文');
      assert(result.phases.firstSave.cipherBackend === 'electron-safe-storage', '密文 backend 不正确');
      assert(result.phases.firstSave.cipherPresent, '首次保存没有密文');
      assert(!result.phases.firstSave.plaintextOnDisk, 'providers.json 含明文 Key');
      result.checks.firstSave = true;
    } finally {
      outputs.push(await app.close());
    }

    const firstConfig = readConfig(paths.home);
    const firstProfile = findProfile(firstConfig);
    assert(firstProfile?.id, '找不到首次保存的 profile');
    const firstDigest = cipherDigest(firstProfile);

    // 2. Restart the app against the same userData and STARTNIGHT_HOME.
    app = await launchApp(paths, ollamaHost);
    try {
      await openSettings(app);
      await waitForRow(app, PROFILE_NAME, true);
      const ui = await readUiState(app);
      await scrollToProviderRow(app);
      result.phases.restartUi = {
        rowExists: ui.rowExists,
        uiMasked: ui.rowText.includes('••••0041'),
        fullKeyInDom: ui.bodyText.includes(KEY1),
        screenshot: await app.screenshot('02-restart'),
      };
      assert(result.phases.restartUi.rowExists, '重启后 UI 找不到 profile');
      assert(result.phases.restartUi.uiMasked, '重启后 UI 未显示掩码');
      assert(!result.phases.restartUi.fullKeyInDom, '重启后 UI DOM 出现完整 Key');
      result.checks.restartUi = true;
    } finally {
      outputs.push(await app.close());
    }

    const inspectRestart = await runInspector(paths, {
      mode: 'verify',
      profileId: firstProfile.id,
      expectedKey: KEY1,
      label: 'restart',
      ollamaHost,
    });
    outputs.push({ stdout: inspectRestart.output, stderr: '' });
    result.phases.restartDecrypt = inspectRestart.report;
    assert(inspectRestart.report.ok, '重启后真实 safeStorage 解密或凭据注入失败');
    result.checks.restartDecrypt = true;

    // 3. Modify the key through the UI; old ciphertext must not be reused.
    app = await launchApp(paths, ollamaHost);
    try {
      await openSettings(app);
      await waitForRow(app, PROFILE_NAME, true);
      await app.evaluate(`(() => {
        const row = [...document.querySelectorAll('.sn-provider-row')]
          .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(PROFILE_NAME)});
        const button = [...row.querySelectorAll('button')]
          .find((item) => item.textContent.trim() === '编辑');
        button.click();
        return true;
      })()`);
      await setFormValue(app, 'input[placeholder^="API Key"]', KEY2);
      await clickSave(app);
      await waitForRow(app, PROFILE_NAME, true);
      const ui = await readUiState(app);
      const config = readConfig(paths.home);
      const profile = findProfile(config);
      await scrollToProviderRow(app);
      result.phases.modify = {
        uiMaskedNew: ui.rowText.includes('••••0042'),
        fullKeyInDom: ui.bodyText.includes(KEY2),
        cipherVersion: profile?.apiKeyEnc?.v ?? null,
        cipherChanged: cipherDigest(profile) !== firstDigest,
        cipherPresent: typeof profile?.apiKeyEnc?.data === 'string'
          && profile.apiKeyEnc.data.length > 0,
        oldPlaintextOnDisk: config.raw.includes(KEY1),
        newPlaintextOnDisk: config.raw.includes(KEY2),
        screenshot: await app.screenshot('03-modify'),
      };
      assert(result.phases.modify.uiMaskedNew, '修改后 UI 未显示新掩码');
      assert(!result.phases.modify.fullKeyInDom, '修改后 UI DOM 出现新 Key');
      assert(result.phases.modify.cipherVersion === 2, '修改后不是 v2 密文');
      assert(result.phases.modify.cipherChanged, '修改后密文未变化');
      assert(!result.phases.modify.oldPlaintextOnDisk, '修改后旧明文出现在磁盘');
      assert(!result.phases.modify.newPlaintextOnDisk, '修改后新明文出现在磁盘');
      result.checks.modify = true;
    } finally {
      outputs.push(await app.close());
    }

    const inspectModify = await runInspector(paths, {
      mode: 'verify',
      profileId: firstProfile.id,
      expectedKey: KEY2,
      forbiddenKey: KEY1,
      label: 'modify',
      ollamaHost,
    });
    outputs.push({ stdout: inspectModify.output, stderr: '' });
    result.phases.modifyDecrypt = inspectModify.report;
    assert(inspectModify.report.ok, '修改后新密文解密或凭据注入失败');
    result.checks.modifyDecrypt = true;

    // 4. Delete through the UI; profile and ciphertext must be gone.
    app = await launchApp(paths, ollamaHost);
    try {
      await openSettings(app);
      await waitForRow(app, PROFILE_NAME, true);
      await app.evaluate(`(() => {
        const row = [...document.querySelectorAll('.sn-provider-row')]
          .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(PROFILE_NAME)});
        const button = [...row.querySelectorAll('button')]
          .find((item) => item.textContent.trim() === '删除');
        button.click();
        return true;
      })()`);
      await waitForRow(app, PROFILE_NAME, false);
      const config = readConfig(paths.home);
      const profile = findProfile(config);
      await scrollToProviderRow(app);
      result.phases.delete = {
        rowGone: !(await app.evaluate(rowExpression(PROFILE_NAME))),
        profileGone: !profile,
        nameStillOnDisk: config.raw.includes(PROFILE_NAME),
        profileIdStillOnDisk: Boolean(firstProfile.id) && config.raw.includes(firstProfile.id),
        screenshot: await app.screenshot('04-delete'),
      };
      assert(result.phases.delete.rowGone, '删除后 UI 仍显示 profile');
      assert(result.phases.delete.profileGone, '删除后配置文件仍有 profile');
      assert(!result.phases.delete.nameStillOnDisk, '删除后名称仍在配置文件');
      assert(!result.phases.delete.profileIdStillOnDisk, '删除后 profile id 仍在配置文件');
      result.checks.delete = true;
    } finally {
      outputs.push(await app.close());
    }

    const inspectDelete = await runInspector(paths, {
      mode: 'absent',
      profileId: firstProfile.id,
      label: 'delete',
      ollamaHost,
    });
    outputs.push({ stdout: inspectDelete.output, stderr: '' });
    result.phases.deleteDecrypt = inspectDelete.report;
    assert(inspectDelete.report.ok, '删除后仍能解析到 profile');
    result.checks.deleteDecrypt = true;

    // 5. safeStorage unavailable: production backend object, unavailable impl.
    const inspectUnavailable = await runInspector(paths, {
      mode: 'unavailable',
      expectedKey: KEY1,
      label: 'unavailable',
      home: paths.homeUnavailable,
      ollamaHost,
    });
    outputs.push({ stdout: inspectUnavailable.output, stderr: '' });
    result.phases.unavailable = inspectUnavailable.report;
    assert(inspectUnavailable.report.ok, 'safeStorage 不可用未 fail-closed');
    result.checks.unavailable = true;

    // 6. Secret/log scan over the entire isolated temp tree.
    const allOutput = outputs.map((item) => `${item.stdout}\n${item.stderr}`).join('\n');
    const outputLeaks = [KEY1, KEY2].filter((key) => allOutput.includes(key));
    const fileLeaks = findNeedles([
      paths.home,
      paths.userData,
      paths.localAppData,
      paths.project,
      paths.homeUnavailable,
    ], [KEY1, KEY2]);
    result.phases.secretScan = {
      outputLeaks,
      fileLeaks,
      ok: outputLeaks.length === 0 && fileLeaks.length === 0,
    };
    assert(result.phases.secretScan.ok, '日志或隔离目录中发现明文假 Key');
    result.checks.secretScan = true;

    result.phases.isolation = {
      ollamaHost,
      ollamaStubRequests: [...ollamaRequests],
      onlyOllamaTags: ollamaRequests.every((request) => request === 'GET /api/tags'),
      envProfilesVisible: result.phases.firstSave.envProfilesVisible,
      ok: ollamaRequests.every((request) => request === 'GET /api/tags')
        && !result.phases.firstSave.envProfilesVisible,
    };
    assert(result.phases.isolation.ok, '隔离环境仍访问了非 stub Ollama 端点或展示了环境变量 Provider');
    result.checks.isolation = true;

    // 7. Git must not track config/key files and .gitignore must cover them.
    result.phases.git = gitCheck(paths);
    assert(result.phases.git.ok, 'Git 跟踪或忽略规则检查失败');
    result.checks.git = true;

    result.status = Object.values(result.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } catch (error) {
    result.error = error.message;
    result.status = 'FAIL';
  } finally {
    await new Promise((resolve) => ollamaStub.close(resolve));
    result.finishedAt = new Date().toISOString();
    writeFileSync(
      path.join(evidenceDir, 'M4_1_RESULT.json'),
      `${JSON.stringify(result, null, 2)}\n`,
      'utf8',
    );
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // keep temp for diagnosis
    }
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status !== 'PASS') process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
