import { spawn, spawnSync } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_OUTPUT_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_ARGS = 128;
const MAX_ARGUMENT_CHARS = 16 * 1024;
const WINDOWS_SHELL_META = /[&|<>^()%!\r\n"]/;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
function boundedInteger(value, fallback, maximum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.min(maximum, Math.floor(number))) : fallback;
}
async function resolveWorkingDirectory(rootInput, cwdInput = '.') {
  const root = await realpath(path.resolve(rootInput));
  const requested = path.resolve(root, String(cwdInput || '.'));
  const cwd = await realpath(requested).catch((error) => {
    if (error?.code === 'ENOENT') fail('PROJECT_CWD_NOT_FOUND', '命令工作目录不存在。');
    throw error;
  });
  const relative = path.relative(root, cwd);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    fail('PROJECT_CWD_OUTSIDE_ROOT', '命令工作目录必须位于当前项目内。');
  }
  if (!(await stat(cwd)).isDirectory()) fail('PROJECT_CWD_NOT_DIRECTORY', '命令工作目录不是文件夹。');
  return { root, cwd };
}
function resolveWindowsBatch(command, args) {
  if (process.platform !== 'win32') return null;
  const candidate = /\.(cmd|bat)$/i.test(command) ? command : command + '.cmd';
  const located = spawnSync('where.exe', [candidate], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
  if (located.status !== 0 || !located.stdout.trim()) return null;
  const executable = located.stdout.split(/\r?\n/).find(Boolean)?.trim();
  if (!executable) return null;
  if ([executable, ...args].some((item) => WINDOWS_SHELL_META.test(String(item)))) {
    fail('PROJECT_COMMAND_ARGUMENT_UNSAFE', 'Windows 批处理命令参数包含不允许的 Shell 元字符。');
  }
  const commandLine = '""' + executable + '" ' + args.map((item) => '"' + String(item) + '"').join(' ') + '"';
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', commandLine],
    windowsVerbatimArguments: true,
  };
}
function safeEnvironment(extra = {}) {
  const allowed = [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
    'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
    'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'LANG', 'LC_ALL', 'TERM', 'CI',
  ];
  const env = {};
  for (const key of allowed) if (typeof process.env[key] === 'string') env[key] = process.env[key];
  for (const [key, value] of Object.entries(extra)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string') {
      fail('PROJECT_COMMAND_ENV_INVALID', '命令环境变量格式不合法。');
    }
    if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE)$/i.test(key)) {
      fail('PROJECT_COMMAND_ENV_PROTECTED', '不允许覆盖受保护环境变量：' + key);
    }
    env[key] = value.slice(0, 8192);
  }
  return env;
}
function createCollector(limit) {
  const decoder = new StringDecoder('utf8');
  let bytes = 0, text = '', truncated = false;
  return {
    push(chunk) {
      if (bytes >= limit) { truncated = true; return; }
      const remaining = limit - bytes;
      const accepted = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      bytes += accepted.length;
      text += decoder.write(accepted);
      if (accepted.length < chunk.length) truncated = true;
    },
    finish() { text += decoder.end(); return { text, bytes, truncated }; },
  };
}
function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    const force = setTimeout(() => {
      // A descendant may outlive the direct child after ignoring SIGTERM.
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }, 1500);
    force.unref?.();
    return;
  }
  // Kill the tree before terminating the wrapper: npm.cmd may own node.exe
  // descendants, and killing cmd.exe first makes taskkill lose its tree root.
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(fallback);
  };
  const fallback = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch { /* process may have exited */ }
    }
    finish();
  }, 5000);
  fallback.unref?.();
  try {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch { /* process may have exited */ }
      }
      finish();
    });
    killer.once('close', (code) => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch { /* process may have exited */ }
      }
      finish();
    });
  } catch {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch { /* process may have exited */ }
    }
    finish();
  }
}

/**
 * Execute one explicitly selected project command.
 * This primitive is not an authorization system: callers must expose it only
 * through the existing project ToolRuntime/host approval path.
 */
export async function runProjectCommand({
  root, command, args = [], cwd = '.', timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_OUTPUT_BYTES, env = {}, signal = null,
} = {}) {
  if (typeof command !== 'string' || !command.trim() || command.length > 512 || /[\0\r\n]/.test(command)) {
    fail('PROJECT_COMMAND_INVALID', '命令必须是有效的可执行文件名称或路径。');
  }
  if (!Array.isArray(args) || args.length > MAX_ARGS
    || args.some((item) => typeof item !== 'string' || item.length > MAX_ARGUMENT_CHARS || /[\0\r\n]/.test(item))) {
    fail('PROJECT_COMMAND_ARGS_INVALID', '命令参数数量或长度超出限制。');
  }
  if (signal?.aborted) fail('TOOL_CANCELLED', '命令执行前已取消。');
  const resolved = await resolveWorkingDirectory(root, cwd);
  const timeout = boundedInteger(timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const outputLimit = boundedInteger(maxOutputBytes, DEFAULT_OUTPUT_BYTES, MAX_OUTPUT_BYTES);
  const windowsBatch = resolveWindowsBatch(command, args);
  const executable = windowsBatch?.command ?? command;
  const executableArgs = windowsBatch?.args ?? args;
  const startedAt = Date.now();
  const stdout = createCollector(outputLimit), stderr = createCollector(outputLimit);
  const child = spawn(executable, executableArgs, {
    cwd: resolved.cwd, env: safeEnvironment(env), shell: false, windowsHide: true,
    detached: process.platform !== 'win32',
    ...(windowsBatch?.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let timedOut = false, cancelled = false, spawnError = null, timeoutHandle, abortHandler;
  const outcome = await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
      resolve(value);
    };
    timeoutHandle = setTimeout(() => { timedOut = true; terminate(child); }, timeout);
    if (signal) {
      abortHandler = () => { cancelled = true; terminate(child); };
      signal.addEventListener('abort', abortHandler, { once: true });
    }
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code, closeSignal) => finish({ code, closeSignal }));
  });
  const out = stdout.finish(), err = stderr.finish();
  if (cancelled) fail('TOOL_CANCELLED', '命令执行已取消。');
  if (timedOut) fail('TOOL_TIMEOUT', '命令执行超过 ' + timeout + ' ms，已终止进程。');
  if (spawnError) {
    const error = new Error('无法启动命令：' + spawnError.message);
    error.code = 'PROJECT_COMMAND_SPAWN_FAILED';
    throw error;
  }
  return {
    command, args, cwd: path.relative(resolved.root, resolved.cwd) || '.',
    exitCode: Number.isInteger(outcome.code) ? outcome.code : -1,
    signal: outcome.closeSignal ?? '', durationMs: Date.now() - startedAt,
    stdout: out.text, stderr: err.text, stdoutBytes: out.bytes, stderrBytes: err.bytes,
    stdoutTruncated: out.truncated, stderrTruncated: err.truncated, success: outcome.code === 0,
  };
}
