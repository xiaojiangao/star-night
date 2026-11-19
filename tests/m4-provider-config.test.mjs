import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ModelRouter } from '../src/core/model-router.js';
import {
  ProviderConfigError,
  ProviderConfigStore,
} from '../src/core/provider-config.js';
import { createServer, startServer } from '../src/server.js';

function makeStore() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-provider-'));
  return {
    dir,
    store: new ProviderConfigStore({ filePath: path.join(dir, 'providers.json'), env: {} }),
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

test('M4：Provider 配置支持多个 profile、默认选择、密钥脱敏与删除', () => {
  const { store, dir, cleanup } = makeStore();
  try {
    const initial = store.list();
    assert.equal(initial.initialized, false);
    assert.ok(initial.profiles.some((item) => item.id === 'mock'));
    assert.ok(initial.profiles.some((item) => item.id === 'ollama'));
    const builtinDeepseek = initial.profiles.find((item) => item.id === 'deepseek');
    assert.ok(builtinDeepseek, '模型来源应包含内置 DeepSeek');
    assert.equal(builtinDeepseek.provider, 'deepseek');
    assert.equal(builtinDeepseek.configured, false, '没有 Key 时应标记未配置');

    const deepseek = store.save({
      name: 'DeepSeek 生产',
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test-deepseek',
    });
    assert.equal(deepseek.configured, true);
    assert.equal(deepseek.apiKey, undefined);
    assert.equal(deepseek.keyMasked.endsWith('seek'), true);
    assert.equal(store.initialized(), true);
    assert.equal(store.list().defaultProfileId, deepseek.id);

    assert.throws(
      () => store.save({
        name: '无密钥',
        provider: 'openai',
        model: 'x',
      }),
      (err) => err instanceof ProviderConfigError && err.code === 'PROVIDER_KEY',
    );

    const local2 = store.save({
      name: '本地 vLLM',
      provider: 'openai',
      model: 'qwen-local',
      baseUrl: 'http://127.0.0.1:8000/v1',
      apiKey: 'local-key',
    });
    store.setDefault(local2.id);
    assert.equal(store.list().defaultProfileId, local2.id);

    // 更新时不填 key 会保留原 key。
    const updated = store.save({
      id: deepseek.id,
      name: 'DeepSeek 生产',
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      baseUrl: 'https://api.deepseek.com',
    });
    assert.equal(updated.model, 'deepseek-reasoner');
    assert.equal(store.resolve(deepseek.id).apiKey, 'sk-test-deepseek');

    const raw = readFileSync(path.join(dir, 'providers.json'), 'utf8');
    assert.doesNotMatch(raw, /sk-test-deepseek/, '密钥不能明文落盘');
    assert.match(raw, /apiKeyEnc/);
    assert.ok(existsSync(path.join(dir, 'provider.key')), '主密钥单独存放');
    const reopened = new ProviderConfigStore({
      filePath: path.join(dir, 'providers.json'),
      env: {},
    });
    assert.equal(reopened.resolve(deepseek.id).apiKey, 'sk-test-deepseek');

    store.remove(local2.id);
    assert.equal(store.list().profiles.some((item) => item.id === local2.id), false);
    assert.equal(store.list().defaultProfileId, deepseek.id);
    assert.throws(
      () => store.save({ name: 'bad', provider: 'unknown', model: 'x' }),
      (err) => err.code === 'PROVIDER_TYPE',
    );
    assert.throws(
      () => store.save({ name: 'bad', provider: 'deepseek', model: 'x', baseUrl: 'ftp://x' }),
      (err) => err.code === 'PROVIDER_URL',
    );
  } finally {
    cleanup();
  }
});

test('M4：ModelRouter 通过 profileId 路由并使用 profile 的模型/端点', () => {
  const { store, cleanup } = makeStore();
  try {
    const profile = store.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-ds',
    });
    const router = new ModelRouter({ localOnly: false, profileStore: store });
    const route = router.route({ profileId: profile.id, confirmed: true });
    assert.equal(route.profileId, profile.id);
    assert.equal(route.provider, 'deepseek');
    assert.equal(route.model, 'deepseek-chat');
    assert.equal(route.locality, 'cloud');
    assert.equal(route.apiKey, undefined, '路由结果不能泄露密钥');
    const { client } = router.create(route, {
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
      }), { status: 200 }),
    });
    assert.equal(client.name, 'deepseek');
    assert.throws(
      () => router.route({ profileId: 'missing' }),
      (err) => err.code === 'UNKNOWN_PROFILE',
    );
  } finally {
    cleanup();
  }
});

test('M4：环境变量可作为只读 Provider profile，不写入配置文件', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-provider-env-'));
  try {
    const filePath = path.join(dir, 'providers.json');
    const store = new ProviderConfigStore({
      filePath,
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'env-token',
      },
    });
    const list = store.list();
    assert.equal(list.initialized, true);
    const envProfile = list.profiles.find((item) => item.id === 'env-deepseek');
    assert.ok(envProfile);
    assert.equal(envProfile.hasAuthToken, true);
    assert.equal(envProfile.authToken, undefined);
    assert.equal(envProfile.model, 'deepseek-chat');
    assert.equal(store.resolve('env-deepseek').authToken, 'env-token');
    assert.equal(existsSync(filePath), false, '环境变量 profile 不落盘');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M4：内置 DeepSeek 可用环境变量 Key，且不写入配置文件', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-provider-deepseek-'));
  try {
    const filePath = path.join(dir, 'providers.json');
    const store = new ProviderConfigStore({
      filePath,
      env: { DEEPSEEK_API_KEY: 'sk-env-deepseek', STARTNIGHT_DEEPSEEK_MODEL: 'deepseek-chat' },
    });
    const profile = store.list().profiles.find((item) => item.id === 'deepseek');
    assert.ok(profile);
    assert.equal(profile.configured, true);
    assert.equal(profile.hasKey, true);
    assert.equal(profile.keyMasked.endsWith('seek'), true);
    assert.equal(store.resolve('deepseek').apiKey, 'sk-env-deepseek');

    const router = new ModelRouter({ localOnly: false, profileStore: store });
    const route = router.route({ profileId: 'deepseek', confirmed: true });
    assert.equal(route.provider, 'deepseek');
    assert.equal(route.model, 'deepseek-chat');
    assert.equal(existsSync(filePath), false, '环境变量 Key 不落盘');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M4：Provider 主密钥丢失/不匹配时不明文回退，标记解密失败', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-provider-key-'));
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const store = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const saved = store.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-secret-value',
    });
    const wrong = new ProviderConfigStore({
      filePath,
      keyPath: path.join(dir, 'other.key'),
      env: {},
    });
    const profile = wrong.list().profiles.find((item) => item.id === saved.id);
    assert.equal(profile.configured, false);
    assert.equal(profile.keyError, 'KEY_DECRYPT_FAILED');
    assert.equal(wrong.resolve(saved.id).apiKey, '');
    assert.doesNotMatch(readFileSync(filePath, 'utf8'), /sk-secret-value/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function fakeBackend({ available = true, failOnEncrypt = null } = {}) {
  let encryptCalls = 0;
  return {
    id: 'fake-safe',
    available: () => available,
    encrypt(value) {
      encryptCalls += 1;
      if (failOnEncrypt && encryptCalls === failOnEncrypt) {
        throw Object.assign(new Error('injected encrypt failure'), { code: 'EIO' });
      }
      return {
        v: 2,
        backend: 'fake-safe',
        data: Buffer.from(`fake:${value}`, 'utf8').toString('base64'),
      };
    },
    decrypt(encrypted) {
      if (encrypted?.backend !== 'fake-safe' || typeof encrypted.data !== 'string') {
        throw new Error('unsupported ciphertext');
      }
      const raw = Buffer.from(encrypted.data, 'base64').toString('utf8');
      if (!raw.startsWith('fake:')) throw new Error('invalid ciphertext');
      return raw.slice('fake:'.length);
    },
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('M4：注入 safeStorage 风格后端后，新凭据写入 v2 并可重启解密', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const first = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
    });
    const saved = first.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-v2-secret',
    });
    const raw = readFileSync(filePath, 'utf8');
    assert.match(raw, /"v": 2/);
    assert.match(raw, /fake-safe/);
    assert.doesNotMatch(raw, /sk-v2-secret/);

    const reopened = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
    });
    assert.equal(reopened.resolve(saved.id).apiKey, 'sk-v2-secret');
  } finally {
    cleanup();
  }
});

test('M4：旧 AES v1 凭据可迁移到 v2，旧 provider.key 保留', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const saved = legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-legacy-secret',
    });
    assert.match(readFileSync(filePath, 'utf8'), /"v": 1/);

    const migrated = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
      migrateLegacy: true,
    });
    assert.equal(migrated.migrationStatus, 'migrated');
    assert.equal(migrated.resolve(saved.id).apiKey, 'sk-legacy-secret');
    assert.ok(existsSync(keyPath), '旧 provider.key 不应被删除');
    const raw = readFileSync(filePath, 'utf8');
    assert.match(raw, /"v": 2/);
    assert.match(raw, /fake-safe/);
    assert.doesNotMatch(raw, /sk-legacy-secret/);
  } finally {
    cleanup();
  }
});

test('M4：迁移中途失败保留旧密文和旧配置文件', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const first = legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-first',
    });
    legacy.save({
      name: 'OpenAI',
      provider: 'openai',
      model: 'gpt-test',
      apiKey: 'sk-second',
    });
    const before = readFileSync(filePath, 'utf8');

    assert.throws(
      () => new ProviderConfigStore({
        filePath,
        keyPath,
        env: {},
        secretBackend: fakeBackend({ failOnEncrypt: 2 }),
        migrateLegacy: true,
      }),
      (err) => err instanceof ProviderConfigError
        && err.code === 'LEGACY_SECRET_MIGRATION_FAILED',
    );
    assert.equal(readFileSync(filePath, 'utf8'), before);

    const reopened = new ProviderConfigStore({ filePath, keyPath, env: {} });
    assert.equal(reopened.resolve(first.id).apiKey, 'sk-first');
  } finally {
    cleanup();
  }
});

test('M4：safeStorage 后端不可用时拒绝保存新凭据', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-existing',
    });

    const unavailable = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend({ available: false }),
    });
    assert.throws(
      () => unavailable.save({
        name: 'DeepSeek 2',
        provider: 'deepseek',
        model: 'deepseek-chat',
        apiKey: 'sk-new',
      }),
      (err) => err instanceof ProviderConfigError && err.code === 'SECRET_BACKEND_UNAVAILABLE',
    );
  } finally {
    cleanup();
  }
});

test('M4：Electron 模式下 v1 不是运行时回退，后端不可用时启动失败关闭', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const saved = legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-legacy-only',
    });

    const disabled = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend({ available: false }),
    });
    const profile = disabled.list().profiles.find((item) => item.id === saved.id);
    assert.equal(profile.keyError, 'LEGACY_MIGRATION_REQUIRED');
    assert.equal(disabled.resolve(saved.id).apiKey, '');

    assert.throws(
      () => new ProviderConfigStore({
        filePath,
        keyPath,
        env: {},
        secretBackend: fakeBackend({ available: false }),
        migrateLegacy: true,
      }),
      (err) => err instanceof ProviderConfigError && err.code === 'SECRET_BACKEND_UNAVAILABLE',
    );
    assert.match(readFileSync(filePath, 'utf8'), /"v": 1/);
  } finally {
    cleanup();
  }
});

test('M4：存在 v1 且 safeStorage 不可用时 startServer 拒绝启动', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-provider-start-'));
  const previousHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = dir;
  try {
    const legacy = new ProviderConfigStore({ env: {} });
    legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-startup-fail-closed',
    });
    await assert.rejects(
      startServer({
        port: 0,
        root: dir,
        watch: false,
        secretBackend: fakeBackend({ available: false }),
        migrateLegacy: true,
      }),
      (err) => err instanceof ProviderConfigError && err.code === 'SECRET_BACKEND_UNAVAILABLE',
    );
  } finally {
    if (previousHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = previousHome;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M4：v1 与历史明文凭据混合时，先迁移 v1 再加密明文，不丢旧密文', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const v1Profile = legacy.save({
      name: 'v1 Profile',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-v1-mixed',
    });
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    parsed.profiles.push({
      id: 'plain-profile',
      name: 'Plain Profile',
      provider: 'openai',
      model: 'gpt-test',
      baseUrl: '',
      apiKey: 'sk-plain-mixed',
      authToken: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    writeFileSync(filePath, JSON.stringify(parsed, null, 2));

    let configWrites = 0;
    const migrated = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
      migrateLegacy: true,
      renameConfigFile(source, target) {
        const pending = readFileSync(source, 'utf8');
        assert.doesNotMatch(pending, /sk-v1-mixed|sk-plain-mixed/);
        configWrites += 1;
        renameSync(source, target);
      },
    });
    assert.equal(migrated.migrationStatus, 'migrated');
    assert.equal(migrated.resolve(v1Profile.id).apiKey, 'sk-v1-mixed');
    assert.equal(migrated.resolve('plain-profile').apiKey, 'sk-plain-mixed');
    assert.equal(configWrites, 1, '混合格式只能有一次落盘');
    const raw = readFileSync(filePath, 'utf8');
    assert.doesNotMatch(raw, /sk-v1-mixed|sk-plain-mixed/);
    assert.equal((raw.match(/"v": 2/g) || []).length >= 2, true);
  } finally {
    cleanup();
  }
});

test('M4：有效 v2 密文与明文副本并存时，验证后删除明文副本', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const store = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
    });
    const saved = store.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-v2-authoritative',
    });
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const row = parsed.profiles.find((profile) => profile.id === saved.id);
    row.apiKey = 'sk-plain-copy';
    writeFileSync(filePath, JSON.stringify(parsed, null, 2));

    const migrated = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
      migrateLegacy: true,
    });
    assert.equal(migrated.migrationStatus, 'migrated');
    assert.equal(migrated.resolve(saved.id).apiKey, 'sk-v2-authoritative');
    const raw = readFileSync(filePath, 'utf8');
    assert.doesNotMatch(raw, /sk-plain-copy|sk-v2-authoritative/);
  } finally {
    cleanup();
  }
});

test('M4：无效 v2 密文与明文副本并存时，迁移失败且旧文件不变', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    writeFileSync(filePath, JSON.stringify({
      version: 2,
      defaultProfileId: 'deepseek-broken',
      profiles: [{
        id: 'deepseek-broken',
        name: 'DeepSeek',
        provider: 'deepseek',
        model: 'deepseek-chat',
        baseUrl: 'https://api.deepseek.com',
        apiKeyEnc: { v: 2, backend: 'other-safe', data: 'x' },
        apiKey: 'sk-recoverable',
        authTokenEnc: null,
        authToken: '',
      }],
    }, null, 2));
    const before = readFileSync(filePath, 'utf8');

    assert.throws(
      () => new ProviderConfigStore({
        filePath,
        keyPath,
        env: {},
        secretBackend: fakeBackend(),
        migrateLegacy: true,
      }),
      (err) => err instanceof ProviderConfigError
        && err.code === 'LEGACY_SECRET_MIGRATION_FAILED',
    );
    assert.equal(readFileSync(filePath, 'utf8'), before);
    assert.match(before, /sk-recoverable/);
  } finally {
    cleanup();
  }
});

test('M4：迁移 rename 失败时旧 providers.json 字节不变', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-rename-failure',
    });
    const before = readFileSync(filePath, 'utf8');

    assert.throws(
      () => new ProviderConfigStore({
        filePath,
        keyPath,
        env: {},
        secretBackend: fakeBackend(),
        migrateLegacy: true,
        renameConfigFile() {
          throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
        },
      }),
      (err) => err instanceof ProviderConfigError
        && err.code === 'LEGACY_SECRET_MIGRATION_FAILED',
    );
    assert.equal(readFileSync(filePath, 'utf8'), before);
    assert.match(before, /"v": 1/);
  } finally {
    cleanup();
  }
});

test('M4：同进程两个 Server 的 Provider Store/Router 不互相覆盖', async () => {
  const first = makeStore();
  const second = makeStore();
  let serverA = null;
  let serverB = null;
  try {
    first.store.save({
      name: 'Profile A',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-a',
    });
    second.store.save({
      name: 'Profile B',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-b',
    });
    const routerA = new ModelRouter({ localOnly: false, profileStore: first.store });
    const routerB = new ModelRouter({ localOnly: false, profileStore: second.store });
    serverA = createServer({
      watch: false,
      providerServices: { providerConfig: first.store, modelRouter: routerA },
    });
    serverB = createServer({
      watch: false,
      providerServices: { providerConfig: second.store, modelRouter: routerB },
    });
    const [portA, portB] = await Promise.all([listen(serverA), listen(serverB)]);
    const [responseA, responseB] = await Promise.all([
      fetch(`http://127.0.0.1:${portA}/api/providers/config`),
      fetch(`http://127.0.0.1:${portB}/api/providers/config`),
    ]);
    const bodyA = await responseA.json();
    const bodyB = await responseB.json();
    const namesA = bodyA.profiles.map((profile) => profile.name);
    const namesB = bodyB.profiles.map((profile) => profile.name);
    assert.ok(namesA.includes('Profile A'));
    assert.equal(namesA.includes('Profile B'), false);
    assert.ok(namesB.includes('Profile B'));
    assert.equal(namesB.includes('Profile A'), false);
  } finally {
    if (serverA) await close(serverA);
    if (serverB) await close(serverB);
    first.cleanup();
    second.cleanup();
  }
});

test('M4：CLI AES 与 Electron safeStorage 并存时，CLI 读 v1、Electron 不回退', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    const legacy = new ProviderConfigStore({ filePath, keyPath, env: {} });
    const saved = legacy.save({
      name: 'DeepSeek',
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-coexist',
    });

    const cli = new ProviderConfigStore({ filePath, keyPath, env: {} });
    assert.equal(cli.resolve(saved.id).apiKey, 'sk-coexist');

    const electron = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
    });
    assert.equal(electron.resolve(saved.id).apiKey, '');
    const profile = electron.list().profiles.find((item) => item.id === saved.id);
    assert.equal(profile.keyError, 'LEGACY_MIGRATION_REQUIRED');

    const migrated = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
      migrateLegacy: true,
    });
    assert.equal(migrated.resolve(saved.id).apiKey, 'sk-coexist');
    assert.equal(migrated.migrationStatus, 'migrated');
  } finally {
    cleanup();
  }
});

test('M4：未知 v2 密文后端标记解密失败', () => {
  const { dir, cleanup } = makeStore();
  try {
    const filePath = path.join(dir, 'providers.json');
    const keyPath = path.join(dir, 'provider.key');
    writeFileSync(filePath, JSON.stringify({
      version: 2,
      defaultProfileId: 'deepseek-x',
      profiles: [{
        id: 'deepseek-x',
        name: 'DeepSeek',
        provider: 'deepseek',
        model: 'deepseek-chat',
        baseUrl: 'https://api.deepseek.com',
        apiKeyEnc: { v: 2, backend: 'other-safe', data: 'x' },
        authTokenEnc: null,
      }],
    }));
    const store = new ProviderConfigStore({
      filePath,
      keyPath,
      env: {},
      secretBackend: fakeBackend(),
    });
    const profile = store.list().profiles.find((item) => item.id === 'deepseek-x');
    assert.equal(profile.keyError, 'SECRET_BACKEND_MISMATCH');
    assert.equal(store.resolve('deepseek-x').apiKey, '');
  } finally {
    cleanup();
  }
});
