async function decryptSafeStorageKey(safeStorage, encryptedData) {
  let apiKey = '';
  let asyncDecryptError = null;

  try {
    const decrypted = await safeStorage.decryptStringAsync(encryptedData);
    // Electron 45.3.2 resolves to { shouldReEncrypt, result }; older
    // Electron versions may resolve directly to a string.
    apiKey = typeof decrypted === 'string' ? decrypted : decrypted?.result;
  } catch (error) {
    asyncDecryptError = error;
  }

  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    if (typeof safeStorage.decryptString === 'function') {
      try {
        apiKey = safeStorage.decryptString(encryptedData);
      } catch {
        apiKey = '';
      }
    }
  }

  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    const detail = asyncDecryptError ? ' (async decrypt failed)' : '';
    throw new Error('Decrypted key is empty after async and sync safeStorage attempts.' + detail);
  }

  return apiKey.trim();
}

module.exports = { decryptSafeStorageKey };
