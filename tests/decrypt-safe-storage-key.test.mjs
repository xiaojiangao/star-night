import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { decryptSafeStorageKey } = require('../scripts/decrypt-safe-storage-key.cjs');

test('decrypts Electron 45 async result objects', async () => {
  const safeStorage = {
    decryptStringAsync: async () => ({ shouldReEncrypt: false, result: '  secret-value  ' }),
    decryptString: () => { throw new Error('sync fallback should not run'); },
  };
  assert.equal(await decryptSafeStorageKey(safeStorage, Buffer.from('cipher')), 'secret-value');
});

test('retains compatibility with async string results', async () => {
  const safeStorage = { decryptStringAsync: async () => 'secret-value' };
  assert.equal(await decryptSafeStorageKey(safeStorage, Buffer.from('cipher')), 'secret-value');
});

test('falls back to sync decrypt when async result is empty', async () => {
  const safeStorage = {
    decryptStringAsync: async () => ({ shouldReEncrypt: true, result: '' }),
    decryptString: () => 'sync-secret',
  };
  assert.equal(await decryptSafeStorageKey(safeStorage, Buffer.from('cipher')), 'sync-secret');
});

test('does not accept malformed async results without a valid sync fallback', async () => {
  const safeStorage = {
    decryptStringAsync: async () => ({ shouldReEncrypt: false }),
    decryptString: () => '',
  };
  await assert.rejects(() => decryptSafeStorageKey(safeStorage, Buffer.from('cipher')), /Decrypted key is empty/);
});
