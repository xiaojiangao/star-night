import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createToolRegistry } from '../src/core/tools/registry.js';
import { normalizePdfReadRequest, PDF_LIMITS, registerPdfTools } from '../src/core/tools/pdf-adapter.js';

function makeRegistry(options = {}) {
  const registry = createToolRegistry();
  registerPdfTools(registry, options);
  return registry;
}

test('PDF read request bounds pages, deduplicates selections and caps output budgets', () => {
  const request = normalizePdfReadRequest({
    pages: [3, 3, 2, 1, 0, 101, '4'],
    maxPages: 2,
    maxCharsPerPage: 999999,
    maxTotalChars: 999999,
  }, 120);
  assert.deepEqual(request.pages, [3, 2]);
  assert.equal(request.maxCharsPerPage, PDF_LIMITS.maxCharsPerPage);
  assert.equal(request.maxTotalChars, PDF_LIMITS.maxTotalChars);
  assert.equal(request.truncated, true);

  const defaults = normalizePdfReadRequest({}, 1000);
  assert.equal(defaults.pages.length, PDF_LIMITS.defaultPagesPerRead);
  assert.equal(defaults.truncated, true);
});

test('pdf.read_pages uses injected parser, enforces output budget and releases document', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-pdf-read-'));
  writeFileSync(path.join(root, 'sample.pdf'), '%PDF-test');
  let destroyed = false;
  const registry = makeRegistry({
    pdfjsLoader: async () => ({
      getDocument: () => ({ promise: Promise.resolve({
        numPages: 3,
        async getPage(pageNumber) {
          return { async getTextContent() { return { items: [{ str: `page-${pageNumber}-${'x'.repeat(30)}` }] }; } };
        },
        async destroy() { destroyed = true; },
      }) }),
    }),
  });
  try {
    const result = await registry.invoke('pdf.read_pages', {
      file: 'sample.pdf', pages: [1, 2, 2, 3], maxCharsPerPage: 12, maxTotalChars: 20,
    }, { workspaceRoot: root });
    assert.equal(result.ok, true);
    assert.equal(result.data.pageCount, 3);
    assert.deepEqual(result.data.pages, [
      { page: 1, text: 'page-1-xxxxx' },
      { page: 2, text: 'page-2-xxxx' },
    ]);
    assert.equal(result.data.truncated, true);
    assert.ok(result.warnings.length > 0);
    assert.equal(destroyed, true);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('pdf.fill_form rejects excessive field counts before backup or write', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-pdf-form-'));
  writeFileSync(path.join(root, 'sample.pdf'), '%PDF-test');
  let backupCalled = false;
  const registry = makeRegistry({
    pdfLibLoader: async () => ({
      PDFDocument: { load: async () => ({ getForm: () => ({}) }) },
    }),
  });
  try {
    const result = await registry.invoke('pdf.fill_form', {
      file: 'sample.pdf',
      fields: Object.fromEntries(Array.from({ length: PDF_LIMITS.maxFormFields + 1 }, (_, i) => [`field-${i}`, 'x'])),
    }, {
      workspaceRoot: root,
      backupFn: async () => { backupCalled = true; },
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'E_INVALID_INPUT');
    assert.equal(backupCalled, false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
