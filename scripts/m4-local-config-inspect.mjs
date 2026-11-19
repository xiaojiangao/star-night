import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ProviderConfigStore } from '../src/core/provider-config.js';
import { ModelRouter } from '../src/core/model-router.js';
import { createSafeStorageBackend } from '../desktop/safe-storage-backend.js';

app.disableHardwareAcceleration();

function resultPath() {
  return process.env.STARTNIGHT_ACCEPTANCE_RESULT_FILE
    || path.join(os.tmpdir(), `startnight-m4-inspect-${process.pid}.json`);
}

function emit(report, exitCode) {
  const file = resultPath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (exitCode === 0) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    process.stderr.write(`${JSON.stringify(report)}\n`);
  }
  app.exit(exitCode);
}

function configPaths() {
  const home = process.env.STARTNIGHT_HOME;
  if (!home) throw new Error('缺少隔离的 STARTNIGHT_HOME。');
  return {
    home,
    filePath: path.join(home, 'providers.json'),
    keyPath: path.join(home, 'provider.key'),
  };
}

async function verifyProfile() {
  const { home, filePath, keyPath } = configPaths();
  const profileId = process.env.STARTNIGHT_EXPECT_PROFILE_ID;
  const expectedKey = process.env.STARTNIGHT_EXPECT_KEY;
  const forbiddenKey = process.env.STARTNIGHT_FORBIDDEN_KEY || '';
  const mode = process.env.STARTNIGHT_ACCEPTANCE_MODE || 'verify';
  if (!profileId) throw new Error('缺少期望 profile。');
  if (mode !== 'absent' && !expectedKey) throw new Error('缺少假 Key。');

  const store = new ProviderConfigStore({
    filePath,
    keyPath,
    env: {},
    secretBackend: createSafeStorageBackend(),
    migrateLegacy: true,
  });
  const profile = store.resolve(profileId);
  if (mode === 'absent') {
    return {
      ok: !profile,
      mode: 'absent',
      profileExists: Boolean(profile),
      home,
    };
  }
  if (!profile) {
    return {
      ok: false,
      mode: 'verify',
      profileExists: false,
      home,
    };
  }

  const router = new ModelRouter({
    localOnly: false,
    profileStore: store,
    deepseekBaseUrl: '',
  });
  const route = router.route({
    task: 'chat',
    provider: profile.provider,
    profileId,
    model: profile.model,
    sensitivity: 'L1',
    confirmed: true,
  });

  let fetchCalls = 0;
  let captured = null;
  const captureFetch = async (url, options = {}) => {
    fetchCalls += 1;
    captured = { url: String(url), headers: options.headers || {} };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'm4.1-inspector',
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    };
  };

  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('M4.1 forbidden real network');
  };

  try {
    const { client } = router.create(route, { fetchImpl: captureFetch });
    const generated = await client.generate({ question: 'm4.1-inspector', evidence: [] });
    const expectedAuthorization = `Bearer ${expectedKey}`;
    return {
      ok:
        profile.apiKey === expectedKey
        && profile.apiKey !== forbiddenKey
        && captured?.headers?.authorization === expectedAuthorization
        && String(captured?.url || '').endsWith('/chat/completions')
        && generated?.text === 'ok'
        && fetchCalls === 1,
      mode: 'verify',
      profileExists: true,
      keyMatches: profile.apiKey === expectedKey,
      forbiddenMatches: profile.apiKey === forbiddenKey,
      authorizationMatches: captured?.headers?.authorization === expectedAuthorization,
      endpointMatches: String(captured?.url || '').endsWith('/chat/completions'),
      generateOk: generated?.text === 'ok',
      fetchCalls,
      provider: profile.provider,
      model: profile.model,
      home,
      realNetworkBlocked: true,
    };
  } finally {
    globalThis.fetch = previousFetch;
  }
}

function verifyUnavailable() {
  const { home, filePath, keyPath } = configPaths();
  const fakeKey = process.env.STARTNIGHT_EXPECT_KEY;
  if (!fakeKey) throw new Error('缺少假 Key。');

  // Make the real Electron safeStorage report unavailable for this isolated
  // inspector process only. The production backend factory is unchanged.
  const originalAvailability = safeStorage.isEncryptionAvailable;
  safeStorage.isEncryptionAvailable = () => false;
  let rejected = false;
  let errorCode = null;
  let errorMessage = '';
  let availabilityPatched = false;
  try {
    availabilityPatched = safeStorage.isEncryptionAvailable() === false;
    const backend = createSafeStorageBackend();
    const store = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: backend,
    });
    try {
      store.save({
        name: 'M4.1 Unavailable',
        provider: 'deepseek',
        model: 'deepseek-chat',
        apiKey: fakeKey,
      });
    } catch (error) {
      rejected = true;
      errorCode = error.code || null;
      errorMessage = error.message;
    }
  } finally {
    safeStorage.isEncryptionAvailable = originalAvailability;
  }

  const fileCreated = existsSync(filePath);
  const plaintextOnDisk = fileCreated
    ? readFileSync(filePath, 'utf8').includes(fakeKey)
    : false;

  return {
    ok: availabilityPatched
      && rejected
      && errorCode === 'SECRET_BACKEND_UNAVAILABLE'
      && !fileCreated
      && !plaintextOnDisk,
    mode: 'unavailable',
    availabilityPatched,
    saveRejected: rejected,
    errorCode,
    errorMessage,
    fileCreated,
    plaintextOnDisk,
    home,
  };
}

app.whenReady().then(async () => {
  try {
    const mode = process.env.STARTNIGHT_ACCEPTANCE_MODE || 'verify';
    const report = mode === 'unavailable' ? verifyUnavailable() : await verifyProfile();
    emit(report, report.ok ? 0 : 1);
  } catch (error) {
    emit({
      ok: false,
      mode: process.env.STARTNIGHT_ACCEPTANCE_MODE || 'verify',
      error: error.message,
    }, 1);
  }
}).catch((error) => {
  emit({ ok: false, error: `app.whenReady failed: ${error.message}` }, 1);
});
