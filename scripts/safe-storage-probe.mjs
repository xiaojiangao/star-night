import { app, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

app.disableHardwareAcceleration();
app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'startnight-safe-storage-')));

function emit(report, exitCode) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  app.exit(exitCode);
}

function baseReport() {
  return {
    probe: 'safe-storage',
    platform: process.platform,
    arch: process.arch,
    os: `${os.type()} ${os.release()}`,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  };
}

app.whenReady().then(async () => {
  const report = {
    ...baseReport(),
    status: 'FAIL',
    isEncryptionAvailable: false,
    checks: {
      windowsPlatform: process.platform === 'win32',
      encryptionAvailable: false,
      encrypted: false,
      decrypted: false,
      ciphertextOmitsPlaintext: false,
      tamperRejected: false,
    },
  };

  if (process.platform !== 'win32') {
    report.status = 'BLOCKED';
    report.reason = 'safeStorage probe is scoped to Windows';
    emit(report, 2);
    return;
  }

  let available = false;
  try {
    available = typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable();
  } catch (error) {
    report.reason = `isEncryptionAvailable failed: ${error.message}`;
    emit(report, 1);
    return;
  }
  report.isEncryptionAvailable = available;
  report.checks.encryptionAvailable = available;
  if (!available) {
    report.status = 'BLOCKED';
    report.reason = 'safeStorage is not available';
    emit(report, 2);
    return;
  }

  const secret = `sn-${randomBytes(32).toString('hex')}`;
  let cipher = null;
  try {
    cipher = typeof safeStorage.encryptStringAsync === 'function'
      ? await safeStorage.encryptStringAsync(secret)
      : safeStorage.encryptString(secret);
    report.checks.encrypted = Buffer.isBuffer(cipher) && cipher.length > 0;
    report.cipherLength = cipher.length;
    report.secretLength = secret.length;
  } catch (error) {
    report.reason = `encryptString failed: ${error.message}`;
    emit(report, 1);
    return;
  }

  try {
    const decrypted = typeof safeStorage.decryptStringAsync === 'function'
      ? await safeStorage.decryptStringAsync(cipher)
      : { result: safeStorage.decryptString(cipher), shouldReEncrypt: false };
    const plain = typeof decrypted === 'string' ? decrypted : decrypted.result;
    report.checks.decrypted = plain === secret;
    report.shouldReEncrypt = Boolean(decrypted?.shouldReEncrypt);
  } catch (error) {
    report.reason = `decryptString failed: ${error.message}`;
    emit(report, 1);
    return;
  }

  const views = [
    cipher.toString('utf8'),
    cipher.toString('base64'),
    cipher.toString('hex'),
  ];
  report.checks.ciphertextOmitsPlaintext = views.every((view) => !view.includes(secret));

  const tampered = Buffer.from(cipher);
  tampered[Math.floor(tampered.length / 2)] ^= 0xff;
  try {
    if (typeof safeStorage.decryptStringAsync === 'function') await safeStorage.decryptStringAsync(tampered);
    else safeStorage.decryptString(tampered);
    report.checks.tamperRejected = false;
  } catch {
    report.checks.tamperRejected = true;
  }

  report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  emit(report, report.status === 'PASS' ? 0 : 1);
}).catch((error) => {
  emit({
    ...baseReport(),
    status: 'FAIL',
    reason: `app.whenReady failed: ${error.message}`,
  }, 1);
});
