// Retest launcher: decrypt the locally stored DeepSeek key with Electron
// safeStorage and pass it only through the benchmark child process environment.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../../..');
const BASELINE_COMMIT = 'a9232a47dd654e4f22a5c07f80400eddc5921137';

app.disableHardwareAcceleration();
app.setPath('userData', path.join(app.getPath('appData'), 'Electron'));

app.whenReady().then(() => {
  try {
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO,
      encoding: 'utf8',
    }).trim();
    const baselineCheck = spawnSync('git', ['merge-base', '--is-ancestor', BASELINE_COMMIT, currentHead], {
      cwd: REPO,
      stdio: 'ignore',
      shell: false,
    });
    if (baselineCheck.status !== 0) {
      throw new Error('Expected repository HEAD to contain benchmark baseline ' + BASELINE_COMMIT
        + '; actual HEAD is ' + currentHead + '.');
    }

    const providersPath = path.join(os.homedir(), '.startnight', 'providers.json');
    const config = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
    const profiles = Array.isArray(config.profiles) ? config.profiles : [];
    const profile = profiles.find((item) => item.id === config.defaultProfileId && item.provider === 'deepseek')
      || profiles.find((item) => item.provider === 'deepseek');
    if (!profile) throw new Error('No deepseek provider profile found.');

    const encrypted = profile.apiKeyEnc;
    if (!encrypted || encrypted.v !== 2
      || encrypted.backend !== 'electron-safe-storage'
      || typeof encrypted.data !== 'string') {
      throw new Error('Expected electron-safe-storage encrypted apiKeyEnc (v2).');
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Electron safeStorage is not encryption-available.');
    }

    const apiKey = safeStorage.decryptString(Buffer.from(encrypted.data, 'base64'));
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new Error('Decrypted key is empty.');
    }

    console.log('DeepSeek credential loaded through local Electron safeStorage; starting retest.');
    const child = spawn('node', [
      '--no-warnings',
      'scripts/experience-transfer-deepseek-benchmark.mjs',
    ], {
      cwd: REPO,
      env: {
        ...process.env,
        DEEPSEEK_API_KEY: apiKey.trim(),
        STARTNIGHT_DEEPSEEK_MODEL: 'deepseek-flash',
        STARTNIGHT_LEARNING_EXTRACTION_REPEATS: '6',
        STARTNIGHT_LEARNING_LOOP_REPEATS: '3',
        STARTNIGHT_TRANSFER_REPEATS: '2',
        STARTNIGHT_TRANSFER_CATEGORIES: 'adapt_transfer,negative_transfer_trap',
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
    console.error('Retest launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Retest launcher failed:', error?.message || String(error));
  app.exit(1);
});
