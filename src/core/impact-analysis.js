import path from 'node:path';

import { chunkForLine, classifyEvidenceSource } from './code-relations.js';
import { fileProvenance } from './provenance.js';
import { snippetFor } from './text.js';

/**
 * First-slice change-impact analysis over the existing code-relation tables.
 *
 * It answers one narrow question: if this file/symbol changes, which production
 * call sites and user entry points can be reached by static call/import edges?
 * It does not claim runtime reachability. Dynamic dispatch, reflection and
 * string-built calls remain explicit blind spots.
 */

const IMPACT_PATTERN = /(?:修改|改动|变更|重构|替换|删除|调整)[\s\S]{0,100}(?:影响|波及|依赖)|(?:影响|波及)(?:哪些|什么|范围|模块|函数|功能)|变更影响|影响分析/i;
const CODE_FILE = /((?:[\w.-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|kts|cs|rb|php|swift))/i;
const EXTENSIONS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '/index.js', '/index.ts'];
const USER_ENTRY = /^(?:handle|route$|serve|start|main$|createApp$|listen$)/i;

const QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'how', 'what', 'why', 'when', 'where', 'which',
  'does', 'did', 'this', 'that', 'from', 'with', 'into', 'about',
  'please', 'explain', 'show', 'find', 'code', 'file', 'files', 'project',
  'startnight',
]);

export function isImpactQuestion(question) {
  return IMPACT_PATTERN.test(String(question ?? ''));
}

function normalizeRelPath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^["'`]|["'`]$/g, '')
    .replace(/^\.?\//, '')
    .trim();
}

function normalizeComparable(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
}

function collectionClause(collectionIds, alias = 'f') {
  if (!Array.isArray(collectionIds) || !collectionIds.length) return { sql: '', params: [] };
  return {
    sql: ` AND ${alias}.collection_id IN (${collectionIds.map(() => '?').join(',')})`,
    params: collectionIds.map(String),
  };
}

function loadFiles(db, projectId, collectionIds) {
  const collection = collectionClause(collectionIds);
  return db.prepare(`
    SELECT f.* FROM files f
    WHERE f.project_id = ?${collection.sql}
    ORDER BY CASE WHEN f.collection_id IS NULL OR f.collection_id = f.project_id THEN 0 ELSE 1 END,
             length(f.rel_path)
  `).all(projectId, ...collection.params);
}

function pickFile(files, requested) {
  const rel = normalizeComparable(requested);
  if (!rel) return null;
  const exact = files.filter((file) => (
    normalizeComparable(file.rel_path) === rel
    || normalizeComparable(file.display_path) === rel
  ));
  const candidates = exact.length
    ? exact
    : files.filter((file) => normalizeComparable(path.posix.basename(file.rel_path)) === normalizeComparable(path.posix.basename(rel)));
  if (!candidates.length) return null;
  return candidates.sort((a, b) => {
    const productionA = classifyEvidenceSource(a.rel_path) === 'production' ? 0 : 1;
    const productionB = classifyEvidenceSource(b.rel_path) === 'production' ? 0 : 1;
    return productionA - productionB || a.rel_path.length - b.rel_path.length;
  })[0];
}

function questionTokens(question) {
  const tokens = new Set();
  for (const match of String(question ?? '').matchAll(/`([^`]+)`/g)) {
    for (const part of match[1].matchAll(/[A-Za-z_$][\w$]*/g)) {
      if (part[0].length >= 3) tokens.add(part[0]);
    }
  }
  for (const match of String(question ?? '').matchAll(/[A-Za-z_$][\w$]*/g)) {
    const token = match[0];
    if (token.length < 3) continue;
    if (QUERY_STOPWORDS.has(token.toLowerCase())) continue;
    tokens.add(token);
  }
  return [...tokens];
}

function resolveSymbolTarget(db, { projectId, question, files, collectionIds }) {
  const collection = collectionClause(collectionIds);
  const scores = new Map();
  for (const token of questionTokens(question)) {
    const rows = db.prepare(`
      SELECT s.name, s.file_id, f.rel_path
      FROM code_symbols s JOIN files f ON f.id = s.file_id
      WHERE f.project_id = ?
        AND (LOWER(s.name) = LOWER(?) OR LOWER(s.name) LIKE '%' || LOWER(?))
        ${collection.sql}
      LIMIT 30
    `).all(projectId, token, token, ...collection.params);
    for (const row of rows) {
      const exact = row.name.toLowerCase() === token.toLowerCase();
      const current = scores.get(row.file_id) ?? {
        fileId: row.file_id, relPath: row.rel_path, score: 0, names: new Set(),
      };
      current.score += exact ? 5 : 2;
      current.names.add(row.name);
      scores.set(row.file_id, current);
    }
  }
  const best = [...scores.values()].sort((a, b) => {
    const productionA = classifyEvidenceSource(a.relPath) === 'production' ? 0 : 1;
    const productionB = classifyEvidenceSource(b.relPath) === 'production' ? 0 : 1;
    return productionA - productionB || b.score - a.score;
  })[0];
  if (!best) return null;
  return {
    file: files.find((file) => file.id === best.fileId) ?? {
      id: best.fileId, rel_path: best.relPath,
    },
    matchedSymbols: [...best.names],
  };
}

function resolveModulePaths(importerRelPath, modulePath) {
  if (!String(modulePath ?? '').startsWith('.')) return [];
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(String(importerRelPath).replace(/\\/g, '/')), modulePath),
  );
  if (path.posix.extname(base)) return [base];
  return EXTENSIONS.filter(Boolean).map((extension) => `${base}${extension}`);
}

function resolveTargetFile(db, { projectId, question, collectionIds }) {
  const files = loadFiles(db, projectId, collectionIds);
  const fileMatch = String(question ?? '').match(CODE_FILE);
  if (fileMatch) {
    const file = pickFile(files, fileMatch[1]);
    if (file) return { file, kind: 'file', name: file.rel_path, matchedSymbols: [] };
  }
  const symbolTarget = resolveSymbolTarget(db, {
    projectId, question, files, collectionIds,
  });
  if (!symbolTarget) return null;
  return {
    file: symbolTarget.file,
    kind: 'symbol',
    name: symbolTarget.matchedSymbols[0] ?? symbolTarget.file.rel_path,
    matchedSymbols: symbolTarget.matchedSymbols,
  };
}

function factoryClassesFor(symbolsByName, name, seen = new Set()) {
  if (!name || seen.has(name)) return [];
  seen.add(name);
  const symbol = symbolsByName.get(name);
  if (!symbol) return [];
  if (symbol.kind === 'class') return [name];
  const classes = [];
  for (const match of String(symbol.returns ?? '').matchAll(/new\s+([A-Za-z_$][\w$]*)/g)) {
    classes.push(match[1]);
  }
  return [...new Set(classes)];
}

export function analyzeImpact(db, {
  projectId,
  question,
  collectionIds = null,
  maxDepth = 3,
  maxNodes = 40,
} = {}) {
  const target = resolveTargetFile(db, { projectId, question, collectionIds });
  if (!target) return null;

  const collection = collectionClause(collectionIds);
  const targetFile = target.file;
  const targetSourceKind = classifyEvidenceSource(targetFile.rel_path);
  const targetSymbols = db.prepare(`
    SELECT * FROM code_symbols
    WHERE file_id = ? AND kind IN ('function', 'method', 'class', 'route')
    ORDER BY line
  `).all(targetFile.id);
  if (!targetSymbols.length) return null;

  const symbolsByName = new Map();
  for (const row of db.prepare(`
    SELECT s.*, f.rel_path FROM code_symbols s JOIN files f ON f.id = s.file_id
    WHERE f.project_id = ?${collection.sql}
  `).all(projectId, ...collection.params)) {
    if (!symbolsByName.has(row.name)) symbolsByName.set(row.name, row);
    else if (row.kind === 'class') symbolsByName.set(row.name, row);
  }

  const targetNames = new Set(targetSymbols.map((symbol) => symbol.name));
  const targetClasses = new Set(targetSymbols
    .filter((symbol) => symbol.kind === 'class')
    .map((symbol) => symbol.name));
  const targetFactories = new Set();
  for (const symbol of targetSymbols) {
    if (symbol.kind === 'function' && /new\s+[A-Za-z_$][\w$]*\s*\(/.test(symbol.returns ?? '')) {
      targetFactories.add(symbol.name);
    }
  }

  const filesById = new Map(loadFiles(db, projectId, collectionIds)
    .map((file) => [file.id, file]));
  const allImports = db.prepare(`
    SELECT i.*, f.id AS importer_id, f.rel_path AS importer_path
    FROM code_imports i JOIN files f ON f.id = i.file_id
    WHERE f.project_id = ?${collection.sql}
  `).all(projectId, ...collection.params);

  const targetImports = allImports.filter((row) => {
    const resolved = resolveModulePaths(row.importer_path, row.module_path);
    return resolved.some((candidate) => (
      normalizeComparable(candidate) === normalizeComparable(targetFile.rel_path)
    ));
  });
  const importsByFile = new Map();
  for (const row of targetImports) {
    if (!importsByFile.has(row.importer_id)) importsByFile.set(row.importer_id, []);
    importsByFile.get(row.importer_id).push(row);
  }

  const callsInImporter = new Map();
  const importerCalls = [];
  for (const fileId of importsByFile.keys()) {
    const rows = db.prepare('SELECT * FROM code_calls WHERE file_id = ?').all(fileId);
    callsInImporter.set(fileId, rows);
    importerCalls.push(...rows);
  }

  const direct = [];
  const directByKey = new Map();
  const addDirect = (item) => {
    const callKey = `${item.file}:${item.line}:${item.caller}:${item.callee}`;
    const existing = directByKey.get(callKey);
    if (existing) {
      // An instance call is a more precise explanation than a same-name call.
      if (item.kind === 'instance' && existing.kind === 'call') {
        existing.kind = 'instance';
        existing.symbol = item.symbol;
        existing.receiver = item.receiver;
        existing.receiverType = item.receiverType;
        existing.reason = item.reason;
      }
      if (item.certainty === 'confirmed' && existing.certainty !== 'confirmed') {
        existing.certainty = 'confirmed';
        existing.reason = item.reason;
      }
      return;
    }
    const entry = { ...item, key: `${item.kind}:${callKey}`, level: 'direct' };
    directByKey.set(callKey, entry);
    direct.push(entry);
  };

  for (const row of targetImports) {
    const imported = row.imported_name;
    const wildcard = imported === '*' || imported === 'default';
    if (!wildcard && !targetNames.has(imported)) continue;
    const calls = (callsInImporter.get(row.importer_id) ?? [])
      .filter((call) => call.callee === row.local_name);
    const sourceKind = classifyEvidenceSource(row.importer_path);
    if (calls.length) {
      for (const call of calls) {
        addDirect({
          kind: 'call',
          file: row.importer_path,
          fileId: row.importer_id,
          line: call.line,
          caller: call.caller,
          callerOwner: call.caller_owner ?? null,
          callerKind: call.caller_kind ?? null,
          callee: call.callee,
          receiver: call.receiver,
          receiverType: call.receiver_type,
          symbol: imported,
          sourceKind,
          certainty: sourceKind === 'production' ? 'confirmed' : 'possible',
          reason: `import {${imported}} from ${row.module_path}，直接调用 ${row.local_name}`,
        });
      }
    } else {
      addDirect({
        kind: 'import',
        file: row.importer_path,
        fileId: row.importer_id,
        line: row.line,
        caller: '<import>',
        callerOwner: null,
        callerKind: null,
        callee: imported,
        receiver: null,
        receiverType: null,
        symbol: imported,
        sourceKind,
        certainty: 'possible',
        reason: `仅导入 ${imported}，未找到直接调用（可能通过回调、类型或再导出使用）`,
      });
    }
  }

  // Calls to a target symbol from files that did not import it directly. These
  // stay "possible": the name may belong to another module.
  if (targetNames.size) {
    const names = [...targetNames];
    const rows = db.prepare(`
      SELECT c.*, f.rel_path, f.id AS file_id
      FROM code_calls c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND c.file_id != ?
        AND c.callee IN (${names.map(() => '?').join(',')})
        ${collection.sql}
    `).all(projectId, targetFile.id, ...names, ...collection.params);
    for (const row of rows) {
      const importedHere = (importsByFile.get(row.file_id) ?? [])
        .some((entry) => entry.local_name === row.callee);
      addDirect({
        kind: 'call',
        file: row.rel_path,
        fileId: row.file_id,
        line: row.line,
        caller: row.caller,
        callerOwner: row.caller_owner ?? null,
        callerKind: row.caller_kind ?? null,
        callee: row.callee,
        receiver: row.receiver,
        receiverType: row.receiver_type,
        symbol: row.callee,
        sourceKind: classifyEvidenceSource(row.rel_path),
        certainty: importedHere ? 'confirmed' : 'possible',
        reason: importedHere
          ? '文件导入了目标模块并调用其符号'
          : '同名调用，但该文件未直接导入目标模块',
      });
    }
  }

  // Instances created by a target factory/class. Their methods are a direct
  // dependency on the target's returned object shape and behaviour.
  const receiverTypes = [...new Set([...targetFactories, ...targetClasses])];
  if (receiverTypes.length) {
    const rows = db.prepare(`
      SELECT c.*, f.rel_path, f.id AS file_id
      FROM code_calls c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND c.file_id != ?
        AND c.receiver_type IN (${receiverTypes.map(() => '?').join(',')})
    `).all(projectId, targetFile.id, ...receiverTypes);
    for (const row of rows) {
      addDirect({
        kind: 'instance',
        file: row.rel_path,
        fileId: row.file_id,
        line: row.line,
        caller: row.caller,
        callerOwner: row.caller_owner ?? null,
        callerKind: row.caller_kind ?? null,
        callee: row.callee,
        receiver: row.receiver,
        receiverType: row.receiver_type,
        symbol: row.receiver_type,
        sourceKind: classifyEvidenceSource(row.rel_path),
        certainty: 'confirmed',
        reason: `实例由 ${row.receiver_type} 创建，调用 ${row.receiver}.${row.callee}`,
      });
    }
  }

  // Injected/held provider instances. The receiver type may be unknown when a
  // dependency is passed into a function, so this is deliberately "possible".
  const targetMethodNames = [...new Set(targetSymbols
    .filter((symbol) => symbol.kind === 'method' && targetClasses.has(symbol.owner))
    .map((symbol) => symbol.name))];
  const receiverHints = ['provider', 'client', 'llm', 'model', 'providerClient', 'providerInstance'];
  if (targetMethodNames.length) {
    const rows = db.prepare(`
      SELECT c.*, f.rel_path, f.id AS file_id
      FROM code_calls c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND c.file_id != ?
        AND c.receiver IN (${receiverHints.map(() => '?').join(',')})
        AND c.callee IN (${targetMethodNames.map(() => '?').join(',')})
    `).all(projectId, targetFile.id, ...receiverHints, ...targetMethodNames);
    for (const row of rows) {
      addDirect({
        kind: 'instance',
        file: row.rel_path,
        fileId: row.file_id,
        line: row.line,
        caller: row.caller,
        callerOwner: row.caller_owner ?? null,
        callerKind: row.caller_kind ?? null,
        callee: row.callee,
        receiver: row.receiver,
        receiverType: row.receiver_type,
        symbol: row.callee,
        sourceKind: classifyEvidenceSource(row.rel_path),
        certainty: 'possible',
        reason: `通过 ${row.receiver} 实例调用目标方法 ${row.callee}（接收者名称推断）`,
      });
    }
  }

  direct.sort((a, b) => (
    (a.sourceKind === 'production' ? 0 : 1) - (b.sourceKind === 'production' ? 0 : 1)
    || (a.certainty === 'confirmed' ? 0 : 1) - (b.certainty === 'confirmed' ? 0 : 1)
    || a.file.localeCompare(b.file)
    || a.line - b.line
  ));

  const directNodes = [];
  const nodeSeen = new Set();
  for (const item of direct) {
    if (item.sourceKind !== 'production') continue;
    if (item.certainty !== 'confirmed') continue;
    if (item.kind !== 'call' && item.kind !== 'instance') continue;
    if (!item.caller || item.caller === '<module>' || !item.callerKind) continue;
    const key = `${item.file}|${item.callerOwner ?? ''}|${item.caller}`;
    if (nodeSeen.has(key)) continue;
    nodeSeen.add(key);
    directNodes.push({
      key,
      file: item.file,
      fileId: item.fileId,
      line: item.line,
      name: item.caller,
      owner: item.callerOwner,
      kind: item.callerKind,
      depth: 1,
      evidenceKey: item.key,
    });
  }

  const indirect = [];
  const indirectSeen = new Set();
  const queued = new Set(directNodes.map((node) => node.key));
  const queue = [...directNodes];
  let unresolvedReceivers = 0;
  while (queue.length && indirect.length < maxNodes) {
    const node = queue.shift();
    if (node.depth >= maxDepth) continue;
    const rows = db.prepare(`
      SELECT c.*, f.rel_path, f.id AS file_id
      FROM code_calls c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND c.callee = ? AND c.file_id != ?
      LIMIT 200
    `).all(projectId, node.name, targetFile.id);
    for (const row of rows) {
      if (row.caller === '<module>' || !row.caller_kind) continue;
      if (node.owner) {
        const resolved = new Set();
        for (const candidate of factoryClassesFor(symbolsByName, row.receiver_type)) resolved.add(candidate);
        if (row.receiver_type && targetClasses.has(row.receiver_type)) resolved.add(row.receiver_type);
        const hints = String(row.receiver ?? '').toLowerCase();
        const ownerHint = String(node.owner).toLowerCase();
        if (!resolved.has(node.owner) && !(row.receiver_type == null && hints.includes(ownerHint))) {
          if (row.receiver_type == null && row.receiver) unresolvedReceivers += 1;
          continue;
        }
      }
      const file = filesById.get(row.file_id) ?? { id: row.file_id, rel_path: row.rel_path };
      const key = `${row.rel_path}|${row.caller_owner ?? ''}|${row.caller}`;
      if (indirectSeen.has(key) || key === node.key) continue;
      indirectSeen.add(key);
      const item = {
        level: 'indirect',
        kind: 'call',
        depth: node.depth + 1,
        via: `${node.owner ? `${node.owner}.` : ''}${node.name}`,
        file: file.rel_path ?? row.rel_path,
        fileId: row.file_id,
        line: row.line,
        caller: row.caller,
        callerOwner: row.caller_owner ?? null,
        callerKind: row.caller_kind,
        callee: row.callee,
        receiver: row.receiver,
        receiverType: row.receiver_type,
        sourceKind: classifyEvidenceSource(file.rel_path ?? row.rel_path),
        certainty: 'possible',
        reason: `经 ${node.owner ? `${node.owner}.` : ''}${node.name} 间接调用（深度 ${node.depth + 1}）`,
        key: `indirect:${row.rel_path}:${row.line}:${row.caller}:${row.callee}`,
      };
      indirect.push(item);
      if (!queued.has(key)) {
        queued.add(key);
        queue.push({
          key,
          file: item.file,
          fileId: item.fileId,
          line: item.line,
          name: item.caller,
          owner: item.callerOwner,
          kind: item.callerKind,
          depth: item.depth,
          evidenceKey: item.key,
        });
      }
      if (indirect.length >= maxNodes) break;
    }
  }

  // User-facing entry points: handlers/routes reachable from the impact set.
  const routesByFile = new Map();
  for (const row of db.prepare(`
    SELECT s.*, f.rel_path, f.id AS file_id
    FROM code_symbols s JOIN files f ON f.id = s.file_id
    WHERE f.project_id = ? AND s.kind = 'route'${collection.sql}
  `).all(projectId, ...collection.params)) {
    if (!routesByFile.has(row.file_id)) routesByFile.set(row.file_id, []);
    routesByFile.get(row.file_id).push(row);
  }
  const impactedNodes = [...directNodes, ...indirect];
  const features = [];
  const featureSeen = new Set();
  for (const node of impactedNodes) {
    const nodeKind = node.callerKind ?? node.kind;
    if (nodeKind !== 'function' && nodeKind !== 'method') continue;
    const rawName = node.name ?? node.caller;
    const owner = node.owner ?? node.callerOwner;
    const name = owner ? `${owner}.${rawName}` : rawName;
    if (rawName === 'handle' || rawName === 'route') continue;
    if (!USER_ENTRY.test(rawName)) continue;
    const key = `${node.file}|${name}`;
    if (featureSeen.has(key)) continue;
    featureSeen.add(key);
    const callLines = db.prepare(`
      SELECT line FROM code_calls WHERE file_id = ? AND callee = ?
    `).all(node.fileId, rawName).map((row) => row.line);
    const fileRoutes = (routesByFile.get(node.fileId) ?? [])
      .slice()
      .sort((a, b) => a.line - b.line);
    const matchedRoutes = new Map();
    for (const callLine of callLines) {
      // The route block that most closely precedes the handler call; this
      // avoids attributing every handler to every route in the same file.
      const route = [...fileRoutes].reverse().find((entry) => (
        entry.line <= callLine && callLine - entry.line <= 30
      ));
      if (route) matchedRoutes.set(`${route.line}:${route.name}`, route);
    }
    const routes = [...matchedRoutes.values()]
      .map((route) => ({ path: route.name, line: route.line, file: node.file }));
    features.push({
      name,
      file: node.file,
      line: node.line,
      depth: node.depth,
      routes,
      certainty: routes.length ? 'confirmed' : 'possible',
      reason: routes.length
        ? '路由字面量与 handler 调用行相邻，静态关联'
        : '函数名符合用户入口模式；未找到相邻的路由字面量',
    });
  }
  features.sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file));

  // Risk categories from the target file's own text and public surface.
  const targetChunks = db.prepare(
    'SELECT start_line, content FROM chunks WHERE file_id = ? ORDER BY start_line',
  ).all(targetFile.id);
  const riskPatterns = [
    {
      kind: 'signature',
      level: 'high',
      pattern: null,
      title: '导出符号的参数/返回值契约',
      detail: [...targetNames].filter((name) => (
        direct.some((item) => item.symbol === name)
      )).slice(0, 8).join('、') || '未发现外部直接引用',
    },
    {
      kind: 'exception',
      level: 'medium',
      pattern: /throw\s+new|Error\s*\(/,
      title: '异常行为变化',
    },
    {
      kind: 'timeout',
      level: 'high',
      pattern: /\btimeout\b|AbortController|\bsignal\b|\bfetch\s*\(/i,
      title: '超时/取消/网络行为变化',
    },
    {
      kind: 'stream',
      level: 'medium',
      pattern: /\bstream\b|generateStream|text\/event-stream/i,
      title: '流式输出行为变化',
    },
    {
      kind: 'credential',
      level: 'medium',
      pattern: /apiKey|authToken|baseUrl/i,
      title: '凭据/端点配置传递',
    },
  ];
  const risks = [];
  for (const spec of riskPatterns) {
    if (!spec.pattern) {
      if (!spec.detail || spec.detail === '未发现外部直接引用') continue;
      risks.push({
        kind: spec.kind,
        level: spec.level,
        title: spec.title,
        detail: `外部直接引用：${spec.detail}`,
        evidenceKeys: direct.slice(0, 5).map((item) => item.key),
      });
      continue;
    }
    let count = 0;
    let firstLine = null;
    for (const chunk of targetChunks) {
      const text = String(chunk.content ?? '');
      const matches = [...text.matchAll(new RegExp(spec.pattern.source, `${spec.pattern.flags}g`))];
      if (!matches.length) continue;
      count += matches.length;
      if (firstLine == null) {
        const before = text.slice(0, matches[0].index);
        firstLine = (chunk.start_line ?? 1) + (before.match(/\n/g)?.length ?? 0);
      }
    }
    if (!count) continue;
    risks.push({
      kind: spec.kind,
      level: spec.level,
      title: spec.title,
      detail: `目标文件内静态命中 ${count} 处${firstLine ? `，起始第 ${firstLine} 行` : ''}`,
      line: firstLine,
      evidenceKeys: [`target:${targetFile.rel_path}`],
    });
  }
  const productionDirectForRisk = direct.filter((item) => item.sourceKind === 'production');
  if (features.length) {
    risks.push({
      kind: 'reachability',
      level: features.length >= 2 ? 'high' : 'medium',
      title: '用户入口可达性',
      detail: `直接调用点 ${productionDirectForRisk.length} 个，但静态可达 ${features.length} 个用户入口；影响范围不能只按直接调用数量判断`,
      evidenceKeys: productionDirectForRisk.slice(0, 6).map((item) => item.key),
    });
  }

  const blindSpots = [
    '动态调用 obj[name]()、apply/call、反射与依赖注入容器无法从静态调用表确认。',
    '字符串拼接的模块路径、事件总线/消息订阅关系不在 import/call 边中。',
    '同名函数可能来自其他模块；未导入目标模块的同名调用只标记为“可能影响”。',
    '测试代码和设计文档不计入生产影响，单独列出。',
  ];
  const wildcardImports = targetImports.filter((row) => (
    row.imported_name === '*' || row.imported_name === 'default'
  ));
  if (wildcardImports.length) {
    blindSpots.push(`存在 ${wildcardImports.length} 个通配/默认导入，具体使用了哪些导出无法静态确认。`);
  }
  const externallyUsed = new Set(direct.map((item) => item.symbol).filter(Boolean));
  const unreferenced = [...targetNames].filter((name) => !externallyUsed.has(name));
  if (unreferenced.length) {
    blindSpots.push(`目标文件中未被静态引用的符号：${unreferenced.slice(0, 10).join('、')}（可能由动态调用或外部包使用）。`);
  }
  if (unresolvedReceivers) {
    blindSpots.push(`有 ${unresolvedReceivers} 个方法调用的接收者类型无法静态推断，间接链可能不完整。`);
  }

  // Design documents are reported separately; they never count as a
  // production dependency even when they mention the target by name.
  const designReferences = [];
  const targetMarker = path.posix.basename(targetFile.rel_path).toLowerCase();
  for (const file of filesById.values()) {
    if (classifyEvidenceSource(file.rel_path) !== 'design') continue;
    const chunks = db.prepare(
      'SELECT start_line, content FROM chunks WHERE file_id = ? ORDER BY start_line LIMIT 80',
    ).all(file.id);
    for (const chunk of chunks) {
      const index = String(chunk.content ?? '').toLowerCase().indexOf(targetMarker);
      if (index < 0) continue;
      const before = String(chunk.content).slice(0, index);
      designReferences.push({
        file: file.rel_path,
        line: (chunk.start_line ?? 1) + (before.match(/\n/g)?.length ?? 0),
        marker: targetMarker,
      });
      break;
    }
    if (designReferences.length >= 5) break;
  }

  // Evidence rows for the prompt and citations.
  const evidence = [];
  const byChunk = new Map();
  const evidenceIndex = new Map();
  const addEvidence = (fileId, relPath, line, summary, role, key) => {
    const chunk = chunkForLine(db, fileId, line);
    if (!chunk) return;
    const existing = byChunk.get(chunk.chunk_id);
    if (existing) {
      if (summary && !existing.relationSummary.includes(summary)) {
        existing.relationSummary = `${existing.relationSummary}；${summary}`.slice(0, 1200);
      }
      if (!existing.impactKeys.includes(key)) existing.impactKeys.push(key);
      evidenceIndex.set(key, chunk.chunk_id);
      return;
    }
    const locator = chunk.page != null
      ? `p${chunk.page}`
      : chunk.end_line > chunk.start_line
        ? `${chunk.start_line}-${chunk.end_line}`
        : `${chunk.start_line}`;
    const row = {
      evidenceId: null,
      chunkId: chunk.chunk_id,
      fileId: chunk.file_id,
      file: relPath,
      ext: chunk.ext,
      kind: chunk.kind,
      heading: chunk.heading,
      startLine: chunk.start_line,
      endLine: chunk.end_line,
      page: chunk.page,
      locator,
      quote: snippetFor(chunk.content, question),
      content: chunk.content,
      rank: 0,
      collectionId: chunk.collection_id ?? null,
      collectionName: chunk.collection_name ?? null,
      sources: [{ file: relPath, locator, chunkId: chunk.chunk_id }],
      dedupedCount: 0,
      conflictsWith: [],
      version: null,
      staleVersion: false,
      injection: null,
      provenance: fileProvenance({ path: relPath }),
      sourceKind: classifyEvidenceSource(relPath),
      evidenceType: 'impact',
      relations: [],
      relationSummary: summary,
      impact: { role, key },
      impactKeys: [key],
    };
    byChunk.set(chunk.chunk_id, row);
    evidence.push(row);
    evidenceIndex.set(key, chunk.chunk_id);
  };

  for (const symbol of targetSymbols.slice(0, 4)) {
    addEvidence(
      targetFile.id,
      targetFile.rel_path,
      symbol.line,
      `影响目标定义 ${symbol.kind === 'method' && symbol.owner ? `${symbol.owner}.` : ''}${symbol.name}（第 ${symbol.line} 行）`,
      'target',
      `target:${symbol.name}`,
    );
  }
  addEvidence(
    targetFile.id,
    targetFile.rel_path,
    1,
    `影响分析目标：${targetFile.rel_path}（${targetSourceKind === 'production' ? '生产代码' : targetSourceKind === 'test' ? '测试代码' : '设计文档'}）`,
    'target',
    `target:${targetFile.rel_path}`,
  );

  const productionDirect = direct.filter((item) => item.sourceKind === 'production');
  const testDirect = direct.filter((item) => item.sourceKind === 'test');
  for (const item of productionDirect.slice(0, 8)) {
    addEvidence(
      item.fileId,
      item.file,
      item.line,
      `直接影响（${item.certainty === 'confirmed' ? '已确认' : '可能'}）：${item.caller} → ${item.callee}（第 ${item.line} 行）`,
      'direct',
      item.key,
    );
  }
  for (const item of testDirect.slice(0, 2)) {
    addEvidence(
      item.fileId,
      item.file,
      item.line,
      `测试代码影响（不计入生产）：${item.caller} → ${item.callee}（第 ${item.line} 行）`,
      'test',
      item.key,
    );
  }
  for (const item of indirect.filter((entry) => entry.sourceKind === 'production').slice(0, 8)) {
    addEvidence(
      item.fileId,
      item.file,
      item.line,
      `间接影响（深度 ${item.depth}，可能）：${item.caller} 经 ${item.via} 被波及（第 ${item.line} 行）`,
      'indirect',
      item.key,
    );
  }
  for (const item of targetImports.slice(0, 3)) {
    addEvidence(
      item.importer_id,
      item.importer_path,
      item.line,
      `依赖关系：${item.importer_path} 导入 ${item.imported_name}`,
      'dependency',
      `import:${item.importer_id}:${item.line}:${item.imported_name}`,
    );
  }

  const result = {
    target: {
      kind: target.kind,
      file: targetFile.rel_path,
      name: target.name,
      sourceKind: targetSourceKind,
      symbols: targetSymbols.slice(0, 12).map((symbol) => ({
        name: symbol.name,
        kind: symbol.kind,
        owner: symbol.owner,
        line: symbol.line,
        params: symbol.params,
        returns: symbol.returns,
      })),
    },
    direct,
    indirect,
    dependencies: {
      imports: targetImports.map((row) => ({
        file: row.importer_path,
        line: row.line,
        importedName: row.imported_name,
        localName: row.local_name,
        sourceKind: classifyEvidenceSource(row.importer_path),
        evidenceKey: `import:${row.importer_id}:${row.line}:${row.imported_name}`,
      })),
      factories: [...targetFactories],
      classes: [...targetClasses],
    },
    features,
    risks,
    blindSpots,
    designReferences,
    counts: {
      directProduction: productionDirect.length,
      directTest: testDirect.length,
      indirectProduction: indirect.filter((item) => item.sourceKind === 'production').length,
      features: features.length,
      risks: risks.length,
      blindSpots: blindSpots.length,
    },
    evidence,
    evidenceIndex: Object.fromEntries(evidenceIndex),
  };
  return result;
}

export function mergeImpactEvidence(impactEvidence, baseEvidence) {
  if (!impactEvidence?.length) return baseEvidence;
  const result = [];
  const byChunk = new Map();
  const push = (item) => {
    const existing = byChunk.get(item.chunkId);
    if (existing) {
      if (item.impact && !existing.impact) existing.impact = item.impact;
      for (const key of item.impactKeys ?? []) {
        if (!(existing.impactKeys ?? []).includes(key)) {
          existing.impactKeys = [...(existing.impactKeys ?? []), key];
        }
      }
      if (item.relationSummary && !String(existing.relationSummary ?? '').includes(item.relationSummary)) {
        existing.relationSummary = [existing.relationSummary, item.relationSummary]
          .filter(Boolean).join('；').slice(0, 1200);
      }
      return;
    }
    const copy = { ...item };
    byChunk.set(copy.chunkId, copy);
    result.push(copy);
  };
  for (const item of impactEvidence) push(item);
  for (const item of baseEvidence ?? []) push(item);
  return result.map((item, index) => ({ ...item, evidenceId: `E${index + 1}` }));
}

function labelCertainty(value) {
  return value === 'confirmed' ? '已确认' : '可能';
}

export function formatImpactForPrompt(impact, evidence) {
  if (!impact) return '';
  const byChunk = new Map((evidence ?? []).map((item) => [item.chunkId, item.evidenceId]));
  const cite = (key) => {
    const chunkId = impact.evidenceIndex?.[key];
    const id = chunkId ? byChunk.get(chunkId) : null;
    return id ? `[${id}]` : '';
  };
  const lines = [];
  lines.push(`目标：${impact.target.file}（${impact.target.sourceKind === 'production' ? '生产代码' : impact.target.sourceKind === 'test' ? '测试代码' : '设计文档'}）`);
  const productionDirect = impact.direct.filter((item) => item.sourceKind === 'production');
  lines.push('直接影响（生产代码）：');
  if (!productionDirect.length) lines.push('- 未找到直接调用点或直接导入点。');
  for (const item of productionDirect.slice(0, 8)) {
    lines.push(`- ${item.file}:${item.line} ${item.caller} → ${item.callee}（${labelCertainty(item.certainty)}，${item.reason}）${cite(item.key)}`);
  }
  const testDirect = impact.direct.filter((item) => item.sourceKind === 'test');
  if (testDirect.length) {
    lines.push('测试代码影响（不计入生产影响）：');
    for (const item of testDirect.slice(0, 4)) {
      lines.push(`- ${item.file}:${item.line} ${item.caller} → ${item.callee}${cite(item.key)}`);
    }
  }
  lines.push('间接受影响（生产代码，静态可达）：');
  const indirect = impact.indirect.filter((item) => item.sourceKind === 'production');
  if (!indirect.length) lines.push('- 未找到可静态追踪的间接调用者。');
  for (const item of indirect.slice(0, 8)) {
    lines.push(`- ${item.file}:${item.line} ${item.caller} 经 ${item.via} 被波及（深度 ${item.depth}，可能）${cite(item.key)}`);
  }
  lines.push('依赖关系：');
  if (!impact.dependencies.imports.length) lines.push('- 未找到 import 依赖。');
  for (const item of impact.dependencies.imports.slice(0, 6)) {
    const citeKey = item.evidenceKey ?? `import:${item.file}:${item.line}:${item.importedName}`;
    lines.push(`- ${item.file}:${item.line} 导入 ${item.importedName}（${item.sourceKind === 'test' ? '测试代码' : '生产代码'}）${cite(citeKey)}`);
  }
  if (impact.dependencies.factories.length) {
    lines.push(`- 工厂：${impact.dependencies.factories.join('、')}`);
  }
  if (impact.dependencies.classes.length) {
    lines.push(`- 类：${impact.dependencies.classes.join('、')}`);
  }
  lines.push('用户入口（静态关联）：');
  if (!impact.features.length) lines.push('- 未找到 handler/route 形态的入口。');
  for (const feature of impact.features.slice(0, 6)) {
    const routes = feature.routes.map((route) => `${route.path}（第 ${route.line} 行）`).join('、');
    lines.push(`- ${feature.name}（${feature.file}:${feature.line}，${labelCertainty(feature.certainty)}）${routes ? `，同文件路由：${routes}` : ''}`);
  }
  lines.push('风险判断：');
  for (const risk of impact.risks) {
    lines.push(`- [${risk.level}] ${risk.title}：${risk.detail}${(risk.evidenceKeys ?? []).slice(0, 2).map(cite).join('')}`);
  }
  if (impact.designReferences.length) {
    lines.push('设计文档提及（不代表生产依赖）：');
    for (const ref of impact.designReferences) {
      lines.push(`- ${ref.file}:${ref.line} 提到 ${ref.marker}`);
    }
  }
  lines.push('盲区：');
  for (const spot of impact.blindSpots) lines.push(`- ${spot}`);
  return lines.join('\n').slice(0, 4500);
}

export function publicImpact(impact) {
  if (!impact) return null;
  const limit = (items, count = 20) => items.slice(0, count);
  return {
    target: impact.target,
    counts: impact.counts,
    direct: limit(impact.direct),
    indirect: limit(impact.indirect),
    dependencies: impact.dependencies,
    features: limit(impact.features),
    risks: impact.risks,
    blindSpots: impact.blindSpots,
    designReferences: impact.designReferences,
  };
}
