async function decryptSafeStorageKey(safeStorage, encryptedData) {
  let apiKey = '';
  let asyncDecryptError = null;

  try {
    apiKey = await safeStorage.decryptStringAsync(encryptedData);
  } catch (error) {
    asyncDecryptError = error;
  }

  // Electron 45.3.2 may return an empty string for credentials encrypted by
  // the existing desktop flow. Fall back to the compatible synchronous API.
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
