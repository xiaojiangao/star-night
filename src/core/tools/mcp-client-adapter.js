/**
 * MCP External Tool Adapter.
 * Normalizes any MCP server's tool definitions into StartNight's unified ToolRegistry
 * format (`mcp.<server>.<tool>`) so external accounts (email, calendar, GitHub, Drive, etc.)
 * share the exact same permission gates and Experience capability binding.
 */

import { RISK_LEVELS, errResult, okResult } from './contract.js';

function sanitizeSegment(str) {
  return String(str || 'unknown')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_');
}

export function normalizeMcpTool(serverName, mcpTool, { riskLevel = RISK_LEVELS.L2, invokeRemote } = {}) {
  const server = sanitizeSegment(serverName);
  const toolName = sanitizeSegment(mcpTool?.name);
  const capability = `mcp.${server}.${toolName}`;

  return {
    capability,
    riskLevel,
    description: `[MCP:${serverName}] ${mcpTool?.description || mcpTool?.name || ''}`.trim(),
    inputSchema: mcpTool?.inputSchema || { type: 'object', additionalProperties: true },
    async run(input, ctx) {
      const fn = invokeRemote || ctx.mcpInvoke;
      if (typeof fn !== 'function') {
        return errResult({
          capability,
          message: `MCP 服务 ${serverName} 未注入调用器（ctx.mcpInvoke）`,
        });
      }
      const data = await fn({ serverName, toolName: mcpTool.name, args: input });
      return okResult({ capability, data });
    },
  };
}

export function registerMcpTools(registry, serverName, mcpTools = [], options = {}) {
  const registered = [];
  for (const t of mcpTools) {
    if (!t?.name) continue;
    const def = normalizeMcpTool(serverName, t, options);
    registry.register(def);
    registered.push(def.capability);
  }
  return registered;
}
