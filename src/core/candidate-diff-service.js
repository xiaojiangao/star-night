import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createFixtureCandidateProvider, FIXTURE_NAMES } from './candidate-diff-fixtures.js';
import { analyzeImpact } from './impact-analysis.js';
import {
  applySearchReplaceEdits,
  buildUnifiedDiffFromContents,
} from './search-replace-diff.js';

const MAX_FILES = 20;
const MAX_DIFF_BYTES = 512 * 1024;
const BASELINE_TIMEOUT_MS = 60_000;
// 基线测试副本不复制版本库、应用状态和构建产物，其余项目文件（含 node_modules）完整复制，
// 确保测试在原项目之外的独立副本中执行。
const BASELINE_COPY_EXCLUDES = new Set([
  '.git', '.startnight', '.cache', 'tmp', '.tmp', 'coverage', 'release', 'dist',
]);
const SNAPSHOT_MAX_FILES = 3000;
const SNAPSHOT_EXCLUDES = new Set([
  '.git', 'node_modules', '.startnight', 'dist', 'release',
  'coverage', '.cache', 'tmp', '.tmp', 'src/web/react',
]);

export class CandidateDiffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CandidateDiffError';
    this.code = code;
  }
}

function parse(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizeRelativePath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
}

function errorCode(error) {
  return error?.code || 'CANDIDATE_FAILED';
}

function assertInside(root, rootReal, relative, allowedSet) {
  const normalized = normalizeRelativePath(relative);
  if (!normalized || normalized === '.' || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    throw new CandidateDiffError('OUT_OF_SCOPE', `候选路径越界：${relative}`);
  }
  const parts = normalized.split('/');
  if (parts.some((part) => part === '..' || part === '')) {
    throw new CandidateDiffError('OUT_OF_SCOPE', `候选路径包含穿越或空段：${relative}`);
  }
  if (!allowedSet.has(normalized)) {
    throw new CandidateDiffError('OUT_OF_SCOPE', `文件不在原提案范围内：${normalized}`);
  }
  const absolute = path.resolve(root, normalized);
  const relativeToRoot = path.relative(root, absolute);
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
    throw new CandidateDiffError('OUT_OF_SCOPE', `候选路径越出项目：${relative}`);
  }
  if (!existsSync(absolute)) {
    throw new CandidateDiffError('FILE_NOT_FOUND', `候选文件不存在：${normalized}`);
  }
  const real = realpathSync(absolute);
  const realRelative = path.relative(rootReal, real);
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new CandidateDiffError('OUT_OF_SCOPE', `符号链接指向项目外：${normalized}`);
  }
  if (!statSync(real).isFile()) {
    throw new CandidateDiffError('NOT_A_FILE', `候选路径不是文件：${normalized}`);
  }
  return { path: normalized, absolute: real };
}

export function validateCandidatePath(root, relative, allowedFiles) {
  const absoluteRoot = path.resolve(root);
  const rootReal = realpathSync(absoluteRoot);
  return assertInside(
    absoluteRoot,
    rootReal,
    relative,
    new Set(allowedFiles.map(normalizeRelativePath)),
  );
}

export function parseUnifiedDiff(filePath, diff, beforeContent) {
  const normalized = String(diff ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    throw new CandidateDiffError('DIFF_EMPTY', `候选 Diff 为空：${filePath}`);
  }
  if (Buffer.byteLength(normalized, 'utf8') > MAX_DIFF_BYTES) {
    throw new CandidateDiffError('DIFF_TOO_LARGE', `候选 Diff 过大：${filePath}`);
  }
  const lines = normalized.split('\n');
  if (!lines[0]?.startsWith('--- ') || !lines[1]?.startsWith('+++ ')) {
    throw new CandidateDiffError('DIFF_PARSE_FAILED', `缺少 unified diff 头：${filePath}`);
  }
  const headerPath = (line) => line.slice(4).trim().replace(/^[ab]\//, '');
  const oldPath = headerPath(lines[0]);
  const newPath = headerPath(lines[1]);
  if (oldPath !== newPath || oldPath !== filePath) {
    throw new CandidateDiffError(
      'DIFF_PARSE_FAILED',
      `Diff 路径与声明不一致：${filePath} / ${oldPath} / ${newPath}`,
    );
  }

  const beforeLines = String(beforeContent ?? '').replace(/\r\n/g, '\n').split('\n');
  const afterLines = [];
  let cursor = 0;
  let added = 0;
  let removed = 0;
  let hunks = 0;
  let index = 2;

  while (index < lines.length) {
    if (lines[index] === '' && index === lines.length - 1) break;
    const match = lines[index].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!match) {
      throw new CandidateDiffError('DIFF_PARSE_FAILED', `无法解析 hunk：${lines[index]}`);
    }
    hunks += 1;
    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    const start = oldCount === 0 ? oldStart : oldStart - 1;
    if (start < cursor || start > beforeLines.length) {
      throw new CandidateDiffError('DIFF_PARSE_FAILED', `hunk 行号越界：${filePath}`);
    }
    while (cursor < start) {
      afterLines.push(beforeLines[cursor]);
      cursor += 1;
    }

    let oldSeen = 0;
    let newSeen = 0;
    index += 1;
    while (index < lines.length && !lines[index].startsWith('@@ ')) {
      const line = lines[index];
      if (line === '' && index === lines.length - 1) {
        index += 1;
        break;
      }
      const tag = line[0];
      const text = line.slice(1);
      if (tag === ' ') {
        if (beforeLines[cursor] !== text) {
          throw new CandidateDiffError('DIFF_PARSE_FAILED', `上下文不匹配：${filePath}:${cursor + 1}`);
        }
        afterLines.push(text);
        cursor += 1;
        oldSeen += 1;
        newSeen += 1;
      } else if (tag === '-') {
        if (beforeLines[cursor] !== text) {
          throw new CandidateDiffError('DIFF_PARSE_FAILED', `删除行不匹配：${filePath}:${cursor + 1}`);
        }
        cursor += 1;
        oldSeen += 1;
        removed += 1;
      } else if (tag === '+') {
        afterLines.push(text);
        newSeen += 1;
        added += 1;
      } else if (tag !== '\\') {
        throw new CandidateDiffError('DIFF_PARSE_FAILED', `无法解析 Diff 行：${line.slice(0, 40)}`);
      }
      index += 1;
    }
    if (oldSeen !== oldCount || newSeen !== newCount) {
      throw new CandidateDiffError('DIFF_PARSE_FAILED', `hunk 计数不一致：${filePath}`);
    }
  }

  if (!hunks) throw new CandidateDiffError('DIFF_PARSE_FAILED', `没有 hunk：${filePath}`);
  while (cursor < beforeLines.length) {
    afterLines.push(beforeLines[cursor]);
    cursor += 1;
  }
  return {
    before: beforeLines.join('\n'),
    after: afterLines.join('\n'),
    diff: normalized,
    stats: { added, removed },
  };
}

function checkSyntax(filePath, content) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json') {
    try {
      JSON.parse(content);
      return { status: 'pass', detail: 'JSON 解析通过' };
    } catch (error) {
      return { status: 'fail', detail: error.message };
    }
  }
  if (!['.js', '.mjs', '.cjs'].includes(ext)) {
    return {
      status: 'not_applicable',
      detail: '当前版本只对 JS / JSON 做语法检查',
    };
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-candidate-syntax-'));
  const temp = path.join(dir, ext === '.cjs' ? 'candidate.cjs' : 'candidate.mjs');
  try {
    writeFileSync(temp, content, 'utf8');
    const result = spawnSync(process.execPath, ['--check', temp], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    return {
      status: result.status === 0 ? 'pass' : 'fail',
      detail: result.status === 0
        ? '语法检查通过'
        : (result.stderr || result.stdout || '语法检查失败').slice(-1000),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function walkFiles(root, relative = '', out = []) {
  const dir = path.join(root, relative);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SNAPSHOT_EXCLUDES.has(entry.name)) continue;
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (SNAPSHOT_EXCLUDES.has(child)) continue;
    if (entry.isDirectory()) {
      walkFiles(root, child, out);
    } else if (entry.isFile()) {
      out.push(child);
      if (out.length >= SNAPSHOT_MAX_FILES) return out;
    }
  }
  return out;
}

function snapshotProject(root) {
  const files = walkFiles(root);
  const hashes = new Map();
  for (const file of files) {
    try {
      hashes.set(
        file,
        createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex'),
      );
    } catch {
      // Files changing while snapshotting are reported as changed.
    }
  }
  return { files: hashes, tooLarge: files.length >= SNAPSHOT_MAX_FILES };
}

function changedFiles(before, after) {
  if (before.tooLarge || after.tooLarge) return null;
  const changed = [];
  for (const [file, hash] of before.files) {
    if (!after.files.has(file) || after.files.get(file) !== hash) changed.push(file);
  }
  for (const file of after.files.keys()) {
    if (!before.files.has(file)) changed.push(file);
  }
  return [...new Set(changed)].sort().slice(0, 40);
}

function baselineCopyFilter(root) {
  const absoluteRoot = path.resolve(root);
  return (source) => {
    const relative = path.relative(absoluteRoot, source);
    if (!relative) return true;
    const topLevel = relative.split(path.sep)[0];
    return !BASELINE_COPY_EXCLUDES.has(topLevel);
  };
}

function cleanupBaselineCopy(copyRoot, removeCopy) {
  try {
    removeCopy(copyRoot);
    return { status: 'pass', detail: '临时项目副本已清理' };
  } catch (error) {
    return { status: 'fail', detail: error.message };
  }
}

function projectMutationEvidence(before, after) {
  const changed = changedFiles(before, after);
  return {
    projectUnchanged: changed ? changed.length === 0 : null,
    changedFiles: changed ?? [],
    snapshotComplete: changed !== null,
  };
}

/**
 * 在当前项目的独立临时副本中执行基线测试。
 * 原项目目录只读，不作为测试工作目录，也没有把候选 Diff 应用到副本。
 */
export async function runBaselineTests(root, {
  tempRoot = os.tmpdir(),
  removeCopy = (dir) => rmSync(dir, {
    recursive: true, force: true, maxRetries: 5, retryDelay: 50,
  }),
} = {}) {
  const packageFile = path.join(root, 'package.json');
  if (!existsSync(packageFile)) {
    return {
      status: 'not_applicable',
      execution: 'none',
      detail: '项目没有 package.json',
      command: null,
    };
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
  } catch (error) {
    return {
      status: 'not_applicable',
      execution: 'none',
      detail: `package.json 无法解析：${error.message}`,
      command: null,
    };
  }
  if (!pkg?.scripts?.test) {
    return {
      status: 'not_applicable',
      execution: 'none',
      detail: 'package.json 没有 test 脚本',
      command: null,
    };
  }

  const before = snapshotProject(root);
  const started = Date.now();
  let copyRoot = null;
  try {
    copyRoot = mkdtempSync(path.join(tempRoot, 'startnight-baseline-'));
    await cp(root, copyRoot, {
      recursive: true,
      filter: baselineCopyFilter(root),
    });
  } catch (error) {
    const cleanup = copyRoot
      ? cleanupBaselineCopy(copyRoot, removeCopy)
      : { status: 'not_applicable', detail: '未创建临时副本' };
    const evidence = projectMutationEvidence(before, snapshotProject(root));
    const detail = `临时项目副本创建失败：${error.message}`;
    return {
      status: 'error',
      testStatus: 'not_run',
      execution: 'temp_copy',
      command: 'npm test',
      copy: { status: 'fail', detail },
      cleanup,
      durationMs: Date.now() - started,
      ...evidence,
      detail: cleanup.status === 'fail'
        ? `${detail}；临时副本清理也失败：${cleanup.detail}`
        : detail,
    };
  }

  const result = spawnSync('npm', ['test'], {
    cwd: copyRoot,
    env: { ...process.env, CI: '1' },
    encoding: 'utf8',
    timeout: BASELINE_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
    shell: true,
  });
  const cleanup = cleanupBaselineCopy(copyRoot, removeCopy);
  const evidence = projectMutationEvidence(before, snapshotProject(root));
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const testStatus = timedOut
    ? 'timeout'
    : result.error
      ? 'error'
      : result.status === 0 ? 'pass' : 'fail';

  const details = [];
  let status = testStatus;
  if (timedOut) {
    details.push(`基线测试在 ${BASELINE_TIMEOUT_MS}ms 内未完成`);
  } else if (result.error) {
    status = 'error';
    details.push(`基线测试执行失败：${result.error.message}`);
  }
  if (cleanup.status === 'fail') {
    status = 'error';
    details.push(`临时副本清理失败：${cleanup.detail}`);
  }
  if (evidence.projectUnchanged === false) {
    status = 'error';
    details.push('原项目文件在基线测试期间发生变化（基线测试未在原项目中执行）');
  }
  if (!evidence.snapshotComplete) {
    details.push('原项目文件过多，未能完成全量快照');
  }
  return {
    status,
    testStatus,
    execution: 'temp_copy',
    command: 'npm test',
    exitCode: result.status,
    durationMs: Date.now() - started,
    stdoutTail: String(result.stdout || '').slice(-4000),
    stderrTail: String(result.stderr || '').slice(-4000),
    copy: { status: 'pass', detail: '基线测试在独立临时项目副本中执行' },
    cleanup,
    ...evidence,
    detail: details.length ? details.join('；') : undefined,
  };
}

function recomputeImpact(db, projectId, files) {
  const parts = [];
  const features = new Map();
  const risks = new Map();
  const blindSpots = new Set();
  for (const file of files) {
    const impact = analyzeImpact(db, {
      projectId,
      question: `修改 ${file.path} 会影响哪些模块、函数和用户功能？`,
    });
    if (!impact) {
      parts.push({ file: file.path, found: false });
      continue;
    }
    parts.push({
      file: file.path,
      found: true,
      target: impact.target,
      counts: impact.counts,
      features: impact.features.length,
    });
    for (const feature of impact.features) {
      features.set(`${feature.file}:${feature.name}`, feature);
    }
    for (const risk of impact.risks) {
      risks.set(`${risk.kind}:${risk.title}`, risk);
    }
    for (const spot of impact.blindSpots) blindSpots.add(spot);
  }
  blindSpots.add('候选 Diff 未应用到项目；影响范围基于当前代码静态重算。');
  return {
    basis: 'current_code',
    files: parts,
    counts: {
      directProduction: parts.reduce((sum, item) => sum + Number(item.counts?.directProduction || 0), 0),
      indirectProduction: parts.reduce((sum, item) => sum + Number(item.counts?.indirectProduction || 0), 0),
      features: features.size,
    },
    features: [...features.values()].slice(0, 20),
    risks: [...risks.values()].slice(0, 20),
    blindSpots: [...blindSpots],
  };
}

function candidateView(row) {
  if (!row) return null;
  const body = parse(row.candidate_json, {});
  return {
    ...body,
    id: row.id,
    proposalId: row.proposal_id,
    version: row.version,
    status: row.status,
    source: row.source,
    createdAt: row.created_at,
  };
}

export class CandidateDiffService {
  constructor({ db, projectId, root }) {
    if (!db) throw new Error('CandidateDiffService 需要数据库连接。');
    if (!projectId) throw new Error('CandidateDiffService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root || process.cwd());
  }

  list(proposalId) {
    return this.db.prepare(`
      SELECT * FROM change_proposal_candidates
      WHERE project_id = ? AND proposal_id = ?
      ORDER BY version DESC
    `).all(this.projectId, String(proposalId ?? '')).map(candidateView);
  }

  get(id) {
    return candidateView(this.db.prepare(
      'SELECT * FROM change_proposal_candidates WHERE id = ? AND project_id = ?',
    ).get(String(id ?? ''), this.projectId));
  }

  async generate(proposalId, {
    fixture = 'normal',
    provider = null,
    runBaseline = true,
  } = {}) {
    if (!FIXTURE_NAMES.has(fixture)) {
      throw new CandidateDiffError('FIXTURE_UNKNOWN', `未知候选 Diff fixture：${fixture}`);
    }
    const proposalRow = this.db.prepare(
      'SELECT * FROM change_proposals WHERE id = ? AND project_id = ?',
    ).get(String(proposalId ?? ''), this.projectId);
    if (!proposalRow) throw new CandidateDiffError('PROPOSAL_NOT_FOUND', '找不到变更提案。');
    if (proposalRow.status !== 'reviewed') {
      throw new CandidateDiffError(
        'PROPOSAL_NOT_REVIEWED',
        `只有 reviewed 提案可以生成候选 Diff；当前状态：${proposalRow.status}`,
      );
    }
    const proposal = parse(proposalRow.proposal_json, {});
    const allowed = [...new Set([
      proposal.targetFile,
      ...(proposal.files ?? []).map((item) => item.file),
    ].filter(Boolean))];
    if (!allowed.length) {
      throw new CandidateDiffError('PROPOSAL_SCOPE_EMPTY', '提案没有可修改文件范围。');
    }

    const rootReal = realpathSync(this.root);
    const allowedSet = new Set(allowed.map(normalizeRelativePath));
    const files = [];
    for (const file of allowed) {
      const checked = assertInside(this.root, rootReal, file, allowedSet);
      files.push({
        path: checked.path,
        content: readFileSync(checked.absolute, 'utf8'),
      });
    }

    const versionRow = this.db.prepare(`
      SELECT COALESCE(MAX(version), 0) + 1 AS version
      FROM change_proposal_candidates
      WHERE project_id = ? AND proposal_id = ?
    `).get(this.projectId, proposalRow.id);
    const version = Number(versionRow.version);
    const id = randomUUID();
    const createdAt = Date.now();
    const source = provider?.id || `fixture:${fixture}`;
    this.db.prepare(`
      INSERT INTO change_proposal_candidates
        (id, proposal_id, project_id, version, status, source, candidate_json, created_at)
      VALUES (?, ?, ?, ?, 'generated', ?, '{}', ?)
    `).run(id, proposalRow.id, this.projectId, version, source, createdAt);

    let generationProtocol = 'unknown';
    let body;
    try {
      const selectedProvider = provider || createFixtureCandidateProvider({ fixture });
      const generated = await selectedProvider.generate({ proposal, files });
      const items = Array.isArray(generated?.files) ? generated.files : null;
      if (!items) {
        throw new CandidateDiffError('CANDIDATE_INVALID', '候选 Provider 返回格式无效。');
      }
      if (!items.length) {
        throw new CandidateDiffError('DIFF_EMPTY', '候选 Diff 为空。');
      }
      if (items.length > MAX_FILES) {
        throw new CandidateDiffError('DIFF_TOO_MANY_FILES', `候选 Diff 文件数超过 ${MAX_FILES}。`);
      }

      const scopeViolations = [];
      const parsedFiles = [];
      for (const item of items) {
        const requested = String(item?.path ?? '');
        const hasDiff = typeof item?.diff === 'string';
        const hasEdits = Array.isArray(item?.edits);
        if (hasDiff === hasEdits) {
          throw new CandidateDiffError('CANDIDATE_INVALID', `候选文件必须提供 diff 或 edits：${requested}`);
        }
        const protocol = hasEdits ? 'search-replace' : 'unified-diff';
        if (generationProtocol !== 'unknown' && generationProtocol !== protocol) {
          throw new CandidateDiffError(
            'CANDIDATE_PROTOCOL_MIXED',
            '同一候选不能混用 unified diff 与 Search/Replace。',
          );
        }
        generationProtocol = protocol;
        let checked;
        try {
          checked = assertInside(this.root, rootReal, requested, allowedSet);
        } catch (error) {
          if (error instanceof CandidateDiffError && error.code === 'OUT_OF_SCOPE') {
            scopeViolations.push({ path: requested, reason: error.message });
            continue;
          }
          throw error;
        }
        const before = files.find((file) => file.path === checked.path)?.content ?? '';
        let diff = item.diff;
        if (hasEdits) {
          if (!item.fileHash) {
            throw new CandidateDiffError(
              'FILE_HASH_REQUIRED',
              `${checked.path} 缺少读取时的文件哈希。`,
            );
          }
          const applied = applySearchReplaceEdits({
            path: checked.path,
            before,
            fileHash: item.fileHash,
            edits: item.edits,
          });
          diff = buildUnifiedDiffFromContents(checked.path, before, applied.after);
        }
        const parsed = parseUnifiedDiff(checked.path, diff, before);
        const syntax = checkSyntax(checked.path, parsed.after);
        parsedFiles.push({
          path: checked.path,
          before: parsed.before,
          after: parsed.after,
          diff: parsed.diff,
          stats: parsed.stats,
          checks: {
            format: 'pass',
            syntax,
          },
        });
      }

      if (scopeViolations.length) {
        body = {
          schemaVersion: 1,
          proposalId: proposalRow.id,
          status: 'out_of_scope',
          source,
          generationProtocol,
          scope: { allowedFiles: allowed, changedFiles: [], violations: scopeViolations },
          files: [],
          checks: {
            candidateDiff: { status: 'out_of_scope', reasons: scopeViolations.map((item) => item.reason) },
            static: { status: 'not_run', files: [] },
            baselineTest: { status: 'not_run', execution: 'none', detail: '候选 Diff 越界，未执行基线测试' },
            behavior: { status: 'not_run', detail: '候选 Diff 未应用，行为测试未执行' },
            projectWrite: { status: 'none', detail: '项目文件未修改' },
          },
          impact: {
            basis: 'current_code',
            status: 'not_computed',
            reason: '候选 Diff 越界，未重算影响范围',
          },
        };
        this._finish(id, 'out_of_scope', body);
        return this.get(id);
      }

      const staticFiles = parsedFiles.map((file) => ({
        path: file.path,
        status: file.checks.syntax.status,
        detail: file.checks.syntax.detail,
      }));
      const staticPass = staticFiles.every((file) => file.status !== 'fail');
      if (!staticPass) {
        body = {
          schemaVersion: 1,
          proposalId: proposalRow.id,
          status: 'failed',
          source,
          generationProtocol,
          scope: { allowedFiles: allowed, changedFiles: parsedFiles.map((file) => file.path), violations: [] },
          files: parsedFiles,
          checks: {
            candidateDiff: { status: 'pass', reasons: [] },
            static: { status: 'fail', files: staticFiles },
            baselineTest: { status: 'not_run', execution: 'none', detail: '静态检查失败，未执行基线测试' },
            behavior: { status: 'not_run', detail: '候选 Diff 未应用，行为测试未执行' },
            projectWrite: { status: 'none', detail: '项目文件未修改' },
          },
          impact: recomputeImpact(this.db, this.projectId, parsedFiles),
        };
        this._finish(id, 'failed', body);
        return this.get(id);
      }

      const baselineTest = runBaseline !== false
        ? await runBaselineTests(this.root)
        : { status: 'not_run', execution: 'none', detail: '未请求基线测试' };
      body = {
        schemaVersion: 1,
        proposalId: proposalRow.id,
        status: 'validated',
        source,
        generationProtocol,
        scope: {
          allowedFiles: allowed,
          changedFiles: parsedFiles.map((file) => file.path),
          violations: [],
        },
        files: parsedFiles,
        checks: {
          candidateDiff: { status: 'pass', reasons: [] },
          static: { status: 'pass', files: staticFiles },
          baselineTest,
          behavior: { status: 'not_run', detail: '候选 Diff 未应用，行为测试未执行' },
          projectWrite: { status: 'none', detail: '项目文件未修改' },
        },
        impact: recomputeImpact(this.db, this.projectId, parsedFiles),
      };
      this._finish(id, 'validated', body);
      return this.get(id);
    } catch (error) {
      body = {
        schemaVersion: 1,
        proposalId: proposalRow.id,
        status: 'failed',
        source,
        generationProtocol,
        error: {
          code: errorCode(error),
          message: error.message,
        },
        scope: { allowedFiles: allowed, changedFiles: [], violations: [] },
        files: [],
        checks: {
          candidateDiff: { status: 'fail', reasons: [error.message] },
          static: { status: 'not_run', files: [] },
          baselineTest: { status: 'not_run', execution: 'none', detail: '候选 Diff 失败，未执行基线测试' },
          behavior: { status: 'not_run', detail: '候选 Diff 未应用，行为测试未执行' },
          projectWrite: { status: 'none', detail: '项目文件未修改' },
        },
        impact: {
          basis: 'current_code',
          status: 'not_computed',
          reason: '候选 Diff 失败，未重算影响范围',
        },
      };
      this._finish(id, 'failed', body);
      return this.get(id);
    }
  }

  _finish(id, status, body) {
    this.db.prepare(`
      UPDATE change_proposal_candidates
      SET status = ?, candidate_json = ?
      WHERE id = ? AND project_id = ?
    `).run(status, JSON.stringify(body), id, this.projectId);
  }
}

export function createCandidateDiffService(options) {
  return new CandidateDiffService(options);
}
