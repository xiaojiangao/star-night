// One-shot local acceptance launcher for the matched WorkPlan and cross-condition learning benchmarks.
// Decrypts the saved DeepSeek credential through StarNight safeStorage once, then passes it
// only to the two benchmark child processes. Never prints or persists the plaintext key.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
const { decryptSafeStorageKey } = require('./decrypt-safe-storage-key.cjs');

const REPO = path.resolve(__dirname, '..');
const EXPECTED_HEAD = process.env.STARTNIGHT_EXPERIENCE_ACCEPTANCE_EXPECTED_HEAD;
const USER_DATA = app.getPath('userData');
const TRANSFER_BASELINE_COMMIT = 'a9232a47dd654e4f22a5c07f80400eddc5921137';

app.disableHardwareAcceleration();

function runChild(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['--no-warnings', script], {
      cwd: REPO,
      env,
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(script + ' exited with ' + (code ?? signal) + '.'));
    });
  });
}

app.whenReady().then(async () => {
  let apiKey = '';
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
      throw new Error('Set STARTNIGHT_EXPERIENCE_ACCEPTANCE_EXPECTED_HEAD to the exact 40-character commit SHA before running.');
    }
    if (currentHead !== EXPECTED_HEAD) {
      throw new Error('Expected HEAD ' + EXPECTED_HEAD + '; actual HEAD is ' + currentHead + '.');
    }

    const providersPath = [
      path.join(USER_DATA, 'providers.json'),
      path.join(os.homedir(), '.startnight', 'providers.json'),
    ].find((candidate) => fs.existsSync(candidate));
    if (!providersPath) {
      throw new Error('No providers.json found in the active Electron userData or legacy ~/.startnight directory.');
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
      throw new Error('Electron safeStorage async encryption is not available for the active Electron userData directory.');
    }

    apiKey = (await decryptSafeStorageKey(
      safeStorage,
      Buffer.from(encrypted.data, 'base64'),
    )).trim();
    if (!apiKey) throw new Error('safeStorage returned an empty DeepSeek credential.');

    const model = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
    const workPlanRepeats = String(process.env.STARTNIGHT_WORK_PLAN_REPEATS ?? '1').trim();
    const extractionRepeats = String(process.env.STARTNIGHT_LEARNING_EXTRACTION_REPEATS ?? '5').trim();
    const learningLoopRepeats = String(process.env.STARTNIGHT_LEARNING_LOOP_REPEATS ?? '5').trim();
    const transferRepeats = String(process.env.STARTNIGHT_TRANSFER_REPEATS ?? '1').trim();
    const transferCategories = String(
      process.env.STARTNIGHT_TRANSFER_CATEGORIES ?? 'adapt_transfer,negative_transfer_trap',
    ).trim();

    console.log('DeepSeek credential loaded through StarNight safeStorage; starting matched WorkPlan benchmark.');
    await runChild('scripts/experience-work-plan-deepseek-benchmark.mjs', {
      ...process.env,
      DEEPSEEK_API_KEY: apiKey,
      STARTNIGHT_DEEPSEEK_MODEL: model,
      STARTNIGHT_WORK_PLAN_REPEATS: workPlanRepeats,
      STARTNIGHT_WORK_PLAN_BASELINE_COMMIT: process.env.STARTNIGHT_WORK_PLAN_BASELINE_COMMIT || currentHead,
    });

    console.log('Matched WorkPlan benchmark completed; starting cross-condition learning and promotion benchmark.');
    await runChild('scripts/experience-transfer-deepseek-benchmark.mjs', {
      ...process.env,
      DEEPSEEK_API_KEY: apiKey,
      STARTNIGHT_DEEPSEEK_MODEL: model,
      STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY: 'false',
      STARTNIGHT_LEARNING_EXTRACTION_REPEATS: extractionRepeats,
      STARTNIGHT_LEARNING_LOOP_REPEATS: learningLoopRepeats,
      STARTNIGHT_TRANSFER_REPEATS: transferRepeats,
      STARTNIGHT_TRANSFER_CATEGORIES: transferCategories,
      STARTNIGHT_TRANSFER_BASELINE_COMMIT: process.env.STARTNIGHT_TRANSFER_BASELINE_COMMIT || TRANSFER_BASELINE_COMMIT,
    });

    console.log('Both final acceptance benchmarks completed. Reports were preserved under docs/validation; inspect and commit them separately.');
    apiKey = '';
    app.exit(0);
  } catch (error) {
    apiKey = '';
    console.error('Experience module acceptance launcher failed:', error?.message || String(error));
    app.exit(1);
  }
}).catch((error) => {
  console.error('Experience module acceptance launcher failed:', error?.message || String(error));
  app.exit(1);
});
