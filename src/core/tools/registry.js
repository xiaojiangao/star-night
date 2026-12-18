/**
 * Tool Registry for StartNight office & browser adapters.
 * Unifies capability metadata, permission checks, backup hooks, and ToolResult formatting.
 */

import {
  ERROR_CODES,
  EXECUTION_MODES,
  RISK_LEVELS,
  errResult,
  resolvePermissionDecision,
} from './contract.js';

export class ToolRegistry {
  constructor() {
    this._tools = new Map();
  }

  register(def) {
    if (!def || !def.capability || typeof def.run !== 'function') {
      throw new Error('Tool definition requires `capability` and `run(input, ctx)`');
    }
    this._tools.set(def.capability, {
      riskLevel: RISK_LEVELS.L0,
      description: '',
      inputSchema: null,
      ...def,
    });
    return this;
  }

  has(capability) {
    return this._tools.has(capability);
  }

  list() {
    return [...this._tools.values()].map(({ run: _run, ...meta }) => meta);
  }

  async invoke(capability, input = {}, ctx = {}) {
    const tool = this._tools.get(capability);
    if (!tool) {
      return errResult({
        capability,
        code: ERROR_CODES.E_TOOL_NOT_FOUND,
        message: `Unknown capability: ${capability}`,
      });
    }

    const decision = resolvePermissionDecision({
      riskLevel: tool.riskLevel,
      executionMode: ctx.executionMode || EXECUTION_MODES.AUTO,
      hasL3Egress: Boolean(ctx.hasL3Egress),
      isIrreversibleDelete: Boolean(ctx.isIrreversibleDelete),
    });

    if (!decision.allowed && !ctx.confirmed) {
      return errResult({
        capability,
        code: ERROR_CODES.E_CONFIRM_REQUIRED,
        message: decision.reason || 'Confirmation required before executing this tool',
      });
    }

    try {
      return await tool.run(input, ctx);
    } catch (err) {
      const code = err?.code && Object.values(ERROR_CODES).includes(err.code)
        ? err.code
        : ERROR_CODES.E_EXECUTION_FAILED;
      return errResult({
        capability,
        code,
        message: err?.message || String(err),
      });
    }
  }
}

export function createToolRegistry() {
  return new ToolRegistry();
}
