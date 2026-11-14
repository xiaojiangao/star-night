import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyQuestion } from '../src/core/intent-router.js';

test('P0：文件枚举、文件元数据、指定文件读取与开放问答分流', () => {
  const enumeration = [
    ['项目中有哪些 md 文件？', ['.md', '.markdown', '.mdx']],
    ['项目中有哪些 doc 文件？', ['.doc', '.docx']],
    ['列出全部文件。', null],
    ['列出所有 Word 文档。', ['.doc', '.docx']],
    ['项目一共有多少文件？', null],
    ['md有哪些', ['.md', '.markdown', '.mdx']],
    ['doc 有哪些', ['.doc', '.docx']],
  ];
  for (const [question, extensions] of enumeration) {
    const intent = classifyQuestion(question);
    assert.equal(intent.kind, 'file-enumeration', question);
    assert.deepEqual(intent.extensions, extensions, question);
  }

  assert.equal(classifyQuestion('项目一共有多少文件？').countOnly, true);
  assert.equal(classifyQuestion('列出全部文件。').countOnly, false);

  assert.deepEqual(classifyQuestion('t.md 是否存在？'), {
    kind: 'file-metadata', fileName: 't.md',
  });
  assert.deepEqual(classifyQuestion('t.md 在哪里？'), {
    kind: 'file-metadata', fileName: 't.md',
  });
  assert.deepEqual(classifyQuestion('t.md 是否已经索引？'), {
    kind: 'file-metadata', fileName: 't.md',
  });
  assert.deepEqual(classifyQuestion('t.md 有多少个 Chunk？'), {
    kind: 'file-metadata', fileName: 't.md',
  });
  assert.deepEqual(classifyQuestion('t.md 写了什么？'), {
    kind: 'file-content', fileName: 't.md',
  });
  assert.deepEqual(classifyQuestion('test.docx 写了什么？'), {
    kind: 'file-content', fileName: 'test.docx',
  });

  assert.equal(classifyQuestion('你是什么模型？').kind, 'runtime-metadata');
  assert.equal(classifyQuestion('支付回调怎么验签？').kind, 'knowledge');
  assert.equal(classifyQuestion('有哪些支付相关的资料？').kind, 'knowledge');
  assert.equal(classifyQuestion('解释这段选中的内容').kind, 'knowledge');

  // The active file can supply the filename when the question says "写了什么".
  assert.deepEqual(
    classifyQuestion('写了什么？', { fileName: 'docs/a.md' }),
    { kind: 'file-content', fileName: 'docs/a.md' },
  );
});
