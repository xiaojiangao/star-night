/**
 * M5.3-B B1.3 composition root: read-only workspace tools + document.open.
 *
 * Only registered tools are executable. B1.3 registers no proposal/apply/save
 * handler; later batches extend this factory deliberately.
 */

import { createDocumentService } from './document-service.js';
import { createDocumentHandlers } from './tool-handlers/document.js';
import { createReadOnlyHandlers } from './tool-handlers/index.js';
import { DOCUMENT_TOOL_DEFINITIONS } from './tool-catalog-document.js';
import { READ_ONLY_TOOL_DEFINITIONS, READ_ONLY_TOOL_NAMES } from './tool-catalog.js';
import { createToolRegistry } from './tool-registry.js';
import { ToolRuntime } from './tool-runtime.js';

export const DOCUMENT_SESSION_TOOL_NAMES = Object.freeze([
  ...READ_ONLY_TOOL_NAMES,
  'document.open',
]);

export function createDocumentToolRuntime({
  db,
  projectId,
  root,
  documentService = null,
  knowledge = null,
  fileDiscovery = null,
  approvalGate = null,
} = {}) {
  const docs = documentService ?? createDocumentService({ db, projectId, root });
  const handlers = {
    ...createReadOnlyHandlers({ db, projectId, root, knowledge, fileDiscovery }),
    ...createDocumentHandlers({ documentService: docs }),
  };
  const registry = createToolRegistry();
  for (const name of READ_ONLY_TOOL_NAMES) {
    registry.register(READ_ONLY_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.register(DOCUMENT_TOOL_DEFINITIONS['document.open'], {
    handler: handlers['document.open'],
  });
  registry.assertComplete();

  const runtime = new ToolRuntime({
    db,
    projectId,
    root,
    registry,
    allowedTools: DOCUMENT_SESSION_TOOL_NAMES,
    allowWrite: true,
    approvalGate,
  });
  return { runtime, registry, documentService: docs };
}
