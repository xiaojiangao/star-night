import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ERROR_CODES,
  EXECUTION_MODES,
  createOfficeBrowserToolRegistry,
} from '../src/core/tools/index.js';

const EXPECTED_CAPABILITIES = [
  'table.read_range',
  'table.write_cells',
  'table.upsert_rows',
  'doc.inspect_template',
  'doc.read_sections',
  'doc.replace_placeholders',
  'doc.create_report',
  'pdf.read_pages',
  'pdf.fill_form',
  'browser.open_url',
  'browser.extract_page',
  'browser.click',
  'browser.fill_and_submit',
];

test('registry exposes all 13 office and browser capabilities', () => {
  const registry = createOfficeBrowserToolRegistry();
  const names = registry.list().map((t) => t.capability).sort();
  assert.deepEqual(names, [...EXPECTED_CAPABILITIES].sort());
});

test('browser adapter delegates cleanly and signals user takeover on login/captcha', async () => {
  const registry = createOfficeBrowserToolRegistry();

  const missing = await registry.invoke('browser.open_url', { url: 'https://example.com' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, ERROR_CODES.E_MISSING_DEPENDENCY);

  const browserController = {
    async openUrl({ url }) {
      return { tabId: 'tab-1', finalUrl: url, title: 'Example' };
    },
    async click() {
      return { url: 'https://example.com/login', requiresUserTakeover: true };
    },
  };

  const opened = await registry.invoke(
    'browser.open_url',
    { url: 'https://example.com' },
    { browserController },
  );
  assert.equal(opened.ok, true);
  assert.equal(opened.data.tabId, 'tab-1');

  const blocked = await registry.invoke(
    'browser.click',
    { selector: '#submit' },
    { browserController, executionMode: EXECUTION_MODES.AUTO },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, ERROR_CODES.E_USER_TAKEOVER);
});
