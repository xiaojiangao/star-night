/**
 * Execution resilience helpers for long-running Agent tool loops:
 *   1. `SteeringController`: mid-run user steering messages, pause/resume, abort
 *   2. `runWithRetry`: safe backoff retry skipping non-retryable guardrail errors
 */

import { ERROR_CODES } from './contract.js';

const NON_RETRYABLE_CODES = new Set([
  ERROR_CODES.E_CONFIRM_REQUIRED,
  ERROR_CODES.E_USER_TAKEOVER,
  ERROR_CODES.E_PATH_DENIED,
  ERROR_CODES.E_FORMULA_PROTECTED,
  ERROR_CODES.E_MISSING_DEPENDENCY,
  ERROR_CODES.E_INVALID_INPUT,
  ERROR_CODES.E_TOOL_NOT_FOUND,
]);

export class SteeringController {
  constructor() {
    this._queue = [];
    this._paused = false;
    this._aborted = false;
    this._resumeResolvers = [];
  }

  steer(instruction, meta = {}) {
    const text = String(instruction || '').trim();
    if (!text) return;
    this._queue.push({ text, meta, timestamp: Date.now() });
  }

  consumePending() {
    if (this._queue.length === 0) return [];
    return this._queue.splice(0, this._queue.length);
  }

  hasPending() {
    return this._queue.length > 0;
  }

  pause() {
    this._paused = true;
  }

  resume() {
    this._paused = false;
    const resolvers = this._resumeResolvers.splice(0, this._resumeResolvers.length);
    for (const r of resolvers) r();
  }

  abort() {
    this._aborted = true;
    this.resume();
  }

  get isPaused() {
    return this._paused;
  }

  get isAborted() {
    return this._aborted;
  }

  async waitIfPaused() {
    if (!this._paused || this._aborted) return;
    await new Promise((resolve) => this._resumeResolvers.push(resolve));
  }
}

export async function runWithRetry(
  fn,
  { maxRetries = 2, backoffMs = 250, steering } = {},
) {
  let attempt = 0;
  let lastResult = null;

  while (attempt <= maxRetries) {
    if (steering?.isAborted) {
      return {
        ok: false,
        error: { code: ERROR_CODES.E_EXECUTION_FAILED, message: '任务已由用户中止' },
      };
    }
    if (steering?.waitIfPaused) await steering.waitIfPaused();

    lastResult = await fn(attempt);
    if (lastResult?.ok) return lastResult;

    const code = lastResult?.error?.code;
    if (code && NON_RETRYABLE_CODES.has(code)) {
      return lastResult;
    }

    if (attempt === maxRetries) return lastResult;
    attempt += 1;
    const delay = backoffMs * attempt;
    await new Promise((r) => setTimeout(r, delay));
  }

  return lastResult;
}
