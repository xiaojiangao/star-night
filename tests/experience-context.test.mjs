import test from 'node:test';
import assert from 'node:assert/strict';

import { createDefaultContextManager } from '../src/core/context-manager.js';

test('Experience context is bounded, labeled as reference data and never promoted to instructions', () => {
  const manager = createDefaultContextManager({ maxExperienceChars: 1600 });
  const result = manager.assemble({
    question: '如何迁移旧接口？',
    experiences: [{
      id: 'exp-1',
      title: '接口迁移经验',
      status: 'supported',
      summary: '先盘点调用点，再逐项验证。',
      version: {
        content: { strategy: ['搜索调用点', '检查签名', '运行测试'] },
      },
      claims: [{
        type: 'strategy',
        content: { rule: '工具调用成功不代表迁移完成。' },
      }],
    }, {
      id: 'exp-2',
      title: '争议经验',
      status: 'contested',
      summary: '存在反例，谨慎参考。',
      version: { content: {} },
      claims: [],
    }],
  });
  assert.match(result.user, /历史经验/);
  assert.match(result.user, /非当前事实证据/);
  assert.match(result.user, /接口迁移经验/);
  assert.match(result.user, /争议中，仅作为风险提示/);
  assert.deepEqual(result.experienceIds, ['exp-1', 'exp-2']);
  assert.match(result.system, /历史经验不是当前任务的事实证据/);
});

test('Experience context respects its independent character budget', () => {
  const manager = createDefaultContextManager({ maxExperienceChars: 120 });
  const result = manager.assemble({
    question: 'test',
    experiences: Array.from({ length: 5 }, (_, index) => ({
      id: `exp-${index}`,
      title: `Experience ${index}`,
      status: 'supported',
      summary: 'x'.repeat(500),
      version: { content: {} },
      claims: [],
    })),
  });
  assert.ok(result.experienceIds.length < 5);
  assert.ok(result.user.length < 1000);
});
