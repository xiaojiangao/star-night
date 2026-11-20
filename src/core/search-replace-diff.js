import { createHash } from 'node:crypto';

export class SearchReplaceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SearchReplaceError';
    this.code = code;
  }
}

export function textHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

/**
 * Apply model-authored search/replace operations to one file. This layer owns
 * patch construction and integrity checks; the model never writes unified diff
 * syntax and never decides where an ambiguous search should apply.
 */
function withLineEnding(text, eol) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  return eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
}

export function applySearchReplaceEdits({
  path,
  before,
  fileHash = null,
  edits,
} = {}) {
  const source = String(before ?? '');
  if (fileHash != null && String(fileHash) !== textHash(source)) {
    throw new SearchReplaceError(
      'FILE_HASH_MISMATCH',
      `${path} 的搜索/替换基线哈希与读取时不一致。`,
    );
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new SearchReplaceError('EDITS_REQUIRED', `${path} 没有提供 Search/Replace 操作。`);
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const matches = [];
  for (const edit of edits) {
    const search = withLineEnding(edit?.search, eol);
    const replace = withLineEnding(edit?.replace, eol);
    if (!search) {
      throw new SearchReplaceError('SEARCH_EMPTY', `${path} 存在空的 search 文本。`);
    }
    const occurrences = source.split(search).length - 1;
    if (occurrences === 0) {
      throw new SearchReplaceError(
        'SEARCH_NOT_FOUND',
        `${path} 的 search 文本未找到：${search.slice(0, 80)}`,
      );
    }
    if (occurrences > 1) {
      throw new SearchReplaceError(
        'SEARCH_NOT_UNIQUE',
        `${path} 的 search 文本匹配 ${occurrences} 次：${search.slice(0, 80)}`,
      );
    }
    matches.push({
      index: source.indexOf(search),
      length: search.length,
      search,
      replace,
      reason: edit?.reason ? String(edit.reason).slice(0, 500) : null,
    });
  }
  matches.sort((a, b) => a.index - b.index);
  for (let index = 1; index < matches.length; index += 1) {
    if (matches[index].index < matches[index - 1].index + matches[index - 1].length) {
      throw new SearchReplaceError(
        'EDITS_OVERLAP',
        `${path} 的 Search/Replace 操作范围重叠。`,
      );
    }
  }
  let content = source;
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index];
    content = `${content.slice(0, match.index)}${match.replace}${content.slice(match.index + match.length)}`;
  }
  if (content === source) {
    throw new SearchReplaceError('NO_CHANGES', `${path} 的 Search/Replace 没有产生变化。`);
  }
  return {
    after: content,
    applied: matches.map((match) => ({
      search: match.search.slice(0, 200),
      replace: match.replace.slice(0, 200),
      reason: match.reason,
      index: match.index,
    })),
  };
}

function contextLines(lines, start, end) {
  return lines.slice(Math.max(0, start), Math.min(lines.length, end));
}

function buildSingleHunkDiff(path, beforeText, afterText) {
  const beforeLines = beforeText.split('\n');
  const afterLines = afterText.split('\n');
  let prefix = 0;
  while (
    prefix < beforeLines.length
    && prefix < afterLines.length
    && beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const beforeChanged = beforeLines.slice(prefix, beforeLines.length - suffix);
  const afterChanged = afterLines.slice(prefix, afterLines.length - suffix);
  if (!beforeChanged.length && !afterChanged.length) {
    throw new SearchReplaceError('NO_CHANGES', `${path} 的修改前后内容一致。`);
  }
  const beforeContext = contextLines(beforeLines, prefix - 3, prefix);
  const afterContext = contextLines(beforeLines, beforeLines.length - suffix, beforeLines.length - suffix + 3);
  const oldStart = Math.max(1, prefix - beforeContext.length + 1);
  const oldCount = beforeContext.length + beforeChanged.length + afterContext.length;
  const newCount = beforeContext.length + afterChanged.length + afterContext.length;
  const lines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldStart},${oldCount} +${oldStart},${newCount} @@`,
    ...beforeContext.map((line) => ` ${line}`),
    ...beforeChanged.map((line) => `-${line}`),
    ...afterChanged.map((line) => `+${line}`),
    ...afterContext.map((line) => ` ${line}`),
  ];
  return `${lines.join('\n')}\n`;
}

function lineOperations(beforeLines, afterLines) {
  const n = beforeLines.length;
  const m = afterLines.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = beforeLines[i] === afterLines[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({ tag: ' ', text: beforeLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ tag: '-', text: beforeLines[i] });
      i += 1;
    } else {
      ops.push({ tag: '+', text: afterLines[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ tag: '-', text: beforeLines[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ tag: '+', text: afterLines[j] });
    j += 1;
  }
  return ops;
}

function hunksFromOperations(ops) {
  const changed = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].tag !== ' ') changed.push(index);
  }
  if (!changed.length) return [];
  const ranges = [];
  for (const index of changed) {
    const start = Math.max(0, index - 3);
    const end = Math.min(ops.length, index + 4);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 3) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  const hunks = [];
  let oldLine = 1;
  let newLine = 1;
  let cursor = 0;
  for (const range of ranges) {
    while (cursor < range.start) {
      if (ops[cursor].tag !== '+') oldLine += 1;
      if (ops[cursor].tag !== '-') newLine += 1;
      cursor += 1;
    }
    const slice = ops.slice(range.start, range.end);
    const oldCount = slice.filter((op) => op.tag !== '+').length;
    const newCount = slice.filter((op) => op.tag !== '-').length;
    hunks.push({
      oldStart: oldCount === 0 ? oldLine - 1 : oldLine,
      newStart: newCount === 0 ? newLine - 1 : newLine,
      oldCount,
      newCount,
      ops: slice,
    });
    for (const op of slice) {
      if (op.tag !== '+') oldLine += 1;
      if (op.tag !== '-') newLine += 1;
    }
    cursor = range.end;
  }
  return hunks;
}

/**
 * Build a valid unified diff from actual before/after text. Hunk headers are
 * derived locally; model-provided line numbers are never trusted.
 */
export function buildUnifiedDiffFromContents(path, before, after) {
  const beforeText = String(before ?? '').replace(/\r\n/g, '\n');
  const afterText = String(after ?? '').replace(/\r\n/g, '\n');
  if (beforeText === afterText) {
    throw new SearchReplaceError('NO_CHANGES', `${path} 的修改前后内容一致。`);
  }
  const beforeLines = beforeText.split('\n');
  const afterLines = afterText.split('\n');
  if (beforeLines.length > 2000 || afterLines.length > 2000) {
    return buildSingleHunkDiff(path, beforeText, afterText);
  }
  const ops = lineOperations(beforeLines, afterLines);
  const hunks = hunksFromOperations(ops);
  if (!hunks.length) {
    throw new SearchReplaceError('NO_CHANGES', `${path} 的修改前后内容一致。`);
  }
  const lines = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
    for (const op of hunk.ops) lines.push(`${op.tag}${op.text}`);
  }
  return `${lines.join('\n')}\n`;
}
