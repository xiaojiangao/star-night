import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCAN_ROOTS = ['src', 'renderer', 'desktop', 'scripts'];
const SKIP_DIRS = new Set(['node_modules', 'react', 'release', '.startnight']);

const RULES = [
  {
    name: 'sqlite-only-db',
    pattern: /(?:from\s+['"]node:sqlite['"]|require\(['"]node:sqlite['"]\)|new\s+DatabaseSync\s*\()/,
    allow: ['src/core/db.js'],
    message: '只有 src/core/db.js 可以直接使用 node:sqlite。',
  },
  {
    name: 'provider-only-router',
    pattern: /(?:from\s+['"][^'"]*provider\.js['"]|require\(['"][^'"]*provider\.js['"]\))/,
    allow: ['src/core/model-router.js', 'src/core/provider.js', 'src/server.js', 'src/cli.js'],
    message: 'Provider 只能经由 ModelRouter（或组合根 server/cli）接入。',
  },
  {
    name: 'provider-construction',
    pattern: /createProvider\s*\(/,
    allow: ['src/core/model-router.js', 'src/core/provider.js'],
    message: 'ROUTE-02：Agent / Verifier / Memory 不能自行初始化 Provider，只能经 ModelRouter。',
  },
  {
    name: 'tool-no-direct-tool',
    pattern: /\bexecute\(\s*['\"](?:file|net)\./,
    // The transfer benchmark is itself the top-level test orchestrator;
    // it calls ToolRuntime directly only to probe a denied-path policy branch.
    allow: ['src/core/tool-gateway.js', 'scripts/experience-transfer-deepseek-benchmark.mjs'],
    message: 'AGT-05：产品工具之间不能直接调用，必须由编排器经 ToolGateway 组合。',
  },
  {
    name: 'plugin-boundary',
    pattern: /from\s+['"][^'"]*(?:\/plugins?\/|\/plugin-host|\/mcp\/)[^'"]*['"]/,
    allow: [],
    message: 'ARCH-10：内核不得依赖可选插件；插件只能通过受控入口接入。',
  },
  {
    name: 'tool-registry-no-io',
    pattern: /(?:from\s+['"]node:(?:fs|sqlite)['"]|from\s+['"][^'"]*(?:tool-gateway|document-service|edit-service|provider|runtime)\.js['"])/,
    allow: [],
    scope: (rel) => rel === 'src/core/tool-registry.js' || rel === 'src/core/tool-schema.js',
    message: 'M5.1 Registry/Schema 只能定义与校验，不得直接读写文件、数据库、Provider 或 Runtime。',
  },
  {
    name: 'tool-runtime-no-write-service',
    pattern: /from\s+['"][^'"]*(?:document-service|edit-service|provider|agent-runtime|runtime)\.js['"]/,
    allow: [],
    scope: (rel) => rel === 'src/core/tool-runtime.js',
    message: 'ToolRuntime 不得直接接入写服务、Provider 或 Agent Loop；写操作只能经 Handler。',
  },
  {
    name: 'tool-handlers-readonly-boundary',
    pattern: /from\s+['"][^'"]*(?:document-service|edit-service|provider|agent-runtime|runtime)\.js['"]/,
    allow: [],
    scope: (rel) => rel.startsWith('src/core/tool-handlers/')
      && rel !== 'src/core/tool-handlers/document.js',
    message: '只读 Handler 不得接入写服务、Provider 或 Agent Loop。',
  },
  {
    name: 'document-handler-boundary',
    pattern: /from\s+['"][^'"]*(?:provider|agent-runtime|runtime)\.js['"]/,
    allow: [],
    scope: (rel) => rel === 'src/core/tool-handlers/document.js',
    message: 'Document Handler 只能调用 EditService/DocumentService，不得接入 Provider 或 Agent Loop。',
  },
  {
    name: 'provider-tool-turn-entry',
    pattern: /\.generateToolTurn\s*\(/,
    allow: [
      'src/core/providers/tool-adapter.js',
      'src/core/provider.js',
      'src/core/providers/anthropic.js',
      'src/core/providers/openai.js',
      // Transparent concurrency/retry decorator: the ToolAdapter remains
      // the only caller at the Agent boundary; this wrapper only delegates.
      'src/core/provider-limiter.js',
      // Benchmark instrumentation is a transparent provider decorator; AgentRuntime still invokes it only through ToolAdapter.
      'scripts/experience-work-plan-deepseek-benchmark.mjs',
    ],
    message: 'M5.3-A：Provider tool turn 只能经 ToolAdapter 调用，避免绕过名称映射与结果归一化。',
  },
  {
    name: 'approval-validation-host-only',
    pattern: /\.assert(?:Usable|Binding)\s*\(/,
    allow: ['src/core/execution-approval-service.js', 'src/core/agent-run-approval-service.js'],
    message: 'Approval 的 assertUsable/assertBinding 只能由宿主审批组合根调用。',
  },
  {
    name: 'agent-run-resume-host-only',
    pattern: /from\s+['"][^'"]*agent-run-resume-service\.js['"]/,
    allow: ['src/server.js', 'src/cli.js', 'src/core/project-execution-services.js'],
    message: 'AgentRun Resume 只能由宿主组合根调用；Runtime/Handler 不得接入。',
  },
  {
    name: 'agent-run-approval-host-only',
    pattern: /from\s+['"][^'"]*agent-run-approval-service\.js['"]/,
    allow: ['src/server.js', 'src/cli.js', 'src/core/project-execution-services.js'],
    message: 'AgentRun Approval 只能由宿主组合根签发；Runtime/Handler 不得接入。',
  },
  {
    name: 'approval-issuer-boundary',
    pattern: /(?:createExecutionApprovalService|\.issueApply\s*\(|\.issueSave\s*\()/,
    allow: [
      'src/core/execution-approval-service.js',
      'src/core/approval-issuer.js',
      'src/core/agent-tool-service.js',
      'scripts/arch-lint.mjs',
    ],
    message: 'Execution Approval 只能由受信宿主/审批组合根签发；Agent/Runtime 不得直接签发。',
  },
  {
    name: 'browser-no-node-core',
    pattern: /from\s+['"][^'"]*core\/(?:db|indexer|provider|runtime|tool-gateway)\.js['"]/,
    scope: (rel) => rel.startsWith('renderer/') || rel.startsWith('src/web/'),
    allow: [],
    message: '渲染层不能直接引用 Node 内核模块，只能走本地 HTTP API。',
  },
  {
    name: 'state-authority-runs',
    pattern: /UPDATE\s+runs\b/i,
    allow: ['src/core/trace.js', 'src/core/db.js', 'src/core/startup-recovery-service.js'],
    message: 'Run 状态只能由 trace.js（或启动恢复）转换。',
  },
  {
    name: 'state-authority-agent-runs',
    pattern: /UPDATE\s+agent_runs\b/i,
    allow: [
      'src/core/agent-runtime.js',
      'src/core/db.js',
      'src/core/resume-service.js',
      'src/core/multi-agent.js',
      'src/core/agent-run-wait-service.js',
      'src/core/startup-recovery-service.js',
    ],
    message: 'Agent Run 状态只能由 AgentRuntime / Wait 服务（或启动恢复 / 续跑）转换。',
  },
  {
    name: 'write-authority-agent-run-waits',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+agent_run_waits\b/i,
    allow: ['src/core/agent-run-wait-service.js', 'src/core/migrations/project-command-approval.js'],
    message: 'AgentRun Wait 只能由 AgentRunWaitService 写入。',
  },
  {
    name: 'write-authority-agent-run-executions',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+agent_run_executions\b/i,
    allow: ['src/core/agent-run-execution-service.js', 'src/core/migrations/project-command-approval.js'],
    message: 'AgentRun Execution 只能由 AgentRunExecutionService 写入。',
  },
  {
    name: 'write-authority-project-execution-controls',
    pattern: /(?:INSERT\s+(?:OR\s+IGNORE\s+)?INTO|UPDATE)\s+project_execution_controls\b/i,
    allow: ['src/core/execution-control-service.js'],
    message: '项目执行控制只能由 ExecutionControlService 写入。',
  },
  {
    name: 'write-authority-session-cleanup-tasks',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+session_cleanup_tasks\b/i,
    allow: ['src/core/session-lifecycle-service.js'],
    message: 'Session 清理任务只能由 SessionLifecycleService 写入。',
  },
  {
    name: 'write-authority-agent-tool-runs',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+agent_tool_runs\b/i,
    allow: [
      'src/core/agent-tool-service.js',
      'src/core/startup-recovery-service.js',
    ],
    message: 'Agent tool run 投影只能由 AgentToolService（或启动恢复）写入。',
  },
  {
    name: 'write-authority-agent-tool-operations',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+agent_tool_operations\b/i,
    allow: [
      'src/core/agent-tool-service.js',
      'src/core/startup-recovery-service.js',
    ],
    message: 'Agent tool operation 只能由 AgentToolService（或启动恢复）写入。',
  },
  {
    name: 'state-authority-jobs',
    pattern: /UPDATE\s+jobs\b/i,
    allow: [
      'src/server.js', 'src/core/job-service.js', 'src/core/db.js',
      'src/core/startup-recovery-service.js',
    ],
    message: 'Job 状态只能由 JobService / 组合根（或启动恢复）转换。',
  },
  {
    name: 'state-authority-tool-calls',
    pattern: /UPDATE\s+tool_calls\b/i,
    allow: [
      'src/core/tool-gateway.js', 'src/core/db.js',
      'src/core/startup-recovery-service.js',
    ],
    message: 'ToolCall 状态只能由 ToolGateway（或启动恢复）转换。',
  },
  {
    name: 'state-authority-memories',
    pattern: /UPDATE\s+memories\b/i,
    allow: ['src/core/memory-service.js'],
    message: 'Memory 状态只能由 MemoryService 转换。',
  },
  {
    name: 'write-authority-memories',
    pattern: /INSERT\s+INTO\s+memories\b/i,
    allow: ['src/core/memory-service.js', 'src/core/sync-service.js'],
    message: '记忆写入必须经过 MemoryService。',
  },
  {
    name: 'write-authority-runs',
    pattern: /INSERT\s+INTO\s+runs\b/i,
    allow: ['src/core/trace.js', 'src/core/sync-service.js'],
    message: 'Run 写入必须经过 trace.js。',
  },
  {
    name: 'write-authority-agent-runs',
    pattern: /INSERT\s+INTO\s+agent_runs\b/i,
    allow: ['src/core/agent-runtime.js', 'src/core/resume-service.js', 'src/core/multi-agent.js'],
    message: 'Agent Run 写入必须经过 AgentRuntime / 续跑服务。',
  },
  {
    name: 'write-authority-jobs',
    pattern: /INSERT\s+INTO\s+jobs\b/i,
    allow: ['src/server.js', 'src/core/job-service.js', 'src/core/sync-service.js'],
    message: 'Job 写入必须经过 JobService / 组合根。',
  },
  {
    name: 'write-authority-tool-calls',
    pattern: /INSERT\s+INTO\s+tool_calls\b/i,
    allow: ['src/core/tool-gateway.js'],
    message: 'ToolCall 写入必须经过 ToolGateway。',
  },
  {
    name: 'write-authority-bus-events',
    pattern: /INSERT\s+INTO\s+bus_events\b/i,
    allow: ['src/core/message-bus.js'],
    message: '总线事件写入必须经过 MessageBus。',
  },
  {
    name: 'worker-no-db',
    pattern: /(?:openProject\s*\(|node:sqlite|DatabaseSync|from\s+['"][^'"]*core\/db\.js['"])/,
    scope: (rel) => rel === 'src/core/index-worker.js',
    allow: [],
    message: '索引 Worker 只能解析，数据库写入必须回到主进程 DatabaseWriter。',
  },
  {
    name: 'open-project-through-store',
    pattern: /openProject\s*\(/,
    allow: ['src/core/db.js', 'src/core/project-store.js', 'src/cli.js'],
    message: '应用进程必须通过项目级 DatabaseWriter（project-store）打开数据库。',
  },
  {
    name: 'write-authority-ownership',
    pattern: /(?:INSERTs+INTO|UPDATE)s+(?:ownership_leases|ownership_events|transfer_tickets)/i,
    allow: ['src/core/ownership-service.js'],
    message: '所有权 / ticket 只能由 OwnershipService 写入。',
  },
  {
    name: 'write-authority-sync-ops',
    pattern: /(?:INSERT\s+INTO|UPDATE)\s+sync_ops\b/i,
    allow: ['src/core/sync-outbox.js'],
    message: 'sync_ops 只能由 SyncOutbox 写入。',
  },
];

function toPosix(value) {
  return value.split(path.sep).join('/');
}

export function lintSource(relPath, source) {
  const rel = toPosix(relPath);
  const issues = [];
  for (const rule of RULES) {
    if (rule.allow.includes(rel)) continue;
    if (rule.scope && !rule.scope(rel)) continue;
    if (rule.pattern.test(source)) {
      issues.push({ rule: rule.name, file: rel, message: rule.message });
    }
  }
  return issues;
}

function walk(dir, root, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(absolute, root, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!/\.(?:m?js|ts|tsx|jsx)$/.test(entry.name)) continue;
    out.push(absolute);
  }
}

export function lintRepository(root) {
  const files = [];
  for (const dir of SCAN_ROOTS) {
    const absolute = path.join(root, dir);
    try {
      if (statSync(absolute).isDirectory()) walk(absolute, root, files);
    } catch {
      // optional directory
    }
  }
  const issues = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    issues.push(...lintSource(rel, readFileSync(file, 'utf8')));
  }
  return issues;
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(process.argv[2] || process.cwd());
  const issues = lintRepository(root);
  if (!issues.length) {
    console.log('架构边界检查通过。');
    process.exitCode = 0;
  } else {
    for (const issue of issues) {
      console.error(`[${issue.rule}] ${issue.file}: ${issue.message}`);
    }
    process.exitCode = 1;
  }
}
