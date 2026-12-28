// Temporary launcher: decrypts the locally stored DeepSeek key with Electron
// safeStorage and passes it only via the child process environment.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = 'D:/AI workspace/startnight';

app.disableHardwareAcceleration();
// Dev-mode Electron userData holds the matching OSCrypt key.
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
    console.log('Decrypted DeepSeek credential from electron-safe-storage; starting live integration test.');
    const child = spawn('node', [
      '--no-warnings',
      '--test',
      'tests/experience-deepseek.integration.test.mjs',
    ], {
      cwd: REPO,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: key.trim(),
        STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS: '1',
        STARTNIGHT_DEEPSEEK_MODEL: 'deepseek-flash',
      },
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (err) => {
      console.error('Failed to start test:', err.message);
      app.exit(1);
    });
    child.on('exit', (code, signal) => {
      console.log('Test child exited:', code ?? signal);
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
