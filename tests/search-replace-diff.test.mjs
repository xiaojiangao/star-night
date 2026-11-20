import test from 'node:test';
import assert from 'node:assert/strict';

import { parseUnifiedDiff } from '../src/core/candidate-diff-service.js';
import {
  applySearchReplaceEdits,
  buildUnifiedDiffFromContents,
  SearchReplaceError,
  textHash,
} from '../src/core/search-replace-diff.js';

test('Search/Replace：唯一匹配、哈希绑定并应用操作', () => {
  const before = 'alpha\nbeta\ngamma\n';
  const result = applySearchReplaceEdits({
    path: 'src/example.js',
    before,
    fileHash: textHash(before),
    edits: [{ search: 'beta', replace: 'BETA', reason: 'rename' }],
  });
  assert.equal(result.after, 'alpha\nBETA\ngamma\n');
  assert.equal(result.applied.length, 1);
});

test('Search/Replace：文件哈希不一致、未找到、非唯一和空操作都失败', () => {
  const before = 'alpha\nbeta\ngamma\n';
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before,
      fileHash: textHash('different'),
      edits: [{ search: 'beta', replace: 'BETA' }],
    }),
    (err) => err instanceof SearchReplaceError && err.code === 'FILE_HASH_MISMATCH',
  );
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before,
      edits: [{ search: 'missing', replace: 'x' }],
    }),
    (err) => err.code === 'SEARCH_NOT_FOUND',
  );
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before: 'same\nsame\n',
      edits: [{ search: 'same', replace: 'x' }],
    }),
    (err) => err.code === 'SEARCH_NOT_UNIQUE',
  );
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before,
      edits: [{ search: 'beta', replace: 'beta' }],
    }),
    (err) => err.code === 'NO_CHANGES',
  );
});

test('Search/Replace：多个操作不能重叠，也不能依赖前一个操作生成新匹配', () => {
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before: 'abcdef',
      edits: [
        { search: 'abc', replace: 'x' },
        { search: 'cde', replace: 'y' },
      ],
    }),
    (err) => err.code === 'EDITS_OVERLAP',
  );
  assert.throws(
    () => applySearchReplaceEdits({
      path: 'src/example.js',
      before: 'abcdef',
      edits: [
        { search: 'abc', replace: 'xyz' },
        { search: 'xyz', replace: '123' },
      ],
    }),
    (err) => err.code === 'SEARCH_NOT_FOUND',
  );
  const result = applySearchReplaceEdits({
    path: 'src/example.js',
    before: 'abc def',
    edits: [
      { search: 'abc', replace: 'x' },
      { search: 'def', replace: 'y' },
    ],
  });
  assert.equal(result.after, 'x y');
});

test('Search/Replace：CRLF 文件接受 LF 形式的 search/replace', () => {
  const before = 'alpha\r\nbeta\r\ngamma\r\n';
  const result = applySearchReplaceEdits({
    path: 'src/example.js',
    before,
    fileHash: textHash(before),
    edits: [{ search: 'beta\ngamma', replace: 'BETA\nGAMMA' }],
  });
  assert.equal(result.after, 'alpha\r\nBETA\r\nGAMMA\r\n');
});

test('Search/Replace：系统生成的 unified diff 可被现有解析器还原', () => {
  const before = 'alpha\nbeta\ngamma\ndelta\n';
  const after = 'alpha\nBETA\ngamma\nDELTA\n';
  const diff = buildUnifiedDiffFromContents('src/example.js', before, after);
  const parsed = parseUnifiedDiff('src/example.js', diff, before);
  assert.equal(parsed.before, before);
  assert.equal(parsed.after, after);
  assert.match(diff, /^--- a\/src\/example\.js/m);
  assert.match(diff, /^\+\+\+ b\/src\/example\.js/m);
});
