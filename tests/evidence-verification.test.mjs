import test from 'node:test';
import assert from 'node:assert/strict';

import { verifyAnswer } from '../src/core/verifier.js';

function evidence(file, content) {
  return [{
    evidenceId: 'E1',
    chunkId: 'c1',
    fileId: 'f1',
    file,
    locator: '1-3',
    quote: content,
    content,
  }];
}

function citation() {
  return [{
    evidenceId: 'E1',
    chunkId: 'c1',
    file: 'test.pdf',
    locator: '1-3',
    quote: 'PDF-MARKER',
  }];
}

test('P0-4：真实引用不等于支持回答，文件名不符时不得 verified', () => {
  const result = verifyAnswer({
    question: 'test.docx 写了什么？',
    answer: '这是 PDF 的内容 [test.pdf:1-3]',
    evidence: evidence('test.pdf', 'PDF-MARKER'),
    citations: citation(),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.dimensions.citationIntegrity.status, 'valid');
  assert.equal(result.dimensions.answerSupport.status, 'unsupported');
  assert.equal(result.dimensions.answerSupport.requiredFile, 'test.docx');
});

test('P0-4：问题中的唯一标识未出现在证据中时不得 verified', () => {
  const result = verifyAnswer({
    question: 'A-MD-MARKER 是什么？',
    answer: '这是 B 的内容 [docs/b.md:1-3]',
    evidence: evidence('docs/b.md', 'B-MD-MARKER'),
    citations: [{
      evidenceId: 'E1',
      chunkId: 'c1',
      file: 'docs/b.md',
      locator: '1-3',
      quote: 'B-MD-MARKER',
    }],
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.dimensions.answerSupport.status, 'unsupported');
  assert.equal(result.dimensions.answerSupport.requiredIdentifier, 'A-MD-MARKER');
});

test('P0-4：Target Binding 必须对应指定目标文件', () => {
  const result = verifyAnswer({
    question: 't.md 写了什么？',
    answer: '这是测试脚本 [probe.mjs:1-3]',
    evidence: evidence('probe.mjs', 't.md 的测试脚本内容'),
    citations: [{
      evidenceId: 'E1', chunkId: 'c1', file: 'probe.mjs', locator: '1-3', quote: 't.md 的测试脚本内容',
    }],
    target: 't.md',
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.dimensions.targetBinding.status, 'invalid');
  assert.equal(result.dimensions.targetBinding.target, 't.md');
  assert.deepEqual(result.dimensions.targetBinding.evidenceFiles, ['probe.mjs']);
});

test('P0-4：来源失效时不得 verified；来源当前且文件名匹配才允许 verified', () => {
  const invalid = verifyAnswer({
    question: 't.md 写了什么？',
    answer: '蓝色纸飞机 [t.md:1-6]',
    evidence: evidence('t.md', '蓝色纸飞机'),
    citations: [{
      evidenceId: 'E1', chunkId: 'c1', file: 't.md', locator: '1-6', quote: '蓝色纸飞机',
    }],
    sourceValidity: {
      status: 'invalid',
      checked: [{ file: 't.md', status: 'MODIFIED' }],
      invalid: [{ file: 't.md', status: 'MODIFIED' }],
    },
  });
  assert.equal(invalid.status, 'partial');
  assert.equal(invalid.dimensions.sourceValidity.status, 'invalid');

  const valid = verifyAnswer({
    question: 't.md 写了什么？',
    answer: '蓝色纸飞机 [t.md:1-6]',
    evidence: evidence('t.md', '蓝色纸飞机'),
    citations: [{
      evidenceId: 'E1', chunkId: 'c1', file: 't.md', locator: '1-6', quote: '蓝色纸飞机',
    }],
    sourceValidity: {
      status: 'valid',
      checked: [{ file: 't.md', status: 'CURRENT' }],
      invalid: [],
    },
  });
  assert.equal(valid.status, 'verified');
  assert.equal(valid.dimensions.answerSupport.status, 'supported');
});
