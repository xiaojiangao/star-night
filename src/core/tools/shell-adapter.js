/**
 * Workspace-scoped command execution tool (`shell.run_command`).
 * Enforces workspace cwd, timeout, output truncation, and flags destructive commands.
 */

import { exec } from 'node:child_process';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { resolveWorkspacePath } from './atomic-io.js';

const DESTRUCTIVE_RE = /(\brm\s+-rf\b|\bdel\s+\/[sfq]\b|\bformat\b|\bgit\s+reset\s+--hard\b|\bgit\s+push\s+--force\b)/i;

export function registerShellTools(registry) {
  registry.register({
    capability: 'shell.run_command',
    riskLevel: RISK_LEVELS.L2,
    description: '在工作区目录下执行命令（带超时、输出截断与危险命令拦截）',
    async run(input, ctx) {
      const capability = 'shell.run_command';
      const command = String(input.command || '').trim();
      if (!command) {
        return errResult({ capability, code: ERROR_CODES.E_INVALID_INPUT, message: '缺少命令' });
      }
      if (DESTRUCTIVE_RE.test(command) && !ctx.confirmed) {
        return errResult({
          capability,
          code: ERROR_CODES.E_CONFIRM_REQUIRED,
          message: `检测到潜在破坏性命令，必须手动确认：${command}`,
        });
      }

      const cwd = input.cwd
        ? resolveWorkspacePath(ctx.workspaceRoot, input.cwd).absPath
        : ctx.workspaceRoot;
      const timeoutMs = Math.min(Number(input.timeoutMs) || 30_000, 120_000);
      const maxOutput = 16_000;

      return new Promise((resolve) => {
        exec(command, { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
          const out = String(stdout || '').slice(0, maxOutput);
          const errText = String(stderr || '').slice(0, maxOutput);
          if (err) {
            resolve(
              okResult({
                capability,
                warnings: [err.killed ? '命令执行超时已终止' : `退出码：${err.code ?? 'error'}`],
                data: { exitCode: typeof err.code === 'number' ? err.code : 1, stdout: out, stderr: errText },
              }),
            );
            return;
          }
          resolve(okResult({ capability, data: { exitCode: 0, stdout: out, stderr: errText } }));
        });
      });
    },
  });
}
