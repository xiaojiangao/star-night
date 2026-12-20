/**
 * Lightweight MCP server configuration store for DockingDialog.
 * Stores HTTP/SSE and local stdio MCP server definitions under JSON without leaking secrets.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

export function validateMcpConfig(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object') return { ok: false, errors: ['配置项必须是对象'] };
  if (!entry.name || !String(entry.name).trim()) errors.push('缺少服务名称 name');
  const transport = entry.transport || (entry.url ? 'http' : 'stdio');
  if (transport === 'http' || transport === 'sse') {
    if (!entry.url || !/^https?:\/\//i.test(String(entry.url))) {
      errors.push('HTTP/SSE MCP 服务必须提供合法的 http(s):// url');
    }
  } else if (transport === 'stdio') {
    if (!entry.command || !String(entry.command).trim()) {
      errors.push('stdio MCP 服务必须提供 command');
    }
  } else {
    errors.push(`不支持的传输类型：${transport}`);
  }
  return { ok: errors.length === 0, errors };
}

export async function loadMcpConfigs(configPath) {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.servers) ? parsed.servers : [];
  } catch {
    return [];
  }
}

export async function saveMcpConfigs(configPath, servers = []) {
  const validated = servers.map((s) => {
    const check = validateMcpConfig(s);
    if (!check.ok) {
      throw new Error(`MCP 配置无效（${s?.name || 'unknown'}）：${check.errors.join('；')}`);
    }
    return s;
  });
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify({ version: 1, servers: validated }, null, 2), 'utf8');
  return validated;
}
