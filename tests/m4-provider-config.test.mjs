import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ModelRouter } from '../src/core/model-router.js';
import {
  ProviderConfigError,
  ProviderConfigStore,
} from '../src/core/provider-config.js';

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
