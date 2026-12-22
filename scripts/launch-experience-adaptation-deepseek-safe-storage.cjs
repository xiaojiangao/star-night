// Local-only launcher for the focused DeepSeek adaptation test.
// Decrypts the saved provider credential through desktop safeStorage and
// passes it only to the child test process. Never prints or persists the key.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const EXPECTED_HEAD = process.env.STARTNIGHT_ADAPTATION_EXPECTED_HEAD;
const USER_DATA = path.join(app.getPath('appData'), 'startnight');

app.disableHardwareAcceleration();
app.setPath('userData', USER_DATA);

app.whenReady().then(async () => {
  try {
    const branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: REPO, encoding: 'utf8',
    }).trim();
    if (branch !== 'feat/experience-driven-runtime-v1-integrated') {
      throw new Error('Expected feat/experience-driven-runtime-v1-integrated; actual branch is ' + branch + '.');
    }

    const dirty = execFileSync('git', ['status', '--porcelain'], {
      cwd: REPO, encoding: 'utf8',
    }).trim();
    if (dirty) throw new Error('Working tree is not clean; stop and handle local changes before running.');

    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO, encoding: 'utf8',
    }).trim();
    if (!/^[0-9a-f]{40}$/.test(String(EXPECTED_HEAD ?? ''))) {
      throw new Error('Set STARTNIGHT_ADAPTATION_EXPECTED_HEAD to the exact 40-character commit SHA before running.');
    }
    if (currentHead !== EXPECTED_HEAD) {
      throw new Error('Expected HEAD ' + EXPECTED_HEAD + '; actual HEAD is ' + currentHead + '.');
    }

    const providersPath = [
      path.join(USER_DATA, 'providers.json'),
      path.join(os.homedir(), '.startnight', 'providers.json'),
    ].find((candidate) => fs.existsSync(candidate));
    if (!providersPath) {
      throw new Error('No providers.json found in the StarNight appData/startnight or legacy ~/.startnight directory.');
    }
    const config = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
    const profiles = Array.isArray(config.profiles) ? config.profiles : [];
    const profile = profiles.find((item) => (
      item.id === config.defaultProfileId && item.provider === 'deepseek'
    )) || profiles.find((item) => item.provider === 'deepseek');
    if (!profile) throw new Error('No DeepSeek provider profile found.');

    const encrypted = profile.apiKeyEnc;
    if (!encrypted || encrypted.v !== 2
      || encrypted.backend !== 'electron-safe-storage'
      || typeof encrypted.data !== 'string') {
      throw new Error('Expected electron-safe-storage encrypted apiKeyEnc (v2).');
    }
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error('Electron safeStorage async encryption is not available under the StarNight userData directory.');
    }

    const encryptedData = Buffer.from(encrypted.data, 'base64');
    let apiKey = '';
    let asyncDecryptError = null;
    try {
      apiKey = await safeStorage.decryptStringAsync(encryptedData);
    } catch (error) {
      asyncDecryptError = error;
    }

    // Electron 45.3.2 may report async encryption availability while returning
    // an empty string for credentials encrypted by the existing desktop flow.
    // Preserve the async path, but fall back to the known-compatible sync API.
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

    console.log('DeepSeek credential loaded through StarNight safeStorage; starting focused adaptation test.');
    const child = spawn('node', [
      '--no-warnings',
      '--test',
      'tests/experience-adaptation-deepseek.integration.test.mjs',
    ], {
      cwd: REPO,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: apiKey.trim(),
        STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS: '1',
        STARTNIGHT_DEEPSEEK_MODEL: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash',
      },
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (error) => {
      console.error('Failed to start adaptation test:', error.message);
      app.exit(1);
    });
    child.on('exit', (code, signal) => {
      console.log('Adaptation test child exited:', code ?? signal);
      app.exit(code ?? 1);
    });
  } catch (error) {
    console.error('Adaptation test launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Adaptation test launcher failed:', error?.message || String(error));
  app.exit(1);
});
