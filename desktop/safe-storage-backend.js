import { safeStorage } from 'electron';

export function createSafeStorageBackend({ safeStorageImpl = safeStorage } = {}) {
  return {
    id: 'electron-safe-storage',
    available() {
      try {
        return safeStorageImpl.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt(value) {
      if (!this.available()) {
        throw new Error('safeStorage 不可用，拒绝保存凭据。');
      }
      const encrypted = safeStorageImpl.encryptString(String(value));
      return {
        v: 2,
        backend: 'electron-safe-storage',
        data: encrypted.toString('base64'),
      };
    },
    decrypt(encrypted) {
      if (!this.available()) {
        throw new Error('safeStorage 不可用，无法解密凭据。');
      }
      if (encrypted?.backend !== 'electron-safe-storage' || typeof encrypted.data !== 'string') {
        throw new Error('不支持的凭据密文格式。');
      }
      return safeStorageImpl.decryptString(Buffer.from(encrypted.data, 'base64'));
    },
  };
}
