#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { createAgentRuntime } from './core/agent-runtime.js';
import { createReadOnlyToolRuntime } from './core/tool-runtime.js';
import {
  createProjectBackup,
  restoreProjectBackup,
  verifyProjectBackup,
} from './core/backup-service.js';
import { checkFts5, closeProject, openProject } from './core/db.js';
import { createFileDiscoveryService } from './core/file-discovery.js';
import { checkForUpdate } from './core/update-verifier.js';
import { indexProject, listIndexedFiles } from './core/indexer.js';
import { createKnowledgeService } from './core/knowledge-service.js';
import { createMemoryService } from './core/memory-service.js';
import { createMessageBus } from './core/message-bus.js';
import { createDefaultRouter } from './core/model-router.js';
import { createRoleRegistry } from './core/roles.js';
import { listOllamaModels } from './core/provider.js';
import { createToolGateway } from './core/tool-gateway.js';
import { getTrace, listRuns } from './core/trace.js';
import { exportProject, importProject } from './core/transfer-service.js';

const HELP = `StartNight M0-A — 本地资料问答（索引 → 检索 → 引用 → 验证 → Trace）

用法：
  node src/cli.js index [文件夹] [--json]
  node src/cli.js ask   [文件夹] "问题" [--model qwen3:30b-a3b] [--mock] [--limit 8] [--tools] [--max-steps 12] [--max-tool-calls 20] [--json]
  node src/cli.js runs  [文件夹] [--limit 20]
  node src/cli.js memory list [文件夹] [--all]
  node src/cli.js memory remember [文件夹] "内容" [--type decision] [--key 主题键]
  node src/cli.js memory forget [文件夹] <memoryId>
  node src/cli.js memory export [文件夹]
  node src/cli.js memory import [文件夹] <记忆.jsonl>
  node src/cli.js export [文件夹] [--output 文件] [--no-runs] [--include-sensitive]
  node src/cli.js import [文件夹] <导出文件.json>
  node src/cli.js backup [文件夹] [--output 备份目录]
  node src/cli.js backup-verify <备份目录>
  node src/cli.js restore <备份目录> <目标目录> [--force]
  node src/cli.js update-verify <manifest.json> [安装包.exe] [--thumbprint 指纹] [--current 0.1.0] [--json]
  node src/cli.js doctor

说明：
  - 默认文件夹是当前目录；索引存放在 <文件夹>/.startnight/startnight.db。
  - 首次 ask 时如果索引为空，会自动先索引。
  - --mock 使用离线确定性模型，只引用证据，不需要 Ollama。
  - --tools 启用 M5.3-A 只读工具循环；需要支持原生工具调用的 Provider，--mock 不支持。
  - 默认连接 http://127.0.0.1:11434，模型 qwen3:30b-a3b。
  - memory remember 默认直接启用（active）；敏感信息会被拒绝。
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') flags.json = true;
    else if (arg === '--mock') flags.mock = true;
    else if (arg === '--all') flags.all = true;
    else if (arg === '--model') flags.model = argv[++i];
    else if (arg === '--provider') flags.provider = argv[++i];
    else if (arg === '--type') flags.type = argv[++i];
    else if (arg === '--role') flags.role = argv[++i];
    else if (arg === '--key') flags.key = argv[++i];
    else if (arg === '--output') flags.output = argv[++i];
    else if (arg === '--no-runs') flags.noRuns = true;
    else if (arg === '--include-sensitive') flags.includeSensitive = true;
    else if (arg === '--force') flags.force = true;
    else if (arg === '--thumbprint') flags.thumbprint = argv[++i];
    else if (arg === '--current') flags.current = argv[++i];
    else if (arg === '--limit') flags.limit = Number(argv[++i]);
    else if (arg === '--tools') flags.tools = true;
    else if (arg === '--max-steps') flags.maxSteps = Number(argv[++i]);
    else if (arg === '--max-tool-calls') flags.maxToolCalls = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else positionals.push(arg);
  }
  return { positionals, flags };
}

function resolveRoot(input) {
  return path.resolve(input || process.cwd());
}

function readProjectRules(root) {
  const rulesPath = path.join(root, '.startnight', 'rules.md');
  if (!existsSync(rulesPath)) return '';
  try {
    return readFileSync(rulesPath, 'utf8');
  } catch {
    return '';
  }
}

function printIndexStats(stats) {
  console.log(
    `索引完成：${stats.files} 个文件，${stats.chunks} 个片段；`
    + `新索引 ${stats.indexed}，跳过 ${stats.skipped}，移除 ${stats.removed}，`
    + `错误 ${stats.errors}，用时 ${(stats.durationMs / 1000).toFixed(1)}s`,
  );
  for (const detail of stats.errorDetails.slice(0, 10)) {
    console.error(`  ! ${detail.file}: ${detail.error}`);
  }
}

async function ensureIndexed({ db, projectId, root }) {
  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    WHERE f.project_id = ?
  `).get(projectId);
  if (row.count > 0) return null;
  console.log('索引为空，先建立索引…');
  const stats = await indexProject({ db, projectId, root });
  printIndexStats(stats);
  return stats;
}

async function commandIndex(positionals, flags) {
  const root = resolveRoot(positionals[0]);
  const project = openProject(root);
  try {
    const stats = await indexProject({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (flags.json) {
      console.log(JSON.stringify(stats, null, 2));
    } else {
      printIndexStats(stats);
      const files = listIndexedFiles(project.db, project.projectId);
      const ready = files.filter((file) => file.index_status === 'ready');
      console.log(`可检索文件：${ready.length}/${files.length}`);
    }
    return stats.errors > 0 ? 1 : 0;
  } finally {
    closeProject(project);
  }
}

async function commandAsk(positionals, flags) {
  const root = resolveRoot(positionals[0]);
  const question = positionals.slice(1).join(' ').trim();
  if (!question) {
    console.error('缺少问题。示例：node src/cli.js ask . "支付回调怎么验签？"');
    return 2;
  }
  if (flags.tools && flags.mock) {
    console.error('--tools 需要支持原生工具调用的 Provider；--mock 不支持工具调用。');
    return 2;
  }

  const project = openProject(root);
  try {
    await ensureIndexed({ db: project.db, projectId: project.projectId, root });

    const providerName = flags.mock ? 'mock' : (flags.provider || 'ollama');
    const router = createDefaultRouter();
    let route;
    try {
      route = router.route({ task: 'chat', provider: providerName, model: flags.model });
    } catch (err) {
      console.error(err.message);
      return 2;
    }
    const { client: provider, model } = router.create(route);
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const memoryService = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const toolRuntime = flags.tools
      ? createReadOnlyToolRuntime({
        db: project.db,
        projectId: project.projectId,
        root,
        knowledge,
        fileDiscovery,
      }).runtime
      : null;
    const agent = createAgentRuntime({
      db: project.db,
      projectId: project.projectId,
      knowledge,
      fileDiscovery,
      memoryService,
      toolRuntime,
      messageBus: createMessageBus({
        db: project.db,
        projectId: project.projectId,
      }),
    });

    const role = flags.role || 'query';
    try {
      createRoleRegistry().get(role);
    } catch (err) {
      console.error(err.message);
      return 2;
    }

    const result = await agent.run({
      question,
      provider,
      model,
      limit: Number.isFinite(flags.limit) ? flags.limit : 8,
      systemRules: readProjectRules(root),
      role,
      scopeLabel: `项目 ${path.basename(root)}`,
      useTools: Boolean(flags.tools),
      toolBudget: flags.tools
        ? {
          maxSteps: Number.isFinite(flags.maxSteps) ? flags.maxSteps : 12,
          maxToolCalls: Number.isFinite(flags.maxToolCalls) ? flags.maxToolCalls : 20,
        }
        : null,
    });

    const traceId = result.runId ?? result.agentRunId ?? null;
    if (flags.json) {
      console.log(JSON.stringify({
        runId: traceId,
        question,
        model,
        answer: result.answer,
        agentStatus: result.agentStatus ?? null,
        terminationReason: result.terminationReason ?? null,
        error: result.error ?? null,
        used: result.used ?? null,
        toolResults: flags.tools
          ? result.toolResults.map((item) => ({
            callId: item.callId,
            tool: item.tool,
            status: item.status,
          }))
          : undefined,
        verification: result.verification,
        citations: result.citations,
        evidence: result.evidence,
        usage: result.usage,
      }, null, 2));
      return flags.tools
        ? (result.agentStatus === 'failed' ? 1 : 0)
        : (result.verification.status === 'failed' ? 1 : 0);
    }

    console.log('');
    console.log(`模型：${model}`);
    if (flags.tools) {
      console.log(`状态：${result.agentStatus}（${result.terminationReason}）`);
      console.log(`步数：${result.used.steps}，工具调用：${result.used.toolCalls}`);
      if (result.error?.message) console.log(`错误：${result.error.message}`);
    } else {
      console.log(`验证：${result.verification.status} — ${result.verification.reasons.join(' ')}`);
    }
    console.log('');
    console.log(result.answer);
    if (!flags.tools && result.citations.length) {
      console.log('');
      console.log('引用：');
      result.citations.forEach((citation, index) => {
        const mark = citation.supported ? '✓' : '✗';
        console.log(`  ${index + 1}. ${mark} [${citation.file}:${citation.locator}] ${citation.quote ?? ''}`);
        if (!citation.supported && citation.reason) console.log(`     ${citation.reason}`);
      });
    }
    console.log('');
    console.log(`Trace：${traceId}`);
    return flags.tools
      ? (result.agentStatus === 'failed' ? 1 : 0)
      : (result.verification.status === 'failed' ? 1 : 0);
  } finally {
    closeProject(project);
  }
}

async function commandRuns(positionals, flags) {
  const root = resolveRoot(positionals[0]);
  const project = openProject(root);
  try {
    const limit = Number.isFinite(flags.limit) ? flags.limit : 20;
    const runs = listRuns(project.db, project.projectId, limit);
    if (!runs.length) {
      console.log('还没有运行记录。');
      return 0;
    }
    for (const run of runs) {
      const when = new Date(run.started_at).toISOString().replace('T', ' ').slice(0, 19);
      console.log(`${run.id}  ${when}  ${run.status.padEnd(9)}  ${run.question}`);
    }
    return 0;
  } finally {
    closeProject(project);
  }
}

async function commandTrace(positionals) {
  const runId = positionals[0];
  const root = resolveRoot(positionals[1]);
  if (!runId) {
    console.error('用法：node src/cli.js trace <runId> [文件夹]');
    return 2;
  }
  const project = openProject(root);
  try {
    const trace = getTrace(project.db, runId);
    if (!trace) {
      console.error(`找不到 run：${runId}`);
      return 1;
    }
    console.log(JSON.stringify(trace, null, 2));
    return 0;
  } finally {
    closeProject(project);
  }
}

async function commandMemory(positionals, flags) {
  const action = positionals.shift() || 'list';
  const root = resolveRoot(positionals[0]);
  const project = openProject(root);
  try {
    const memory = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });

    if (action === 'list') {
      const memories = memory.list({
        status: flags.all ? 'all' : 'active',
        limit: Number.isFinite(flags.limit) ? flags.limit : 100,
      });
      if (!memories.length) {
        console.log(flags.all ? '还没有记忆。' : '没有 active 记忆；用 --all 查看全部。');
        return 0;
      }
      for (const item of memories) {
        console.log(`${item.id}  [${item.status}/${item.type}]  ${item.content}`);
      }
      return 0;
    }

    if (action === 'remember') {
      const content = positionals.slice(1).join(' ').trim();
      if (!content) {
        console.error('用法：node src/cli.js memory remember [文件夹] "内容"');
        return 2;
      }
      const proposed = memory.propose({
        content,
        type: flags.type || 'fact',
        memKey: flags.key,
        sourceType: 'user_explicit',
      });
      const active = memory.activate(proposed.memory.id, {
        supersedeExisting: true,
      });
      console.log(`已记住：${active.id}`);
      if (proposed.conflict) console.log(`检测到冲突，已替换同主题的旧记忆。`);
      return 0;
    }

    if (action === 'forget') {
      const id = positionals[1];
      if (!id) {
        console.error('用法：node src/cli.js memory forget [文件夹] <memoryId>');
        return 2;
      }
      memory.forget(id);
      console.log(`已归档：${id}`);
      return 0;
    }

    if (action === 'export') {
      console.log(memory.exportJsonl());
      return 0;
    }

    if (action === 'import') {
      const file = positionals[1];
      if (!file) {
        console.error('用法：node src/cli.js memory import [文件夹] <记忆.jsonl>');
        return 2;
      }
      const result = memory.importJsonl(readFileSync(resolveRoot(file), 'utf8'));
      console.log(`导入 ${result.imported} 条，跳过重复 ${result.duplicates} 条，拒绝 ${result.rejected} 条。`);
      return 0;
    }

    console.error(`未知 memory 操作：${action}`);
    return 2;
  } catch (err) {
    console.error(err.message);
    return 2;
  } finally {
    closeProject(project);
  }
}

async function commandExport(positionals, flags) {
  const root = resolveRoot(positionals[0]);
  const project = openProject(root);
  try {
    const data = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: !flags.noRuns,
      includeSensitive: Boolean(flags.includeSensitive),
    });
    const body = `${JSON.stringify(data, null, 2)}\n`;
    if (flags.output) {
      writeFileSync(path.resolve(flags.output), body, 'utf8');
      console.log(`已导出：${path.resolve(flags.output)}`);
      console.log(`规则 ${data.rules ? '有' : '无'} · 记忆 ${data.memories.length} 条 · Run ${data.runs.length} 条 · 文档 ${data.documents.length} 个`);
    } else {
      process.stdout.write(body);
    }
    return 0;
  } finally {
    closeProject(project);
  }
}

async function commandImport(positionals) {
  const root = resolveRoot(positionals[0]);
  const file = positionals[1];
  if (!file) {
    console.error('用法：node src/cli.js import [文件夹] <导出文件.json>');
    return 2;
  }
  let packageData;
  try {
    packageData = JSON.parse(readFileSync(path.resolve(file), 'utf8'));
  } catch (err) {
    console.error(`读取导入包失败：${err.message}`);
    return 2;
  }

  const project = openProject(root);
  try {
    const result = importProject({
      db: project.db,
      projectId: project.projectId,
      root,
      packageData,
    });
    console.log(`导入完成：规则 ${result.rulesWritten ? '已写入' : '未变'}；记忆 ${result.memoriesImported} 条（重复 ${result.memoriesDuplicate}，冲突 ${result.memoriesConflict}，拒绝 ${result.memoriesRejected}，启用 ${result.memoriesActivated}）`);
    console.log(`Run ${result.runsSkipped} 条未导入（索引与会话按需重建）；文档清单 ${result.documentsSeen} 个。`);
    return 0;
  } catch (err) {
    console.error(`导入失败：${err.message}`);
    return 2;
  } finally {
    closeProject(project);
  }
}

async function commandDoctor() {
  console.log(`Node：${process.version}`);
  try {
    checkFts5();
    console.log('SQLite / FTS5：OK');
  } catch (err) {
    console.log(`SQLite / FTS5：不可用 — ${err.message}`);
  }

  try {
    const models = await listOllamaModels();
    console.log(`Ollama：OK，${models.length} 个模型`);
    for (const model of models.slice(0, 10)) console.log(`  - ${model}`);
  } catch (err) {
    console.log(`Ollama：不可用 — ${err.message}`);
  }
  return 0;
}

async function commandBackup(positionals, flags) {
  const root = resolveRoot(positionals[0]);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = path.resolve(
    flags.output
      || `StartNight Backups/${path.basename(root)}-${stamp}`,
  );
  const project = openProject(root);
  try {
    const result = createProjectBackup({
      db: project.db,
      projectId: project.projectId,
      root,
      outputDir,
    });
    console.log(`备份完成：${result.outputDir}`);
    console.log(`数据库计数：${JSON.stringify(result.manifest.counts)}`);
    console.log(`校验：${result.verified ? '通过' : '未通过'}`);
    console.log('说明：源文件、Provider 密钥与外部个人集合根目录不会写入备份。');
    return 0;
  } finally {
    closeProject(project);
  }
}

async function commandBackupVerify(positionals) {
  if (!positionals[0]) {
    console.error('缺少备份目录。示例：node src/cli.js backup-verify "StartNight Backups/my-project-..."');
    return 2;
  }
  const result = verifyProjectBackup({ backupDir: path.resolve(positionals[0]) });
  console.log(`备份有效：${result.manifest.project.name}`);
  console.log(`Schema：${result.manifest.appSchemaVersion}；数据库 ${result.dbBytes} 字节`);
  console.log(`数据库计数：${JSON.stringify(result.inspected.counts)}`);
  return 0;
}

async function commandRestore(positionals, flags) {
  const [backupDir, targetRoot] = positionals;
  if (!backupDir || !targetRoot) {
    console.error('用法：node src/cli.js restore <备份目录> <目标目录> [--force]');
    return 2;
  }
  const result = restoreProjectBackup({
    backupDir: path.resolve(backupDir),
    targetRoot: path.resolve(targetRoot),
    force: flags.force === true,
  });
  console.log(`恢复完成：${result.targetRoot}`);
  console.log(`项目：${result.projectId}`);
  console.log(`数据库计数：${JSON.stringify(result.counts)}`);
  console.log('源文件未包含在备份中；请重新索引或同步缺失文件。');
  return 0;
}

function currentAppVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.1.0';
  }
}

async function commandUpdateVerify(positionals, flags) {
  const [manifestFile, artifactFile] = positionals;
  if (!manifestFile) {
    console.error('用法：node src/cli.js update-verify <manifest.json> [安装包.exe] [--thumbprint 指纹]');
    return 2;
  }
  const thumbprints = flags.thumbprint
    ? [flags.thumbprint]
    : String(process.env.STARTNIGHT_UPDATE_THUMBPRINT || '').split(',').filter(Boolean);
  const result = checkForUpdate({
    manifestFile: path.resolve(manifestFile),
    artifactFile: artifactFile ? path.resolve(artifactFile) : null,
    currentVersion: flags.current || currentAppVersion(),
    trustedThumbprints: thumbprints,
  });
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (!result.updateAvailable) {
    console.log(`已是最新版本：${result.currentVersion}（manifest ${result.latestVersion}）`);
    return 0;
  }
  console.log(`发现新版本：${result.currentVersion} → ${result.latestVersion}`);
  console.log(`安装包：${result.installer.name} · ${result.installer.bytes} 字节`);
  console.log(`SHA-256：${result.installer.sha256}`);
  if (result.verified) {
    console.log(`校验通过：发布者指纹 ${result.verified.thumbprint}`);
  } else {
    console.log('尚未校验安装包；提供安装包路径与受信任指纹后才会执行签名校验。');
  }
  return 0;
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = positionals.shift();
  if (!command || command === 'help' || flags.help) {
    console.log(HELP);
    return 0;
  }
  switch (command) {
    case 'index': return commandIndex(positionals, flags);
    case 'ask': return commandAsk(positionals, flags);
    case 'runs': return commandRuns(positionals, flags);
    case 'memory': return commandMemory(positionals, flags);
    case 'export': return commandExport(positionals, flags);
    case 'import': return commandImport(positionals);
    case 'backup': return commandBackup(positionals, flags);
    case 'backup-verify': return commandBackupVerify(positionals);
    case 'restore': return commandRestore(positionals, flags);
    case 'update-verify': return commandUpdateVerify(positionals, flags);
    case 'trace': return commandTrace(positionals);
    case 'doctor': return commandDoctor();
    default:
      console.error(`未知命令：${command}\n`);
      console.log(HELP);
      return 2;
  }
}

main()
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((err) => {
    console.error(`\n出错了：${err.message}`);
    if (process.env.STARTNIGHT_DEBUG) console.error(err.stack);
    process.exitCode = 1;
  });
