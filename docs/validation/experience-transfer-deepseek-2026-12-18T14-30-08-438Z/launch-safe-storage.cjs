// Temporary launcher: decrypts the locally stored DeepSeek key with Electron
// safeStorage and passes it only via the child process environment.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = 'D:/AI workspace/startnight';

app.disableHardwareAcceleration();
app.setPath('userData', path.join(app.getPath('appData'), 'Electron'));

app.whenReady().then(() => {
  try {
    const providersPath = path.join(os.homedir(), '.startnight', 'providers.json');
    const config = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
    const profiles = Array.isArray(config.profiles) ? config.profiles : [];
    const profile = profiles.find((p) => p.id === config.defaultProfileId && p.provider === 'deepseek')
      || profiles.find((p) => p.provider === 'deepseek');
    if (!profile) throw new Error('No deepseek provider profile found.');
    const enc = profile.apiKeyEnc;
    if (!enc || enc.v !== 2 || enc.backend !== 'electron-safe-storage' || typeof enc.data !== 'string') {
      throw new Error('Expected electron-safe-storage encrypted apiKeyEnc (v2).');
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Electron safeStorage is not encryption-available.');
    }
    const key = safeStorage.decryptString(Buffer.from(enc.data, 'base64'));
    if (typeof key !== 'string' || !key.trim()) {
      throw new Error('Decrypted key is empty.');
    }
    console.log('Decrypted DeepSeek credential from electron-safe-storage; starting transfer benchmark.');
    const child = spawn('node', [
      '--no-warnings',
      'scripts/experience-transfer-deepseek-benchmark.mjs',
    ], {
      cwd: REPO,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: key.trim(),
        STARTNIGHT_DEEPSEEK_MODEL: 'deepseek-flash',
        STARTNIGHT_LEARNING_EXTRACTION_REPEATS: '6',
        STARTNIGHT_TRANSFER_REPEATS: '2',
        STARTNIGHT_TRANSFER_CATEGORIES: 'adapt_transfer,negative_transfer_trap',
        STARTNIGHT_TRANSFER_BASELINE_COMMIT: '9a52301ac1dda0c18ab518e1bf1f02b58a747f40',
      },
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (err) => {
      console.error('Failed to start benchmark:', err.message);
      app.exit(1);
    });
    child.on('exit', (code, signal) => {
      console.log('Benchmark child exited:', code ?? signal);
      app.exit(code ?? 1);
    });
  } catch (error) {
    console.error('Launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Launcher failed:', error?.message || String(error));
  app.exit(1);
});
