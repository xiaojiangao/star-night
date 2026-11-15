import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';

import { DEFAULT_HEALTH_CHECK_POLICY } from './update-transaction.js';

export class UpdateHealthError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'UpdateHealthError';
    this.code = code;
    this.details = details;
  }
}

function validatePolicy(policy) {
  const merged = { ...DEFAULT_HEALTH_CHECK_POLICY, ...policy };
  for (const key of ['startupTimeoutMs', 'healthIntervalMs', 'crashWindowMs', 'healthSuccesses']) {
    if (!Number.isFinite(merged[key]) || merged[key] <= 0) {
      throw new UpdateHealthError('HEALTH_POLICY_INVALID', `健康检查配置无效：${key}`);
    }
  }
  if (!Number.isInteger(merged.maxRetries) || merged.maxRetries < 0) {
    throw new UpdateHealthError('HEALTH_POLICY_INVALID', '健康检查配置无效：maxRetries');
  }
  return merged;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function aliveFromChild(child) {
  return child.exitCode === null && !child.killed;
}

/**
 * Start the installed application in headless health-check mode. The app
 * writes a port file after its HTTP server is listening; the updater never
 * assumes a fixed port is available.
 */
export async function startHealthApplication({
  installDir,
  projectRoot,
  portFile,
  logFile,
  spawnImpl = spawn,
  startupTimeoutMs = DEFAULT_HEALTH_CHECK_POLICY.startupTimeoutMs,
  sleep = defaultSleep,
  now = () => Date.now(),
} = {}) {
  const exe = path.join(installDir, 'StartNight.exe');
  if (!existsSync(exe)) {
    throw new UpdateHealthError('APP_EXE_MISSING', '安装后的 StartNight.exe 不存在。');
  }
  mkdirSync(path.dirname(portFile), { recursive: true });
  try {
    rmSync(portFile, { force: true });
  } catch (error) {
    throw new UpdateHealthError('PORT_FILE_FAILED', `无法准备健康检查端口文件：${error.message}`);
  }
  mkdirSync(path.dirname(logFile), { recursive: true });
  const logFd = openSync(logFile, 'a');
  const healthToken = randomUUID();
  const childEnv = {
    ...process.env,
    STARTNIGHT_HEALTH_CHECK: '1',
    STARTNIGHT_HEALTH_CHECK_TOKEN: healthToken,
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.ELECTRON_NO_ASAR;
  let child;
  try {
    child = spawnImpl(exe, [
      '--health-check',
      '--port-file', portFile,
      '--root', projectRoot,
    ], {
      cwd: installDir,
      env: childEnv,
      windowsHide: true,
      detached: false,
      stdio: ['ignore', logFd, logFd],
    });
  } catch (error) {
    closeSync(logFd);
    throw new UpdateHealthError('APP_SPAWN_FAILED', `无法启动新版本：${error.message}`);
  } finally {
    try { closeSync(logFd); } catch { /* ignore */ }
  }

  let spawnError = null;
  child.once('error', (error) => { spawnError = error; });
  const deadline = now() + Math.min(startupTimeoutMs, 30_000);
  while (now() < deadline) {
    if (spawnError) {
      throw new UpdateHealthError('APP_SPAWN_FAILED', `无法启动新版本：${spawnError.message}`);
    }
    if (!aliveFromChild(child)) {
      throw new UpdateHealthError('APP_EXITED_EARLY', '新版本在写出健康端口前退出。');
    }
    try {
      const text = readFileSync(portFile, 'utf8');
      if (text.trim()) {
        const info = JSON.parse(text);
        if (!Number.isInteger(info.port) || info.port <= 0) {
          throw new Error('invalid port');
        }
        return {
          child,
          pid: child.pid,
          port: info.port,
          baseUrl: `http://127.0.0.1:${info.port}`,
          appInfo: info,
          healthToken,
          stop: () => stopHealthApplication(child),
        };
      }
    } catch {
      // Port file may be mid-write.
    }
    await sleep(100);
  }
  try { child.kill(); } catch { /* ignore */ }
  throw new UpdateHealthError('APP_START_TIMEOUT', '新版本启动超时，未写出健康端口。');
}

export async function stopHealthApplication(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  const deadline = Date.now() + 5_000;
  while (child.exitCode === null && Date.now() < deadline) {
    await defaultSleep(50);
  }
  if (child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

/**
 * A process that merely exists is not healthy. Require repeated HTTP health
 * successes, the expected app/schema version, an independent database probe,
 * and survival through the crash window.
 */
export async function waitForApplicationHealth({
  baseUrl,
  projectRoot,
  expectedVersion,
  expectedSchemaVersion = null,
  healthToken = null,
  isAlive = () => true,
  databaseProbe = null,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = () => Date.now(),
  policy = {},
} = {}) {
  const rules = validatePolicy(policy);
  const startedAt = now();
  const deadline = startedAt + rules.startupTimeoutMs;
  let consecutive = 0;
  let lastError = null;
  const url = `${baseUrl}/api/health?probeRoot=${encodeURIComponent(projectRoot)}`;

  while (now() < deadline) {
    if (!isAlive()) {
      throw new UpdateHealthError('APP_EXITED', '新版本在健康检查期间退出。');
    }
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(Math.min(2_000, rules.startupTimeoutMs)),
        headers: healthToken ? { 'x-startnight-health-token': healthToken } : {},
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (data?.ok === false) {
        throw new Error(data?.error || data?.database?.error || '健康响应 ok=false');
      }
      if (data?.name !== 'StartNight') throw new Error('健康响应不是 StartNight');
      if (expectedVersion && data.version !== expectedVersion) {
        throw new UpdateHealthError(
          'APP_VERSION_MISMATCH',
          `健康响应版本 ${data.version} 与预期 ${expectedVersion} 不一致。`,
        );
      }
      if (expectedSchemaVersion != null && data.database?.schemaVersion !== expectedSchemaVersion) {
        throw new UpdateHealthError(
          'APP_SCHEMA_MISMATCH',
          `新版本打开数据库后的 schema ${data.database?.schemaVersion ?? 'unknown'} 与预期 ${expectedSchemaVersion} 不一致。`,
        );
      }
      if (data.database && data.database.ok === false) {
        throw new Error(data.database.error || '数据库探针失败');
      }
      consecutive += 1;
      if (consecutive >= rules.healthSuccesses) {
        if (typeof databaseProbe === 'function') {
          const probe = await databaseProbe();
          if (!probe?.valid) {
            throw new UpdateHealthError(
              'DATABASE_UNHEALTHY',
              `数据库完整性检查失败：${probe?.error ?? probe?.integrity ?? 'unknown'}`,
            );
          }
        }
        const remaining = Math.max(0, startedAt + rules.crashWindowMs - now());
        if (remaining > 0) await sleep(remaining);
        if (!isAlive()) {
          throw new UpdateHealthError('APP_CRASHED', '新版本在崩溃监控窗口内退出。');
        }
        return {
          healthy: true,
          attempts: consecutive,
          durationMs: now() - startedAt,
          response: data,
        };
      }
    } catch (error) {
      if (error instanceof UpdateHealthError) throw error;
      consecutive = 0;
      lastError = error;
    }
    await sleep(rules.healthIntervalMs);
  }
  throw new UpdateHealthError(
    'HEALTH_TIMEOUT',
    `健康检查超时：${lastError?.message ?? '未达到连续成功次数'}`,
    { lastError: lastError?.message ?? null },
  );
}

export function healthPolicy(overrides = {}) {
  return validatePolicy(overrides);
}
