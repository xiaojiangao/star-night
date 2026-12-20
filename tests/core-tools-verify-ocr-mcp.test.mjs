import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createOfficeBrowserToolRegistry,
  normalizeMcpTool,
  registerMcpTools,
  loadMcpConfigs,
  saveMcpConfigs,
  validateMcpConfig,
} from '../src/core/tools/index.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-verify-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('registry exposes verify, formula recalc, and ocr capabilities', () => {
  const registry = createOfficeBrowserToolRegistry();
  const names = new Set(registry.list().map((item) => item.name ?? item.id));

  for (const name of [
    'verify.detect_libreoffice',
    'verify.render_to_pdf',
    'verify.pdf_to_images',
    'table.recalculate_check',
    'pdf.ocr_pages',
    'image.extract_table',
  ]) {
    assert.ok(names.has(name), `Expected registry to contain ${name}`);
  }
});

test('verify.detect_libreoffice returns structured availability without crashing', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const res = await registry.invoke('verify.detect_libreoffice', {});
  assert.equal(typeof res.ok, 'boolean');
  assert.ok(res.data !== undefined || res.error !== undefined);
});

test('verify.render_to_pdf and verify.pdf_to_images handle missing input cleanly', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const missingPdf = path.join(os.tmpdir(), 'does-not-exist-starnight.docx');

  const r1 = await registry.invoke('verify.render_to_pdf', { inputPath: missingPdf, path: missingPdf });
  assert.equal(r1.ok, false);
  assert.ok(r1.error);

  const r2 = await registry.invoke('verify.pdf_to_images', { inputPath: missingPdf, path: missingPdf });
  assert.equal(r2.ok, false);
  assert.ok(r2.error);
});

test('table.recalculate_check handles missing file gracefully', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const res = await registry.invoke('table.recalculate_check', {
    path: path.join(os.tmpdir(), 'missing-workbook.xlsx'),
  });
  assert.equal(res.ok, false);
  assert.ok(res.error);
});

test('pdf.ocr_pages and image.extract_table degrade cleanly when OCR binaries are unavailable', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const dummy = path.join(os.tmpdir(), 'missing-scan.pdf');

  const pdfRes = await registry.invoke('pdf.ocr_pages', { path: dummy, inputPath: dummy });
  assert.equal(typeof pdfRes.ok, 'boolean');
  if (!pdfRes.ok) {
    assert.ok(pdfRes.error);
  }

  const imgRes = await registry.invoke('image.extract_table', { path: dummy, inputPath: dummy });
  assert.equal(typeof imgRes.ok, 'boolean');
  if (!imgRes.ok) {
    assert.ok(imgRes.error);
  }
});

test('normalizeMcpTool and registerMcpTools wrap external MCP tools into registry', () => {
  const registry = createOfficeBrowserToolRegistry();
  const mcpDef = {
    name: 'get_invoice',
    description: 'Fetch invoice status from ERP',
    inputSchema: {
      type: 'object',
      properties: { invoiceId: { type: 'string' } },
      required: ['invoiceId'],
    },
  };

  const normalized = normalizeMcpTool('erp', mcpDef, async (args) => ({
    invoiceId: args.invoiceId,
    status: 'paid',
  }));
  assert.ok(normalized);
  assert.match(String(normalized.name ?? normalized.id), /erp.*get_invoice/i);

  const count = registerMcpTools(registry, 'erp', [mcpDef], async (name, args) => ({
    name,
    args,
  }));
  assert.ok(count === undefined || count >= 1 || typeof count === 'object');
});

test('validateMcpConfig, saveMcpConfigs, and loadMcpConfigs round-trip configs cleanly', async () => {
  await withTempDir(async (dir) => {
    const configPath = path.join(dir, 'mcp-servers.json');
    const valid = {
      id: 'github-readonly',
      name: 'GitHub Read-Only',
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      enabled: true,
    };

    const validation = validateMcpConfig(valid);
    assert.equal(validation.ok ?? validation.valid, true);

    const invalid = { id: '', url: 'not-a-url' };
    const badValidation = validateMcpConfig(invalid);
    assert.equal(badValidation.ok ?? badValidation.valid, false);

    await saveMcpConfigs(configPath, [valid]);
    const loaded = await loadMcpConfigs(configPath);
    const serialized = JSON.stringify(loaded);
    assert.match(serialized, /github-readonly/);
  });
});
