// Local-only launcher for the production learning → adaptation DeepSeek gate.
// Decrypts the saved provider credential through desktop safeStorage and passes
// it only to the child test process. Never prints or persists the plaintext key.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
const { decryptSafeStorageKey } = require('./decrypt-safe-storage-key.cjs');

const REPO = path.resolve(__dirname, '..');
const EXPECTED_HEAD = process.env.STARTNIGHT_LEARNING_EXPECTED_HEAD;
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
      throw new Error('Set STARTNIGHT_LEARNING_EXPECTED_HEAD to the exact 40-character commit SHA before running.');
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

    const apiKey = await decryptSafeStorageKey(safeStorage, Buffer.from(encrypted.data, 'base64'));
    console.log('DeepSeek credential loaded through StarNight safeStorage; starting production learning/adaptation test.');

    const testNamePattern = process.env.STARTNIGHT_DEEPSEEK_TEST_NAME_PATTERN;
    const child = spawn('node', [
      '--no-warnings',
      '--test',
      ...(testNamePattern ? ['--test-name-pattern', testNamePattern] : []),
      'tests/experience-deepseek.integration.test.mjs',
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
      console.error('Failed to start production learning/adaptation test:', error.message);
      app.exit(1);
    });
    child.on('exit', (code, signal) => {
      console.log('Production learning/adaptation test child exited:', code ?? signal);
      app.exit(code ?? 1);
    });
  } catch (error) {
    console.error('Production learning/adaptation launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Production learning/adaptation launcher failed:', error?.message || String(error));
  app.exit(1);
});
