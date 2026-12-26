const test = require('node:test');
const assert = require('node:assert/strict');
const { decryptSafeStorageKey } = require('../scripts/decrypt-safe-storage-key.cjs');

test('safeStorage decryption prefers a non-empty async result', async () => {
  let syncCalls = 0;
  const value = await decryptSafeStorageKey({
    decryptStringAsync: async () => ' async-secret ',
    decryptString: () => { syncCalls += 1; return 'sync-secret'; },
  }, Buffer.from('encrypted'));
  assert.equal(value, 'async-secret');
  assert.equal(syncCalls, 0);
});

test('safeStorage decryption falls back to sync when async returns empty', async () => {
  let syncCalls = 0;
  const value = await decryptSafeStorageKey({
    decryptStringAsync: async () => '',
    decryptString: () => { syncCalls += 1; return ' sync-secret '; },
  }, Buffer.from('encrypted'));
  assert.equal(value, 'sync-secret');
  assert.equal(syncCalls, 1);
});

test('safeStorage decryption falls back to sync when async throws', async () => {
  const value = await decryptSafeStorageKey({
    decryptStringAsync: async () => { throw new Error('async unavailable'); },
    decryptString: () => 'sync-secret',
  }, Buffer.from('encrypted'));
  assert.equal(value, 'sync-secret');
});

test('safeStorage decryption fails closed when both methods return empty', async () => {
  await assert.rejects(
    decryptSafeStorageKey({
      decryptStringAsync: async () => '  ',
      decryptString: () => '',
    }, Buffer.from('encrypted')),
    /Decrypted key is empty after async and sync safeStorage attempts/,
  );
});

test('safeStorage decryption fails closed when sync fallback throws', async () => {
  await assert.rejects(
    decryptSafeStorageKey({
      decryptStringAsync: async () => { throw new Error('async unavailable'); },
      decryptString: () => { throw new Error('sync unavailable'); },
    }, Buffer.from('encrypted')),
    /Decrypted key is empty after async and sync safeStorage attempts.*async decrypt failed/,
  );
});

test('safeStorage decryption fails closed when sync fallback is unavailable', async () => {
  await assert.rejects(
    decryptSafeStorageKey({
      decryptStringAsync: async () => '',
    }, Buffer.from('encrypted')),
    /Decrypted key is empty after async and sync safeStorage attempts/,
  );
});
