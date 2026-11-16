/**
 * M5.3-B document handlers.
 *
 * B1.3 only exposes the read-only session opener. It must not write user files
 * and must not create proposals or edit transactions.
 */

import { handlerError, isSensitivePath } from './common.js';

function assertOpenablePath(relPath) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized === '.startnight' || normalized.startsWith('.startnight/')) {
    throw handlerError('PATH_OUTSIDE_WORKSPACE', '不能通过 document.open 打开内部目录。');
  }
  if (isSensitivePath(normalized)) {
    throw handlerError('SENSITIVE_PATH', '不能通过 document.open 打开敏感文件。');
  }
}

export function createDocumentHandlers({ documentService } = {}) {
  if (!documentService) {
    throw new Error('createDocumentHandlers 需要 DocumentService。');
  }

  return {
    'document.open': async (args) => {
      assertOpenablePath(args.path);
      const opened = documentService.open({
        relPath: args.path,
        mode: 'read',
      });
      const format = opened.version?.format ?? null;
      return {
        content: {
          documentId: opened.document.documentId,
          sessionId: opened.session.sessionId,
          versionId: opened.version.id,
          versionNumber: opened.version.versionNumber,
          contentHash: opened.version.contentHash,
          format: opened.document.kind,
          formatSupportsEdit: Boolean(format?.isText),
          agentCanWrite: false,
        },
        sourceRef: `file:${args.path}`,
        taint: [],
      };
    },
  };
}
