/**
 * M5.3-B B1.3 composition root: read-only workspace tools + document.open.
 *
 * Only registered tools are executable. B1.3 registers no proposal/apply/save
 * handler; later batches extend this factory deliberately.
 */

import { createDocumentService } from './document-service.js';
import { createEditService } from './edit-service.js';
import { createReviewAcceptanceService } from './review-acceptance-service.js';
import { createDocumentHandlers } from './tool-handlers/document.js';
import { createReadOnlyHandlers } from './tool-handlers/index.js';
import { DOCUMENT_TOOL_DEFINITIONS } from './tool-catalog-document.js';
import { READ_ONLY_TOOL_DEFINITIONS, READ_ONLY_TOOL_NAMES } from './tool-catalog.js';
import { createToolRegistry } from './tool-registry.js';
import { ToolRuntime } from './tool-runtime.js';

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
} = {}) {
  const docs = documentService ?? createDocumentService({ db, projectId, root });
  const edit = editService ?? createEditService({
    db,
    projectId,
    root,
    documentService: docs,
  });
  const reviews = reviewAcceptanceService ?? createReviewAcceptanceService({
    db,
    projectId,
    editService: edit,
  });
  const handlers = {
    ...createReadOnlyHandlers({ db, projectId, root, knowledge, fileDiscovery }),
    ...createDocumentHandlers({
      documentService: docs,
      editService: edit,
      reviewAcceptanceService: reviews,
    }),
  };
  const registry = createToolRegistry();
  for (const name of READ_ONLY_TOOL_NAMES) {
    registry.register(READ_ONLY_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  for (const name of REGISTERED_DOCUMENT_TOOLS) {
    registry.register(DOCUMENT_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.assertComplete();

  const runtime = new ToolRuntime({
    db,
    projectId,
    root,
    registry,
    allowedTools: DOCUMENT_SESSION_TOOL_NAMES,
    allowWrite: true,
    approvalGate,
    contextDefaults: {
      capabilities: [
        'workspace.read',
        'workspace.search',
        'project.metadata',
        'document.read',
        'document.propose',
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
  };
}
