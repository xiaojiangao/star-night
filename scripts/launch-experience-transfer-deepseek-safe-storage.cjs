// Local-only launcher: decrypt the user's DeepSeek credential with the same
// StarNight userData directory used by the desktop app, then pass it only to
// the benchmark child process. Never prints or persists the plaintext key.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const EXPECTED_HEAD = process.env.STARTNIGHT_TRANSFER_EXPECTED_HEAD;
const BASELINE_COMMIT = 'a9232a47dd654e4f22a5c07f80400eddc5921137';
const USER_DATA = path.join(app.getPath('appData'), 'startnight');

app.disableHardwareAcceleration();
app.setPath('userData', USER_DATA);

app.whenReady().then(() => {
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
      throw new Error('Set STARTNIGHT_TRANSFER_EXPECTED_HEAD to the exact 40-character commit SHA before running.');
    }
    if (currentHead !== EXPECTED_HEAD) {
      throw new Error('Expected HEAD ' + EXPECTED_HEAD + '; actual HEAD is ' + currentHead + '.');
    }

    // Provider configuration may still live in the legacy ~/.startnight directory;
    // safeStorage must nevertheless use the desktop app's current userData path.
    const providersPath = [
      path.join(USER_DATA, 'providers.json'),
      path.join(os.homedir(), '.startnight', 'providers.json'),
    ].find((candidate) => fs.existsSync(candidate));
    if (!providersPath) {
      throw new Error('No providers.json found in the StarNight appData/startnight or legacy ~/.startnight directory.');
    }
    const config = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
    const profiles = Array.isArray(config.profiles) ? config.profiles : [];
    const profile = profiles.find((item) => item.id === config.defaultProfileId && item.provider === 'deepseek')
      || profiles.find((item) => item.provider === 'deepseek');
    if (!profile) throw new Error('No DeepSeek provider profile found in ~/.startnight/providers.json.');

    const encrypted = profile.apiKeyEnc;
    if (!encrypted || encrypted.v !== 2
      || encrypted.backend !== 'electron-safe-storage'
      || typeof encrypted.data !== 'string') {
      throw new Error('Expected electron-safe-storage encrypted apiKeyEnc (v2).');
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Electron safeStorage is not encryption-available under ~/.startnight userData.');
    }

    const apiKey = safeStorage.decryptString(Buffer.from(encrypted.data, 'base64'));
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('Decrypted key is empty.');

    console.log('DeepSeek credential loaded through StarNight safeStorage; starting cross-condition retest.');
    const child = spawn('node', [
      '--no-warnings',
      'scripts/experience-transfer-deepseek-benchmark.mjs',
    ], {
      cwd: REPO,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: apiKey.trim(),
        STARTNIGHT_DEEPSEEK_MODEL: 'deepseek-flash',
        STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY: process.env.STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY === 'true' ? 'true' : 'false',
        // Three distinct conditions are the minimum cross-condition extraction sample.
        // Prior six-run extraction already established basic extraction consistency;
        // keep this promotion/transfer retest bounded to one seed per condition.
        STARTNIGHT_LEARNING_EXTRACTION_REPEATS: process.env.STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY === 'true'
          ? '0'
          : (String(process.env.STARTNIGHT_LEARNING_EXTRACTION_REPEATS ?? '').trim() || '3'),
        STARTNIGHT_LEARNING_LOOP_REPEATS: String(process.env.STARTNIGHT_LEARNING_LOOP_REPEATS ?? '5').trim(),
        STARTNIGHT_TRANSFER_REPEATS: String(process.env.STARTNIGHT_TRANSFER_REPEATS ?? '1').trim(),
        STARTNIGHT_TRANSFER_CATEGORIES: process.env.STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY === 'true'
          ? 'diagnostic-only'
          : (String(process.env.STARTNIGHT_TRANSFER_CATEGORIES ?? '').trim()
            || 'adapt_transfer,negative_transfer_trap'),
        STARTNIGHT_TRANSFER_BASELINE_COMMIT: BASELINE_COMMIT,
      },
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (error) => {
      console.error('Failed to start benchmark:', error.message);
      app.exit(1);
    });
    child.on('exit', (code, signal) => {
      console.log('Benchmark child exited:', code ?? signal);
      app.exit(code ?? 1);
    });
  } catch (error) {
    console.error('Cross-condition launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Cross-condition launcher failed:', error?.message || String(error));
  app.exit(1);
});
