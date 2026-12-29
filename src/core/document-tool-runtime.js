/**
 * M5.3-B B1.3 composition root: read-only workspace tools + document.open.
 *
 * Only registered tools are executable. B1.3 registers no proposal/apply/save
 * handler; later batches extend this factory deliberately.
 */

import { createDocumentService } from './document-service.js';
import { createEditService } from './edit-service.js';
import { createApprovalIssuer } from './approval-issuer.js';
import { createReviewAcceptanceService } from './review-acceptance-service.js';
import { createDocumentHandlers } from './tool-handlers/document.js';
import { createReadOnlyHandlers } from './tool-handlers/index.js';
import { DOCUMENT_TOOL_DEFINITIONS } from './tool-catalog-document.js';
import { READ_ONLY_TOOL_DEFINITIONS, READ_ONLY_TOOL_NAMES } from './tool-catalog.js';
import { createToolRegistry } from './tool-registry.js';
import { ToolRuntime, toolArgsHash } from './tool-runtime.js';
import { createHash } from 'node:crypto';
import { redactSecrets } from './secrets.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createResultVerifier } from './result-verifier.js';
import { createToolGateway, resolveWorkspacePath } from './tool-gateway.js';
import { readCsvFile } from './tools/csv-adapter.js';
import { CSV_TOOL_DEFINITIONS } from './tool-catalog-csv.js';
import { readExcelRange } from './tools/excel-adapter.js';
import { OFFICE_TOOL_DEFINITIONS } from './tool-catalog-office.js';
import { PROJECT_TOOL_DEFINITIONS } from './tool-catalog-project.js';
import { readDocxSections } from './tools/word-adapter.js';
import { readPptxSlides } from './tools/pptx-read-adapter.js';
import { runProjectCommand } from './project-command-runner.js';
import { assertSafeProjectFilePath, updateProjectFileOnDisk, updateProjectFilesOnDisk } from './project-file-update.js';
import { inspectProject } from './project-inspector.js';

export const DOCUMENT_SESSION_TOOL_NAMES = Object.freeze([
  ...READ_ONLY_TOOL_NAMES,
  'document.open',
  'document.propose_edit',
  'document.get_proposal',
]);

const REGISTERED_DOCUMENT_TOOLS = Object.freeze([
  'document.open',
  'document.propose_edit',
  'document.get_proposal',
]);

const WRITE_DOCUMENT_TOOLS = Object.freeze(['document.apply_edit', 'document.save']);
export async function createProjectFileOnDisk({ path: relativePath, content }, { workspaceRoot } = {}) {
  if (typeof content !== 'string') {
    const error = new Error('新文件内容必须是 UTF-8 文本。');
    error.code = 'UNSUPPORTED_CONTENT';
    throw error;
  }
  const sizeBytes = Buffer.byteLength(content, 'utf8');
  if (sizeBytes > 512 * 1024) {
    const error = new Error('新文件不能超过 512 KiB。');
    error.code = 'FILE_TOO_LARGE';
    throw error;
  }
  const absolutePath = resolveWorkspacePath(workspaceRoot, relativePath);
  const rootReal = await fs.realpath(workspaceRoot);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  const parentReal = await fs.realpath(path.dirname(absolutePath));
  const parentRelative = path.relative(rootReal, parentReal);
  if (parentRelative.startsWith('..') || path.isAbsolute(parentRelative)) {
    const error = new Error('新文件父目录超出当前项目范围。');
    error.code = 'PATH_OUTSIDE_WORKSPACE';
    throw error;
  }
  let handle;
  let opened = false;
  try {
    handle = await fs.open(absolutePath, 'wx');
    opened = true;
    await handle.writeFile(content, 'utf8');
    await handle.close();
    handle = null;
  } catch (cause) {
    if (opened) await fs.unlink(absolutePath).catch(() => {});
    if (cause?.code === 'EEXIST') {
      const error = new Error('目标文件已经存在，不能覆盖。');
      error.code = 'FILE_EXISTS';
      throw error;
    }
    throw cause;
  } finally {
    await handle?.close();
  }
  return {
    path: relativePath,
    sizeBytes,
    contentHash: createHash('sha256').update(content, 'utf8').digest('hex'),
  };
}

export function summarizeFileCreate(args = {}) {
  assertSafeProjectFilePath(args.path);
  const content = String(args.content ?? '');
  const preview = redactSecrets(content);
  if (Buffer.byteLength(content, 'utf8') > 16 * 1024) {
    const error = new Error('新文件内容超过 16 KiB 的完整审批预览上限，请拆分创建步骤。');
    error.code = 'APPROVAL_PREVIEW_TOO_LARGE';
    throw error;
  }
  return '创建文件：' + String(args.path) + ' (' + Buffer.byteLength(content, 'utf8')
    + ' bytes)\n\n' + preview;
}

function buildUnifiedTextDiff(filePath, beforeText, afterText) {
  const oldSource = String(beforeText);
  const newSource = String(afterText);
  if (oldSource === newSource) return '（文件内容没有变化）';
  const maxSourceChars = 128 * 1024;
  const maxLines = 2000;
  const sourceTruncated = oldSource.length > maxSourceChars || newSource.length > maxSourceChars;
  const oldLines = oldSource.slice(0, maxSourceChars).split(/\r?\n/, maxLines);
  const newLines = newSource.slice(0, maxSourceChars).split(/\r?\n/, maxLines);
  const lineTruncated = oldLines.length === maxLines || newLines.length === maxLines;
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1;
  if (prefix === oldLines.length && prefix === newLines.length && !sourceTruncated && !lineTruncated) {
    return '（文件内容没有变化）';
  }
  const oldChangeEnd = oldLines.length - suffix;
  const newChangeEnd = newLines.length - suffix;
  const contextStart = Math.max(0, prefix - 3);
  const oldContextEnd = Math.min(oldLines.length, oldChangeEnd + 3);
  const newContextEnd = Math.min(newLines.length, newChangeEnd + 3);
  const maxChangedLines = 80;
  const removed = oldLines.slice(prefix, oldChangeEnd);
  const added = newLines.slice(prefix, newChangeEnd);
  const lines = [
    '--- a/' + String(filePath),
    '+++ b/' + String(filePath),
    '@@ -' + (contextStart + 1) + ',' + (oldContextEnd - contextStart)
      + ' +' + (contextStart + 1) + ',' + (newContextEnd - contextStart) + ' @@',
    ...oldLines.slice(contextStart, prefix).map((line) => ' ' + line),
    ...removed.slice(0, maxChangedLines).map((line) => '-' + line),
    ...added.slice(0, maxChangedLines).map((line) => '+' + line),
    ...oldLines.slice(oldChangeEnd, oldContextEnd).map((line) => ' ' + line),
  ];
  if (removed.length > maxChangedLines) lines.push('-…（删除行已截断）');
  if (added.length > maxChangedLines) lines.push('+…（新增行已截断）');
  if (sourceTruncated || lineTruncated) lines.push('…（Diff 预览达到安全上限，后续内容未展开）');
  return lines.join('\n');
}

export async function summarizeFileUpdate(args = {}, workspaceRoot) {
  assertSafeProjectFilePath(args.path);
  const content = String(args.content ?? '');
  let previousContent = '';
  let previousAvailable = false;
  try {
    const absolutePath = resolveWorkspacePath(workspaceRoot, args.path);
    const rootReal = await fs.realpath(workspaceRoot);
    const fileInfo = await fs.lstat(absolutePath);
    const fileReal = await fs.realpath(absolutePath);
    const relative = path.relative(rootReal, fileReal);
    if (fileInfo.isFile() && !fileInfo.isSymbolicLink()
      && fileInfo.size <= 2 * 1024 * 1024
      && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      const previousBytes = await fs.readFile(absolutePath);
      previousContent = previousBytes.toString('utf8');
      if (!Buffer.from(previousContent, 'utf8').equals(previousBytes)) {
        const error = new Error('原文件不是 UTF-8 文本，不能生成可靠的 Diff 审批预览。');
        error.code = 'UNSUPPORTED_ENCODING';
        throw error;
      }
      const expectedHash = String(args.expectedContentHash ?? '').replace(/^sha256:/i, '').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
        const error = new Error('修改现有文件必须提供读取时获得的 SHA-256。');
        error.code = 'EXPECTED_HASH_REQUIRED';
        throw error;
      }
      const actualHash = createHash('sha256').update(previousBytes).digest('hex');
      if (actualHash !== expectedHash) {
        const error = new Error('文件自 Agent 读取后已发生变化，请重新读取并生成修改。');
        error.code = 'FILE_CHANGED';
        throw error;
      }
      previousAvailable = true;
    }
  } catch (error) {
    if (['UNSUPPORTED_ENCODING', 'EXPECTED_HASH_REQUIRED', 'FILE_CHANGED'].includes(error?.code)) throw error;
    previousAvailable = false;
  }
  if (!previousAvailable) {
    const error = new Error('无法读取原文件，不能提供完整 Diff 审批预览。');
    error.code = 'APPROVAL_PREVIEW_UNAVAILABLE';
    throw error;
  }
  const diff = buildUnifiedTextDiff(args.path, previousContent, content);
  if (/截断|安全上限/.test(diff)) {
    const error = new Error('Diff 预览无法完整展示本次修改；请缩小单次变更范围后重试。');
    error.code = 'APPROVAL_PREVIEW_TRUNCATED';
    throw error;
  }
  const rawSummary = '修改文件：' + String(args.path ?? '') + ' · ' + Buffer.byteLength(content, 'utf8')
    + ' bytes · expected sha256=' + String(args.expectedContentHash ?? '') + '\n\n' + diff;
  if (Buffer.byteLength(rawSummary, 'utf8') > 16 * 1024) {
    const error = new Error('单文件 Diff 超过 16 KiB 的完整审批预览上限，请拆分变更。');
    error.code = 'APPROVAL_PREVIEW_TOO_LARGE';
    throw error;
  }
  return redactSecrets(rawSummary);
}

export async function summarizeFileUpdates(args = {}, workspaceRoot) {
  const files = Array.isArray(args.files) ? args.files : [];
  const summaries = await Promise.all(files.slice(0, 20).map((item) => summarizeFileUpdate(item, workspaceRoot)));
  const summary = '批量修改文件（' + files.length + ' 个）\n\n' + summaries.join('\n\n');
  if (Buffer.byteLength(summary, 'utf8') > 64 * 1024) {
    const error = new Error('批量 Diff 超过 64 KiB 的完整审批预览上限，请拆分文件批次。');
    error.code = 'APPROVAL_PREVIEW_TOO_LARGE';
    throw error;
  }
  return summary;
}

function consumeExecutionApproval(approvals, tool, args, context) {
  if (context.userInitiated === true) return;
  if (!approvals || !context.approvalGrant || !context.approvalToken) {
    const error = new Error('项目操作需要有效的宿主 ApprovalGrant。');
    error.code = 'APPROVAL_GRANT_REQUIRED';
    throw error;
  }
  approvals.consume({
    approvalId: context.approvalGrant.approvalId,
    token: context.approvalToken,
    kind: 'exec',
    toolName: tool,
    contentHash: toolArgsHash(args),
    identity: context.identity,
    deviceId: context.deviceId,
    callId: context.approvalGrant.modelCallId,
  });
}

export function summarizeProjectCommand(args = {}) {
  const values = [String(args.command ?? ''), ...(Array.isArray(args.args) ? args.args.map(String) : [])];
  let maskNext = false;
  const safe = values.map((value) => {
    if (maskNext) {
      maskNext = false;
      return '***';
    }
    if (/^--?(?:token|password|passwd|secret|api[-_]?key|access[-_]?key|authorization)$/i.test(value)) {
      maskNext = true;
      return value;
    }
    return value
      .replace(/^(--?(?:token|password|passwd|secret|api[-_]?key|access[-_]?key|authorization)=).*/i, '$1***')
      .replace(/((?:token|password|passwd|secret|api[-_]?key|access[-_]?key|authorization)=)[^\s]+/ig, '$1***')
      .replace(/(authorization:\s*bearer\s+)\S+/ig, '$1***')
      .replace(/(^|[^\w])([A-Z_]*(?:TOKEN|PASSWORD|SECRET|API_KEY)=)[^\s]+/ig, '$1$2***');
  });
  return (safe.join(' ') + ' · cwd=' + String(args.cwd ?? '.')).slice(0, 1200);
}

const VERIFY_DOCUMENT_TOOLS = Object.freeze(['document.verify_edit']);

export function createDocumentToolRuntime({
  db,
  projectId,
  root,
  documentService = null,
  editService = null,
  reviewAcceptanceService = null,
  knowledge = null,
  fileDiscovery = null,
  approvalGate = null,
  enableWriteTools = false,
  approvalService = null,
  toolGateway = null,
  executionControl = null,
  sessionLifecycle = null,
  enableSaveTool = true,
  identity = 'local-user',
  deviceId = null,
} = {}) {
  const docs = documentService ?? createDocumentService({ db, projectId, root });
  const edit = editService ?? createEditService({
    db,
    projectId,
    root,
    documentService: docs,
    sessionLifecycle,
  });
  if (editService && sessionLifecycle) edit.sessionLifecycle = sessionLifecycle;
  const reviews = reviewAcceptanceService ?? createReviewAcceptanceService({
    db,
    projectId,
    editService: edit,
  });
  const approvalIssuer = enableWriteTools && !approvalService
    ? createApprovalIssuer({ db, projectId, reviewAcceptanceService: reviews })
    : null;
  const approvals = enableWriteTools
    ? (approvalService ?? approvalIssuer.service)
    : null;
  const gateway = enableWriteTools
    ? (toolGateway ?? createToolGateway({
      db, projectId, root, allowedTools: [], identity, deviceId,
    }))
    : null;
  if (enableWriteTools) {
    edit.approvalService = approvals;
    edit.toolGateway = gateway;
    if (executionControl && typeof approvals.bindExecutionControl === 'function') {
      approvals.bindExecutionControl(executionControl);
    }
  }
  const resultVerifier = enableWriteTools
    ? createResultVerifier({ db, projectId, root, editService: edit })
    : null;
  const writeGate = approvalGate ?? (enableWriteTools
    ? async ({ tool, args }) => (tool === 'document.apply_edit'
      ? { kind: 'apply', proposalId: args.proposalId }
      : ['project.command', 'project.file_create', 'project.file_update', 'project.files_update'].includes(tool)
        ? {
          kind: 'exec',
          commandHash: toolArgsHash(args),
          commandSummary: tool === 'project.command' ? summarizeProjectCommand(args)
            : tool === 'project.file_create' ? summarizeFileCreate(args)
            : tool === 'project.files_update' ? await summarizeFileUpdates(args, root) : await summarizeFileUpdate(args, root),
        }
        : { kind: 'save', transactionId: args.transactionId })
    : null);
  const handlers = {
    ...createReadOnlyHandlers({ db, projectId, root, knowledge, fileDiscovery }),
    ...createDocumentHandlers({
      documentService: docs,
      editService: edit,
      reviewAcceptanceService: reviews,
    }),
    'csv.read': async (args, context) => ({
      content: await readCsvFile(args, { workspaceRoot: root, signal: context.signal }),
    }),
    'table.read_range': async (args, context) => ({
      content: await readExcelRange(args, { workspaceRoot: root, signal: context.signal }),
    }),
    'doc.read_sections': async (args, context) => ({
      content: await readDocxSections(args, { workspaceRoot: root, signal: context.signal }),
    }),
    'ppt.read_slides': async (args, context) => ({
      content: await readPptxSlides(args, { workspaceRoot: root, signal: context.signal }),
    }),
    'project.inspect': async () => ({ content: await inspectProject(root) }),
    'project.command': async (args, context) => {
      consumeExecutionApproval(approvals, 'project.command', args, context);
      return { content: await runProjectCommand({ ...args, root, signal: context.signal }) };
    },
    'project.file_create': async (args, context) => {
      consumeExecutionApproval(approvals, 'project.file_create', args, context);
      const created = await createProjectFileOnDisk(args, { workspaceRoot: root });
      return { content: { success: true, created: true, ...created } };
    },
    'project.files_update': async (args, context) => {
      consumeExecutionApproval(approvals, 'project.files_update', args, context);
      const updated = await updateProjectFilesOnDisk(args, { workspaceRoot: root, signal: context.signal });
      return { content: updated };
    },
    'project.file_update': async (args, context) => {
      consumeExecutionApproval(approvals, 'project.file_update', args, context);
      const updated = await updateProjectFileOnDisk(args, { workspaceRoot: root });
      return { content: { success: true, ...updated } };
    },
  };
  const writeTools = enableSaveTool
    ? [...WRITE_DOCUMENT_TOOLS]
    : WRITE_DOCUMENT_TOOLS.filter((name) => name !== 'document.save');
  const registry = createToolRegistry();
  for (const name of READ_ONLY_TOOL_NAMES) {
    registry.register(READ_ONLY_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.register(CSV_TOOL_DEFINITIONS['csv.read'], { handler: handlers['csv.read'] });
  registry.register(OFFICE_TOOL_DEFINITIONS['table.read_range'], { handler: handlers['table.read_range'] });
  registry.register(OFFICE_TOOL_DEFINITIONS['doc.read_sections'], { handler: handlers['doc.read_sections'] });
  registry.register(OFFICE_TOOL_DEFINITIONS['ppt.read_slides'], { handler: handlers['ppt.read_slides'] });
  registry.register(PROJECT_TOOL_DEFINITIONS['project.inspect'], { handler: handlers['project.inspect'] });
  registry.register(PROJECT_TOOL_DEFINITIONS['project.file_create'], { handler: handlers['project.file_create'] });
  registry.register(PROJECT_TOOL_DEFINITIONS['project.file_update'], { handler: handlers['project.file_update'] });
  registry.register(PROJECT_TOOL_DEFINITIONS['project.files_update'], { handler: handlers['project.files_update'] });
  registry.register(PROJECT_TOOL_DEFINITIONS['project.command'], { handler: handlers['project.command'] });
  const documentTools = enableWriteTools
    ? [...REGISTERED_DOCUMENT_TOOLS, ...writeTools, ...VERIFY_DOCUMENT_TOOLS]
    : [...REGISTERED_DOCUMENT_TOOLS];
  for (const name of documentTools) {
    registry.register(DOCUMENT_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.assertComplete();
  const allowedTools = enableWriteTools
    ? [...DOCUMENT_SESSION_TOOL_NAMES, 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides', 'project.inspect', 'project.command', 'project.file_create', 'project.file_update', 'project.files_update', ...writeTools, ...VERIFY_DOCUMENT_TOOLS]
    : [...DOCUMENT_SESSION_TOOL_NAMES, 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides', 'project.inspect'];

  const runtime = new ToolRuntime({
    db,
    projectId,
    root,
    registry,
    gateway,
    identity,
    deviceId,
    allowedTools,
    allowWrite: true,
    approvalGate: writeGate,
    resultVerifier,
    contextDefaults: {
      capabilities: [
        'workspace.read',
        'workspace.search',
        'project.metadata',
        'project.execute',
        'document.read',
        'document.propose',
        ...(enableWriteTools
          ? [
            'document.apply',
            'document.verify',
            ...(enableSaveTool ? ['document.save'] : []),
          ]
          : []),
      ],
      scopes: [{ type: 'project', id: projectId }],
    },
  });
  return {
    runtime,
    registry,
    documentService: docs,
    editService: edit,
    reviewAcceptanceService: reviews,
    approvalService: approvals,
    approvalIssuer,
    toolGateway: gateway,
    resultVerifier,
  };
}
