import { randomUUID } from 'node:crypto';

import { scanForInjection } from './injection.js';

/**
 * Lightweight code-relationship evidence.
 *
 * This is deliberately not a code knowledge graph and not an AST service. It
 * extracts the relationships that make an answer auditable — definitions,
 * call sites, caller/callee, parameters, route literals and imports — with
 * enough precision to cite file and line numbers. It never executes code and
 * never infers behaviour that is not written in the source.
 */

const TEST_PATH = /(^|\/)(tests?|__tests__|specs?|fixtures?|mocks?)(\/|$)|\.(test|spec)\.[^./]+$/i;
const DESIGN_PATH = /(^|\/)docs?(\/|$)|\.(md|markdown|mdx|rst|adoc|txt)$/i;

const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.py',
  '.go', '.rs', '.java', '.kt', '.kts', '.c', '.h', '.cpp', '.hpp', '.cc',
  '.cs', '.rb', '.php', '.swift', '.sh', '.bash', '.zsh', '.ps1', '.lua',
]);

const BARE_CALL_EXCLUDES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof',
  'instanceof', 'delete', 'void', 'yield', 'await', 'new', 'import',
  'function', 'class', 'super', 'do', 'else', 'try', 'finally', 'throw',
  'case', 'default', 'in', 'of', 'this', 'constructor', 'require',
]);

const METHOD_NAME_EXCLUDES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof',
  'function', 'class', 'do', 'else', 'try', 'finally', 'throw', 'case',
  'default', 'new', 'super', 'constructor',
]);

const QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'how', 'what', 'why', 'when', 'where', 'which',
  'does', 'did', 'this', 'that', 'from', 'with', 'into', 'about',
  'please', 'explain', 'show', 'find', 'code', 'file', 'files', 'project',
  'startnight',
]);

function normalizeText(input) {
  return String(input ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
}

function normalizeSpace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function cap(value, max) {
  const text = normalizeSpace(value);
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

export function classifyEvidenceSource(relPath) {
  const rel = String(relPath ?? '').replace(/\\/g, '/').toLowerCase();
  if (TEST_PATH.test(rel)) return 'test';
  if (DESIGN_PATH.test(rel)) return 'design';
  return 'production';
}

export function isCodePath(relPath) {
  const match = String(relPath ?? '').toLowerCase().match(/\.[a-z0-9]+$/);
  return Boolean(match && CODE_EXTENSIONS.has(match[0]));
}

/**
 * Replace comments and string literals with spaces while preserving length.
 * Every later index can therefore be mapped back onto the original source.
 */
const REGEX_PRECEDING = new Set('([{=,:;!&|?+-*%^~<>'.split(''));
const REGEX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'typeof', 'instanceof', 'in', 'of', 'new',
  'delete', 'void', 'yield', 'await',
]);

function previousCodeToken(text, index) {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(text[cursor])) cursor -= 1;
  if (cursor < 0) return { char: '', word: '' };
  const char = text[cursor];
  let start = cursor;
  while (start >= 0 && /[\w$]/.test(text[start])) start -= 1;
  return { char, word: text.slice(start + 1, cursor + 1) };
}

function looksLikeRegexStart(text, index) {
  const { char, word } = previousCodeToken(text, index);
  if (!char) return true;
  if (REGEX_PRECEDING.has(char)) return true;
  return REGEX_KEYWORDS.has(word);
}

function maskRegexLiteral(out, text, index) {
  out[index] = ' ';
  let cursor = index + 1;
  let inClass = false;
  while (cursor < out.length) {
    const char = text[cursor];
    if (char === '\\') {
      out[cursor] = ' ';
      if (cursor + 1 < out.length) out[cursor + 1] = ' ';
      cursor += 2;
      continue;
    }
    if (char === '\n') break;
    if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) {
      out[cursor] = ' ';
      cursor += 1;
      while (cursor < out.length && /[a-z]/i.test(text[cursor])) {
        out[cursor] = ' ';
        cursor += 1;
      }
      return cursor;
    }
    out[cursor] = ' ';
    cursor += 1;
  }
  return cursor;
}

function maskSource(text) {
  const out = text.split('');
  let index = 0;
  let state = 'code';
  let quote = '';

  while (index < out.length) {
    const char = text[index];
    const next = text[index + 1];

    if (state === 'code') {
      if (char === '/' && next === '/') {
        out[index] = ' ';
        out[index + 1] = ' ';
        index += 2;
        state = 'line-comment';
        continue;
      }
      if (char === '/' && next === '*') {
        out[index] = ' ';
        out[index + 1] = ' ';
        index += 2;
        state = 'block-comment';
        continue;
      }
      if (char === '/' && looksLikeRegexStart(text, index)) {
        index = maskRegexLiteral(out, text, index);
        continue;
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char;
        out[index] = ' ';
        index += 1;
        state = 'string';
        continue;
      }
      index += 1;
      continue;
    }

    if (state === 'line-comment') {
      if (char === '\n') state = 'code';
      else out[index] = ' ';
      index += 1;
      continue;
    }

    if (state === 'block-comment') {
      if (char === '*' && next === '/') {
        out[index] = ' ';
        out[index + 1] = ' ';
        index += 2;
        state = 'code';
      } else {
        if (char !== '\n') out[index] = ' ';
        index += 1;
      }
      continue;
    }

    // String / template literal.
    if (char === '\\') {
      out[index] = ' ';
      if (index + 1 < out.length) out[index + 1] = ' ';
      index += 2;
      continue;
    }
    if (char === quote) {
      out[index] = ' ';
      index += 1;
      state = 'code';
      continue;
    }
    if (char === '\n') {
      // Preserve line structure even inside template literals so every
      // extracted relation keeps the source line number.
      if (quote !== '`') state = 'code';
      index += 1;
      continue;
    }
    out[index] = ' ';
    index += 1;
  }

  return out.join('');
}

function buildLineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
}

function lineOf(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineStarts[mid] <= offset) low = mid + 1;
    else high = mid - 1;
  }
  return Math.max(1, high + 1);
}

function matchDelimiter(masked, openIndex, open = '(', close = ')') {
  let depth = 0;
  for (let index = openIndex; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function skipSpace(text, index) {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
  return cursor;
}

function statementEnd(masked, from) {
  for (let index = from; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === ';' || char === '\n') return index;
  }
  return masked.length - 1;
}

function collectReturns(masked, source, startOffset, endOffset) {
  const slice = masked.slice(startOffset, endOffset);
  const values = [];
  for (const match of slice.matchAll(/\breturn\b([^\n;]{1,180})/g)) {
    const value = normalizeSpace(source.slice(
      startOffset + match.index + match[0].length - match[1].length,
      startOffset + match.index + match[0].length,
    ));
    if (value) values.push(value);
    if (values.length >= 3) break;
  }
  return cap(values.join(' | '), 240);
}

function importedNames(specifier, modulePath, lineNo) {
  const imports = [];
  for (const entry of String(specifier ?? '').split(',')) {
    const parts = entry.trim().split(/\s+as\s+/);
    if (!parts[0]) continue;
    imports.push({
      localName: parts[1] ?? parts[0],
      importedName: parts[0],
      modulePath,
      line: lineNo,
    });
  }
  return imports;
}

function extractImports(source) {
  const imports = [];
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNo = index + 1;

    // Import declarations may span multiple lines. Join the statement before
    // parsing so destructured imports keep their real module edge.
    if (/^\s*import\b/.test(line) && !/^\s*import\s*[.(]/.test(line)) {
      let statement = line.trim();
      let end = index;
      while (
        end + 1 < lines.length
        && !/\bfrom\s+['"][^'"]+['"]/.test(statement)
        && !/^\s*import\s+['"][^'"]+['"]/.test(statement)
        && end - index < 30
      ) {
        end += 1;
        statement += ` ${lines[end].trim()}`;
      }
      index = end;

      let match = statement.match(/^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/);
      if (match) {
        imports.push({
          localName: match[1], importedName: '*', modulePath: match[2], line: lineNo,
        });
        continue;
      }
      match = statement.match(/^\s*import\s+([A-Za-z_$][\w$]*)\s*(?:,\s*\{([^}]*)\})?\s+from\s+['"]([^'"]+)['"]/);
      if (match) {
        imports.push({
          localName: match[1], importedName: 'default', modulePath: match[3], line: lineNo,
        });
        if (match[2]) imports.push(...importedNames(match[2], match[3], lineNo));
        continue;
      }
      match = statement.match(/^\s*import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/);
      if (match) {
        imports.push(...importedNames(match[1], match[2], lineNo));
        continue;
      }
      // Side-effect import: import './module.js';
      if (/^\s*import\s+['"][^'"]+['"]/.test(statement)) continue;
    }

    const requireMatch = line.match(/(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/);
    if (requireMatch) {
      for (const entry of requireMatch[1].split(',')) {
        const parts = entry.trim().split(/\s*:\s*/);
        if (!parts[0]) continue;
        imports.push({
          localName: parts[1] ?? parts[0],
          importedName: parts[0],
          modulePath: requireMatch[2],
          line: lineNo,
        });
      }
    }
  }
  return imports;
}

function extractRoutes(source, lineStarts) {
  const routes = [];
  const seen = new Set();
  const pattern = /['"`](\/[A-Za-z0-9_\-./:{}*$]+)['"`]/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1].replace(/[.,;:]+$/, '');
    if (name.length < 4 || name.startsWith('//')) continue;
    if (!/^\/[A-Za-z0-9_\-./:{}*$]+$/.test(name)) continue;
    const line = lineOf(lineStarts, match.index);
    const key = `${line}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ name, line });
  }
  return routes;
}

function addSymbol(symbols, entry) {
  const key = `${entry.kind}:${entry.name}:${entry.line}:${entry.owner ?? ''}`;
  if (symbols.some((item) => item.key === key)) return;
  symbols.push({ ...entry, key });
}

/**
 * Extract definitions, calls, imports and route literals from one source file.
 * The result is plain data and is safe to postMessage between threads.
 */
export function extractCodeRelations(text, relPath) {
  const source = normalizeText(text);
  const masked = maskSource(source);
  const lineStarts = buildLineStarts(source);
  const sourceKind = classifyEvidenceSource(relPath);
  const symbols = [];
  const calls = [];
  const imports = extractImports(source);
  const routes = extractRoutes(source, lineStarts);

  const definitionParens = new Set();

  const registerDefinition = ({
    name, kind, owner = null, paramsOpen, paramsClose, bodyOpen, bodyEnd, startIndex,
  }) => {
    if (paramsOpen != null) {
      if (definitionParens.has(paramsOpen)) return;
      definitionParens.add(paramsOpen);
    }
    const line = lineOf(lineStarts, startIndex);
    const endLine = bodyEnd != null ? lineOf(lineStarts, bodyEnd) : line;
    const params = paramsOpen != null && paramsClose > paramsOpen
      ? cap(source.slice(paramsOpen + 1, paramsClose), 220)
      : '';
    addSymbol(symbols, {
      name,
      kind,
      owner,
      line,
      endLine,
      params,
      returns: collectReturns(masked, source, startIndex, bodyEnd ?? statementEnd(masked, startIndex)),
      sourceKind,
    });
  };

  const bodyAfterArrow = (arrowIndex) => {
    let cursor = skipSpace(masked, arrowIndex + 2);
    if (masked[cursor] === '{') {
      const close = matchDelimiter(masked, cursor, '{', '}');
      return { bodyOpen: cursor, bodyEnd: close >= 0 ? close : statementEnd(masked, cursor) };
    }
    return { bodyOpen: null, bodyEnd: statementEnd(masked, cursor) };
  };

  const bodyAfterParen = (closeIndex, expectArrow) => {
    let cursor = skipSpace(masked, closeIndex + 1);
    if (expectArrow && masked[cursor] === '=' && masked[cursor + 1] === '>') {
      return bodyAfterArrow(cursor);
    }
    // TypeScript return annotations sit between `)` and `{`.
    let probe = cursor;
    while (probe < masked.length && probe < cursor + 240) {
      if (masked[probe] === '{') {
        const close = matchDelimiter(masked, probe, '{', '}');
        return { bodyOpen: probe, bodyEnd: close >= 0 ? close : statementEnd(masked, probe) };
      }
      if (masked[probe] === ';' || masked[probe] === '\n') break;
      probe += 1;
    }
    return null;
  };

  // function declarations / expressions
  const functionPattern = /(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g;
  for (const match of masked.matchAll(functionPattern)) {
    const open = match.index + match[0].lastIndexOf('(');
    const close = matchDelimiter(masked, open);
    if (close < 0) continue;
    const body = bodyAfterParen(close, false);
    registerDefinition({
      name: match[1],
      kind: 'function',
      paramsOpen: open,
      paramsClose: close,
      bodyOpen: body?.bodyOpen ?? null,
      bodyEnd: body?.bodyEnd ?? null,
      startIndex: match.index + match[0].indexOf('function'),
    });
  }

  // const f = (args) => ...
  const arrowPattern = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g;
  for (const match of masked.matchAll(arrowPattern)) {
    const open = match.index + match[0].lastIndexOf('(');
    const close = matchDelimiter(masked, open);
    if (close < 0) continue;
    const cursor = skipSpace(masked, close + 1);
    if (masked[cursor] !== '=' || masked[cursor + 1] !== '>') continue;
    const body = bodyAfterArrow(cursor);
    registerDefinition({
      name: match[1],
      kind: 'function',
      paramsOpen: open,
      paramsClose: close,
      bodyOpen: body.bodyOpen,
      bodyEnd: body.bodyEnd,
      startIndex: match.index,
    });
  }

  // const f = function (args) { ... }
  const functionAssignPattern = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\s*\(/g;
  for (const match of masked.matchAll(functionAssignPattern)) {
    const open = match.index + match[0].lastIndexOf('(');
    const close = matchDelimiter(masked, open);
    if (close < 0) continue;
    const body = bodyAfterParen(close, false);
    registerDefinition({
      name: match[1],
      kind: 'function',
      paramsOpen: open,
      paramsClose: close,
      bodyOpen: body?.bodyOpen ?? null,
      bodyEnd: body?.bodyEnd ?? null,
      startIndex: match.index,
    });
  }

  // Single-parameter arrow: const f = value => ...
  const shortArrowPattern = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/g;
  for (const match of masked.matchAll(shortArrowPattern)) {
    if (BARE_CALL_EXCLUDES.has(match[2])) continue;
    const arrow = match.index + match[0].lastIndexOf('=>');
    const body = bodyAfterArrow(arrow);
    registerDefinition({
      name: match[1],
      kind: 'function',
      paramsOpen: null,
      paramsClose: null,
      bodyOpen: body.bodyOpen,
      bodyEnd: body.bodyEnd,
      startIndex: match.index,
    });
  }

  // class declarations and their body ranges
  const classPattern = /(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/g;
  const classRanges = [];
  for (const match of masked.matchAll(classPattern)) {
    let cursor = skipSpace(masked, match.index + match[0].length);
    // Skip `extends X` / `implements X`.
    while (cursor < masked.length && masked[cursor] !== '{') {
      if (masked[cursor] === '\n' || masked[cursor] === ';') break;
      cursor += 1;
    }
    if (masked[cursor] !== '{') continue;
    const close = matchDelimiter(masked, cursor, '{', '}');
    if (close < 0) continue;
    const line = lineOf(lineStarts, match.index + match[0].indexOf('class'));
    addSymbol(symbols, {
      name: match[1],
      kind: 'class',
      owner: null,
      line,
      endLine: lineOf(lineStarts, close),
      params: '',
      returns: '',
      sourceKind,
    });
    classRanges.push({
      name: match[1], line, bodyOpen: cursor, bodyClose: close,
    });
  }

  // methods inside class bodies
  for (const range of classRanges) {
    const startLine = range.line;
    const endLine = lineOf(lineStarts, range.bodyClose);
    for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
      const lineStart = lineStarts[lineNo - 1];
      const lineEnd = lineNo < lineStarts.length ? lineStarts[lineNo] : source.length;
      // A one-line class (`class X { run() {} }`) starts its body on the
      // declaration line; skip the class header before matching methods.
      const scanStart = lineNo === startLine
        ? Math.max(lineStart, range.bodyOpen + 1)
        : lineStart;
      if (scanStart >= lineEnd) continue;
      const lineMasked = masked.slice(scanStart, lineEnd);
      const methodMatch = lineMasked.match(/^[ \t]*(?:(?:static|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\(/);
      if (!methodMatch) continue;
      const name = methodMatch[1];
      if (METHOD_NAME_EXCLUDES.has(name)) continue;
      const open = scanStart + methodMatch[0].lastIndexOf('(');
      if (open < range.bodyOpen || open > range.bodyClose) continue;
      // A field assignment or a chained call is not a method declaration.
      if (/=\s*(?:async\s*)?(?:\(|[A-Za-z_$])/.test(lineMasked.slice(0, methodMatch[0].indexOf(name)))) continue;
      const close = matchDelimiter(masked, open);
      if (close < 0) continue;
      const body = bodyAfterParen(close, false);
      if (!body) continue;
      registerDefinition({
        name,
        kind: 'method',
        owner: range.name,
        paramsOpen: open,
        paramsClose: close,
        bodyOpen: body.bodyOpen,
        bodyEnd: body.bodyEnd,
        startIndex: lineStart,
      });
    }
  }

  // Calls. Member calls first, then bare calls; keywords and definition names
  // are filtered so `function f(` is not reported as f calling itself.
  const callSeen = new Set();
  const lines = masked.split('\n');
  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const lineNo = lineIndex + 1;
    const lineCalls = [];
    for (const match of line.matchAll(/([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
      lineCalls.push({
        receiver: match[1],
        callee: match[2],
        open: offset + match.index + match[0].lastIndexOf('('),
        start: match.index,
      });
    }
    for (const match of line.matchAll(/(?<![\w$.\]])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const callee = match[1];
      if (BARE_CALL_EXCLUDES.has(callee)) continue;
      lineCalls.push({
        receiver: null,
        callee,
        open: offset + match.index + match[0].lastIndexOf('('),
        start: match.index,
      });
    }

    for (const call of lineCalls) {
      if (definitionParens.has(call.open)) continue;
      if (call.receiver && BARE_CALL_EXCLUDES.has(call.receiver)) continue;
      const key = `${lineNo}:${call.receiver ?? ''}:${call.callee}`;
      if (callSeen.has(key)) continue;
      callSeen.add(key);

      const caller = symbols
        .filter((symbol) => (
          (symbol.kind === 'function' || symbol.kind === 'method')
          && symbol.line <= lineNo
          && symbol.endLine >= lineNo
        ))
        .sort((a, b) => b.line - a.line)[0];

      const close = matchDelimiter(masked, call.open);
      const args = close > call.open
        ? cap(source.slice(call.open + 1, close), 200)
        : '';

      let receiverType = null;
      if (call.receiver) {
        // Search the whole file before the call: a router/provider instance is
        // often constructed in a different function than the one using it.
        const before = masked.slice(0, lineStarts[lineNo - 1] ?? masked.length);
        const assignments = [...before.matchAll(
          new RegExp(`(?:const|let|var)\\s+${call.receiver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:new\\s+)?([A-Za-z_$][\\w$]*)\\s*\\(`, 'g'),
        )];
        receiverType = assignments.length ? assignments[assignments.length - 1][1] : null;
      }

      calls.push({
        caller: caller?.name ?? '<module>',
        callerKind: caller?.kind ?? 'module',
        callerOwner: caller?.owner ?? null,
        callee: call.callee,
        receiver: call.receiver,
        receiverType,
        args,
        line: lineNo,
        sourceKind,
      });
    }
    offset += line.length + 1;
  }

  return {
    sourceKind,
    symbols: symbols.map(({ key, ...symbol }) => symbol),
    calls,
    imports,
    routes,
  };
}

export function writeCodeRelations(db, fileId, relations) {
  db.prepare('DELETE FROM code_symbols WHERE file_id = ?').run(fileId);
  db.prepare('DELETE FROM code_calls WHERE file_id = ?').run(fileId);
  db.prepare('DELETE FROM code_imports WHERE file_id = ?').run(fileId);
  if (!relations) return;

  const insertSymbol = db.prepare(`
    INSERT INTO code_symbols
      (id, file_id, name, kind, owner, line, end_line, params, returns, source_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertCall = db.prepare(`
    INSERT INTO code_calls
      (id, file_id, caller, caller_kind, caller_owner, callee, receiver, receiver_type, args, line, source_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertImport = db.prepare(`
    INSERT INTO code_imports
      (id, file_id, local_name, imported_name, module_path, line, source_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const symbol of relations.symbols ?? []) {
    insertSymbol.run(
      randomUUID(), fileId, symbol.name, symbol.kind, symbol.owner ?? null,
      symbol.line, symbol.endLine ?? symbol.line, symbol.params ?? '', symbol.returns ?? '',
      symbol.sourceKind,
    );
  }
  for (const call of relations.calls ?? []) {
    insertCall.run(
      randomUUID(), fileId, call.caller, call.callerKind, call.callerOwner ?? null, call.callee,
      call.receiver ?? null, call.receiverType ?? null, call.args ?? '', call.line, call.sourceKind,
    );
  }
  for (const route of relations.routes ?? []) {
    insertSymbol.run(
      randomUUID(), fileId, route.name, 'route', null, route.line, route.line, '', '',
      relations.sourceKind,
    );
  }
  for (const item of relations.imports ?? []) {
    insertImport.run(
      randomUUID(), fileId, item.localName, item.importedName, item.modulePath,
      item.line, relations.sourceKind,
    );
  }
}

export function deleteCodeRelations(db, fileId) {
  db.prepare('DELETE FROM code_symbols WHERE file_id = ?').run(fileId);
  db.prepare('DELETE FROM code_calls WHERE file_id = ?').run(fileId);
  db.prepare('DELETE FROM code_imports WHERE file_id = ?').run(fileId);
}

export function normalizeModuleName(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/\.[^.]+$/, '')
    .split('/')
    .pop()
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function queryIdentifiers(question) {
  const text = String(question ?? '');
  const routes = new Set();
  for (const match of text.matchAll(/(?:^|[\s（(「『"'`])(\/[A-Za-z0-9_\-./:{}*$]+)/g)) {
    const route = match[1].replace(/[.,;:]+$/, '');
    if (route.length >= 4 && route.includes('/')) routes.add(route);
  }
  const tokens = new Set();
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    for (const part of match[1].matchAll(/[A-Za-z_$][\w$]*/g)) {
      if (part[0].length >= 3) tokens.add(part[0]);
    }
  }
  for (const match of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const token = match[0];
    if (token.length < 3) continue;
    if (QUERY_STOPWORDS.has(token.toLowerCase())) continue;
    tokens.add(token);
  }
  return { routes: [...routes].slice(0, 6), tokens: [...tokens].slice(0, 24) };
}

function projectFilters({ filePath, collectionIds }, alias = 'f') {
  const clauses = [];
  const params = [];
  if (filePath) {
    clauses.push(`AND COALESCE(${alias}.display_path, ${alias}.rel_path) = ?`);
    params.push(filePath);
  }
  if (Array.isArray(collectionIds) && collectionIds.length) {
    clauses.push(`AND ${alias}.collection_id IN (${collectionIds.map(() => '?').join(',')})`);
    params.push(...collectionIds.map(String));
  }
  return { clause: clauses.join(' '), params };
}

function collectSeeds(db, { projectId, question, filePath, collectionIds }) {
  const { routes, tokens } = queryIdentifiers(question);
  const filters = projectFilters({ filePath, collectionIds });
  const symbolNames = new Map();
  const callNames = new Map();
  const moduleFiles = [];
  const routeNames = new Map();

  const addName = (map, name, weight) => {
    if (!name || name === 'default' || name === '*') return;
    const current = map.get(name);
    if (!current || current < weight) map.set(name, weight);
  };

  for (const route of routes) routeNames.set(route, 70);

  const codeFiles = db.prepare(`
    SELECT f.id, f.rel_path
    FROM files f
    WHERE f.project_id = ?
      AND f.ext IN ('.js','.mjs','.cjs','.jsx','.ts','.tsx','.vue','.svelte')
      ${filters.clause}
    LIMIT 5000
  `).all(projectId, ...filters.params);
  const importsByModule = db.prepare(`
    SELECT i.*
    FROM code_imports i
    JOIN files f ON f.id = i.file_id
    WHERE f.project_id = ? ${filters.clause}
    LIMIT 5000
  `).all(projectId, ...filters.params);

  for (const token of tokens) {
    const symbolRows = db.prepare(`
      SELECT s.name, s.kind, f.rel_path
      FROM code_symbols s
      JOIN files f ON f.id = s.file_id
      WHERE f.project_id = ?
        AND (LOWER(s.name) = LOWER(?) OR LOWER(s.name) LIKE '%' || LOWER(?))
        ${filters.clause}
      GROUP BY s.name
      ORDER BY CASE s.kind WHEN 'function' THEN 0 WHEN 'method' THEN 1 WHEN 'class' THEN 2 ELSE 3 END
      LIMIT 10
    `).all(projectId, token, token, ...filters.params);
    for (const row of symbolRows) {
      const exact = row.name.toLowerCase() === token.toLowerCase();
      addName(symbolNames, row.name, exact ? 90 : 55);
      // Call sites are what make a definition auditable ("who calls it").
      addName(callNames, row.name, exact ? 85 : 50);
    }

    const normalized = normalizeModuleName(token);
    if (normalized.length < 4) continue;
    for (const file of codeFiles) {
      if (normalizeModuleName(file.rel_path) !== normalized) continue;
      moduleFiles.push(file);
      for (const item of importsByModule) {
        if (normalizeModuleName(item.module_path) !== normalized) continue;
        addName(callNames, item.local_name, 85);
        addName(symbolNames, item.imported_name, 80);
      }
    }
  }

  return {
    symbolNames,
    callNames,
    routeNames,
    moduleFiles,
    tokens,
  };
}

function summarizeRelations(relations) {
  const parts = [];
  const seen = new Set();
  const push = (text) => {
    if (!text || seen.has(text) || parts.join('；').length > 680) return;
    seen.add(text);
    parts.push(text);
  };
  const kindLabel = {
    function: '函数', method: '方法', class: '类', route: '路由',
  };
  const sourceLabel = (kind) => (
    kind === 'test' ? '，测试代码' : kind === 'design' ? '，设计文档' : ''
  );
  for (const relation of relations) {
    if (relation.type === 'definition') {
      const params = relation.params ? `，参数 ${relation.params}` : '';
      const returns = relation.returns ? `；返回 ${relation.returns}` : '';
      push(`定义 ${relation.name}（${kindLabel[relation.kind] ?? relation.kind}${params}${returns}）第 ${relation.line} 行`);
      for (const call of (relation.calls ?? []).slice(0, 5)) {
        const args = call.args ? `，参数 ${call.args}` : '';
        push(`  ${relation.name} 调用 ${call.receiver ? `${call.receiver}.` : ''}${call.callee}（第 ${call.line} 行${args}${sourceLabel(call.sourceKind)}）`);
      }
      for (const call of (relation.calledBy ?? []).slice(0, 5)) {
        const args = call.args ? `，参数 ${call.args}` : '';
        push(`  被 ${call.caller} 调用（第 ${call.line} 行${args}${sourceLabel(call.sourceKind)}）`);
      }
    } else if (relation.type === 'route') {
      push(`路由 ${relation.name}（第 ${relation.line} 行）`);
    } else if (relation.type === 'call') {
      const target = `${relation.receiver ? `${relation.receiver}.` : ''}${relation.callee}`;
      const args = relation.args ? `，参数 ${relation.args}` : '';
      push(`${relation.caller} → ${target}（第 ${relation.line} 行${args}${sourceLabel(relation.sourceKind)}）`);
    }
  }
  return cap(parts.join('；'), 700);
}

export function chunkForLine(db, fileId, line) {
  const row = db.prepare(`
    SELECT
      c.id AS chunk_id, c.kind, c.heading, c.start_line, c.end_line, c.page,
      c.content, f.id AS file_id,
      COALESCE(f.display_path, f.rel_path) AS rel_path, f.ext,
      f.collection_id, col.name AS collection_name
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    WHERE c.file_id = ? AND c.start_line <= ? AND c.end_line >= ?
    ORDER BY c.start_line
    LIMIT 1
  `).get(fileId, line, line);
  if (row) return row;
  return db.prepare(`
    SELECT
      c.id AS chunk_id, c.kind, c.heading, c.start_line, c.end_line, c.page,
      c.content, f.id AS file_id,
      COALESCE(f.display_path, f.rel_path) AS rel_path, f.ext,
      f.collection_id, col.name AS collection_name
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    WHERE c.file_id = ?
    ORDER BY ABS(c.start_line - ?)
    LIMIT 1
  `).get(fileId, line);
}

/**
 * Return evidence rows for the identifiers mentioned in the question.
 * Rows carry `relations` and `relationSummary`; they are merged into the
 * normal retrieval ranking by `retrieval.js`.
 */
export function searchCodeRelations(db, {
  projectId,
  query,
  filePath = null,
  collectionIds = null,
  maxFiles = 16,
} = {}) {
  const question = String(query ?? '');
  if (!question.trim()) return [];
  const hasTable = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'code_symbols'",
  ).get();
  if (!hasTable) return [];
  let seeds;
  try {
    seeds = collectSeeds(db, {
      projectId, question, filePath, collectionIds,
    });
  } catch {
    return [];
  }
  const hasSeeds = seeds.symbolNames.size || seeds.routeNames.size || seeds.moduleFiles.length;
  if (!hasSeeds) return [];

  const filters = projectFilters({ filePath, collectionIds });
  const chunks = new Map();
  const merge = (chunk, relation, weight) => {
    if (!chunk) return;
    const entry = chunks.get(chunk.chunk_id) ?? {
      ...chunk,
      relations: [],
      final_score: 0,
      sources: [{
        file: chunk.rel_path,
        locator: chunk.page != null ? `p${chunk.page}` : `${chunk.start_line}-${chunk.end_line}`,
        chunkId: chunk.chunk_id,
      }],
      provenance: undefined,
      injection: undefined,
      evidenceType: 'code-relation',
      codeSourceKind: relation.sourceKind,
    };
    const key = relation.type === 'call'
      ? `call:${relation.caller}:${relation.callee}:${relation.line}`
      : `${relation.type}:${relation.name ?? relation.callee}:${relation.line}`;
    const existing = entry.relations.find((item) => (
      (item.type === 'call'
        ? `call:${item.caller}:${item.callee}:${item.line}`
        : `${item.type}:${item.name ?? item.callee}:${item.line}`) === key
    ));
    if (existing) {
      if (!existing.receiver && relation.receiver) {
        existing.receiver = relation.receiver;
        existing.receiverType = relation.receiverType;
      }
    } else {
      entry.relations.push(relation);
    }
    entry.final_score = Math.max(entry.final_score, weight);
    chunks.set(chunk.chunk_id, entry);
  };

  const addCall = (row, weight) => {
    const chunk = chunkForLine(db, row.file_id, row.line);
    if (!chunk) return;
    merge(chunk, {
      type: 'call',
      caller: row.caller,
      callee: row.callee,
      receiver: row.receiver,
      receiverType: row.receiver_type,
      args: row.args,
      line: row.line,
      sourceKind: row.source_kind,
    }, weight);
  };

  for (const [name, weight] of seeds.symbolNames) {
    const definitions = db.prepare(`
      SELECT s.*, f.id AS file_id, f.rel_path
      FROM code_symbols s
      JOIN files f ON f.id = s.file_id
      WHERE f.project_id = ? AND s.kind != 'route'
        AND LOWER(s.name) = LOWER(?)
        ${filters.clause}
      ORDER BY CASE s.source_kind WHEN 'production' THEN 0 WHEN 'design' THEN 1 ELSE 2 END
      LIMIT 6
    `).all(projectId, name, ...filters.params);

    for (const definition of definitions) {
      const chunk = chunkForLine(db, definition.file_id, definition.line);
      if (!chunk) continue;
      const outgoing = db.prepare(`
        SELECT c.*, f.rel_path
        FROM code_calls c JOIN files f ON f.id = c.file_id
        WHERE f.project_id = ? AND c.caller = ?
          ${filters.clause}
        ORDER BY c.line LIMIT 80
      `).all(projectId, definition.name, ...filters.params);
      const incoming = db.prepare(`
        SELECT c.*, f.rel_path
        FROM code_calls c JOIN files f ON f.id = c.file_id
        WHERE f.project_id = ? AND c.callee = ?
          ${filters.clause}
        ORDER BY c.line LIMIT 80
      `).all(projectId, definition.name, ...filters.params);

      // Put calls that connect to another seed (the symbols the user asked
      // about) ahead of incidental library calls in the summary.
      const focus = new Set(seeds.symbolNames.keys());
      const focusRank = (call, direction) => {
        const target = direction === 'out'
          ? focus.has(call.callee) || (call.receiver_type && focus.has(call.receiver_type))
          : focus.has(call.caller);
        return target ? 0 : 1;
      };
      const focusedOutgoing = [...outgoing].sort((a, b) => focusRank(a, 'out') - focusRank(b, 'out'));
      const focusedIncoming = [...incoming].sort((a, b) => focusRank(a, 'in') - focusRank(b, 'in'));

      const relation = {
        type: 'definition',
        name: definition.name,
        kind: definition.kind,
        owner: definition.owner,
        params: definition.params,
        returns: definition.returns,
        line: definition.line,
        endLine: definition.end_line,
        sourceKind: definition.source_kind,
        calls: focusedOutgoing.slice(0, 8).map((call) => ({
          callee: call.callee,
          receiver: call.receiver,
          receiverType: call.receiver_type,
          args: call.args,
          line: call.line,
          sourceKind: call.source_kind,
        })),
        calledBy: focusedIncoming.slice(0, 8).map((call) => ({
          caller: call.caller,
          args: call.args,
          line: call.line,
          sourceKind: call.source_kind,
        })),
      };
      merge(chunk, relation, weight * (definition.source_kind === 'production' ? 1 : 0.8));
    }
  }

  for (const [name, weight] of seeds.callNames) {
    const calls = db.prepare(`
      SELECT c.*, f.rel_path, f.id AS file_id
      FROM code_calls c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND c.callee = ?
        ${filters.clause}
      ORDER BY CASE c.source_kind WHEN 'production' THEN 0 WHEN 'test' THEN 1 ELSE 2 END, c.line
      LIMIT 10
    `).all(projectId, name, ...filters.params);
    for (const call of calls) addCall(call, weight);
  }

  for (const [route, weight] of seeds.routeNames) {
    const rows = db.prepare(`
      SELECT s.*, f.id AS file_id, f.rel_path
      FROM code_symbols s JOIN files f ON f.id = s.file_id
      WHERE f.project_id = ? AND s.name = ? AND s.kind = 'route'
        ${filters.clause}
      ORDER BY CASE s.source_kind WHEN 'production' THEN 0 WHEN 'design' THEN 1 ELSE 2 END
      LIMIT 6
    `).all(projectId, route, ...filters.params);
    for (const row of rows) {
      const chunk = chunkForLine(db, row.file_id, row.line);
      merge(chunk, {
        type: 'route',
        name: row.name,
        line: row.line,
        sourceKind: row.source_kind,
      }, weight * (row.source_kind === 'production' ? 1 : 0.8));
    }
  }

  const ranked = [...chunks.values()]
    .sort((a, b) => b.final_score - a.final_score)
    .slice(0, maxFiles);
  for (const entry of ranked) {
    const relations = entry.relations.slice().sort((a, b) => {
      const order = {
        definition: 0, route: 1, call: 2, incoming: 3, outgoing: 4,
      };
      return (order[a.type] ?? 9) - (order[b.type] ?? 9) || a.line - b.line;
    });
    entry.relations = relations;
    entry.relationSummary = summarizeRelations(relations);
    // Relation summaries are generated from source text too; they must not
    // become an unlabelled injection channel.
    const summaryInjection = scanForInjection(entry.relationSummary);
    if (summaryInjection.suspicious) {
      entry.injection = {
        suspicious: true,
        matches: [...(entry.injection?.matches ?? []), ...summaryInjection.matches],
      };
      entry.final_score *= 0.7;
    }
  }
  return ranked;
}
