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
import { createResultVerifier } from './result-verifier.js';
import { createToolGateway } from './tool-gateway.js';
import { readCsvFile } from './tools/csv-adapter.js';
import { CSV_TOOL_DEFINITIONS } from './tool-catalog-csv.js';
import { readExcelRange } from './tools/excel-adapter.js';
import { OFFICE_TOOL_DEFINITIONS } from './tool-catalog-office.js';
import { readDocxSections } from './tools/word-adapter.js';
import { readPptxSlides } from './tools/pptx-read-adapter.js';
import { PROJECT_TOOL_DEFINITIONS } from './tool-catalog-project.js';
import { runProjectCommand } from './project-command-runner.js';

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
      : tool === 'project.command'
        ? {
          kind: 'exec',
          commandHash: toolArgsHash(args),
          commandSummary: summarizeProjectCommand(args),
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
    'project.command': async (args, context) => {
      if (context.userInitiated !== true) {
        if (!approvals || !context.approvalGrant || !context.approvalToken) {
          const error = new Error('项目命令需要有效的宿主 ApprovalGrant。');
          error.code = 'APPROVAL_GRANT_REQUIRED';
          throw error;
        }
        approvals.consume({
          approvalId: context.approvalGrant.approvalId,
          token: context.approvalToken,
          kind: 'exec',
          toolName: 'project.command',
          contentHash: toolArgsHash(args),
          identity: context.identity,
          deviceId: context.deviceId,
          callId: context.approvalGrant.modelCallId,
        });
      }
      return { content: await runProjectCommand({ ...args, root, signal: context.signal }) };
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
  registry.register(PROJECT_TOOL_DEFINITIONS['project.command'], { handler: handlers['project.command'] });
  const documentTools = enableWriteTools
    ? [...REGISTERED_DOCUMENT_TOOLS, ...writeTools, ...VERIFY_DOCUMENT_TOOLS]
    : [...REGISTERED_DOCUMENT_TOOLS];
  for (const name of documentTools) {
    registry.register(DOCUMENT_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.assertComplete();
  const allowedTools = enableWriteTools
    ? [...DOCUMENT_SESSION_TOOL_NAMES, 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides', 'project.command', ...writeTools, ...VERIFY_DOCUMENT_TOOLS]
    : [...DOCUMENT_SESSION_TOOL_NAMES, 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides'];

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
