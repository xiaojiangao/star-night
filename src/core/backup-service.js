import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  SCHEMA_VERSION,
  inspectDatabaseFile,
  rebindProjectDatabase,
} from './db.js';

export class BackupError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function sqlPath(value) {
  return String(value).replace(/'/g, "''");
}

function ensureOutsideProject(root, target, label) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    throw new BackupError('BACKUP_INSIDE_PROJECT', `${label}不能位于项目目录内。`);
  }
}

/**
 * R1-03: a backup is a consistent SQLite snapshot plus rules and a manifest.
 * Source files, provider keys and external personal collection roots are not
 * copied. The database includes memories/runs/jobs/tool calls/citations and the
 * local index; the target can rebuild any missing source files later.
 */
export function createProjectBackup({
  db,
  projectId,
  root,
  outputDir,
} = {}) {
  if (!db) throw new BackupError('DB_REQUIRED', '备份需要数据库连接。');
  if (!outputDir) throw new BackupError('OUTPUT_REQUIRED', '备份需要 outputDir。');
  ensureOutsideProject(root, outputDir, '备份目录');
  if (existsSync(outputDir)) {
    throw new BackupError('OUTPUT_EXISTS', '备份目录已存在，拒绝覆盖。');
  }

  const project = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId);
  if (!project) throw new BackupError('PROJECT_NOT_FOUND', '找不到要备份的项目。');

  const stage = `${outputDir}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(stage, { recursive: true });
  try {
    const dbFile = path.join(stage, 'startnight.db');
    db.exec(`VACUUM INTO '${sqlPath(dbFile)}'`);

    const rulesPath = path.join(root, '.startnight', 'rules.md');
    const rulesFile = path.join(stage, 'rules.md');
    if (existsSync(rulesPath)) copyFileSync(rulesPath, rulesFile);

    const inspected = inspectDatabaseFile(dbFile);
    if (!inspected.valid) throw new BackupError('DB_INTEGRITY', '备份数据库完整性检查失败。');

    const manifest = {
      schemaVersion: 1,
      appSchemaVersion: SCHEMA_VERSION,
      createdAt: Date.now(),
      project: { id: project.id, name: project.name, rootName: path.basename(root) },
      sourceFilesIncluded: false,
      indexIncluded: true,
      providerConfigIncluded: false,
      checksums: {
        'startnight.db': sha256File(dbFile),
        ...(existsSync(rulesFile) ? { 'rules.md': sha256File(rulesFile) } : {}),
      },
      counts: inspected.counts,
    };
    writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    renameSync(stage, outputDir);
    return {
      outputDir,
      manifest,
      verified: true,
      sourceFilesIncluded: false,
      requiresIndexRebuild: false,
      note: '源文件、Provider 密钥与外部个人集合根目录不在备份内；数据库包含本地索引。',
    };
  } catch (err) {
    try {
      rmSync(stage, { recursive: true, force: true });
    } catch {
      // best effort
    }
    throw err;
  }
}

export function verifyProjectBackup({ backupDir } = {}) {
  if (!backupDir) throw new BackupError('BACKUP_REQUIRED', '需要 backupDir。');
  const manifestPath = path.join(backupDir, 'manifest.json');
  const dbFile = path.join(backupDir, 'startnight.db');
  if (!existsSync(manifestPath) || !existsSync(dbFile)) {
    throw new BackupError('BACKUP_INCOMPLETE', '备份缺少 manifest.json 或 startnight.db。');
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new BackupError('MANIFEST_INVALID', 'manifest.json 不是合法 JSON。');
  }
  if (manifest.schemaVersion !== 1) {
    throw new BackupError('MANIFEST_VERSION', `不支持的备份版本：${manifest.schemaVersion}`);
  }
  if (!manifest.checksums || typeof manifest.checksums !== 'object'
    || typeof manifest.checksums['startnight.db'] !== 'string') {
    throw new BackupError('MANIFEST_INVALID', 'manifest.json 缺少 startnight.db 的 SHA-256。');
  }
  const backupRoot = path.resolve(backupDir);
  for (const [file, expected] of Object.entries(manifest.checksums)) {
    const target = path.resolve(backupRoot, file);
    const relative = path.relative(backupRoot, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BackupError('MANIFEST_INVALID', `manifest 文件路径越界：${file}`);
    }
    if (!existsSync(target)) {
      throw new BackupError('CHECKSUM_FILE_MISSING', `备份缺少文件：${file}`);
    }
    if (sha256File(target) !== expected) {
      throw new BackupError('CHECKSUM_MISMATCH', `备份文件 hash 不一致：${file}`);
    }
  }
  const inspected = inspectDatabaseFile(dbFile);
  if (!inspected.valid) {
    throw new BackupError('DB_INTEGRITY', '备份数据库完整性检查失败。');
  }
  for (const [table, count] of Object.entries(manifest.counts ?? {})) {
    if (inspected.counts[table] !== count) {
      throw new BackupError('COUNT_MISMATCH', `备份计数不一致：${table}`);
    }
  }
  return {
    valid: true,
    manifest,
    inspected,
    dbBytes: statSync(dbFile).size,
  };
}

/**
 * Restore into a new directory. The existing state directory is moved aside
 * first; a failed restore puts it back. Existing non-empty state requires
 * `force: true` and is never silently overwritten.
 */
export function restoreProjectBackup({
  backupDir,
  targetRoot,
  force = false,
} = {}) {
  if (!targetRoot) throw new BackupError('TARGET_REQUIRED', '需要 targetRoot。');
  const verified = verifyProjectBackup({ backupDir });
  const root = path.resolve(targetRoot);
  mkdirSync(root, { recursive: true });
  const stateDir = path.join(root, '.startnight');
  const previous = `${stateDir}.before-restore-${Date.now()}`;
  let movedPrevious = false;

  try {
    if (existsSync(stateDir)) {
      if (!force) {
        throw new BackupError('TARGET_EXISTS', '目标目录已有 .startnight；需要 force 才会替换。');
      }
      renameSync(stateDir, previous);
      movedPrevious = true;
    }
    mkdirSync(stateDir, { recursive: true });
    const dbFile = path.join(stateDir, 'startnight.db');
    copyFileSync(path.join(backupDir, 'startnight.db'), dbFile);
    if (existsSync(path.join(backupDir, 'rules.md'))) {
      copyFileSync(path.join(backupDir, 'rules.md'), path.join(stateDir, 'rules.md'));
    }

    const projectId = rebindProjectDatabase(dbFile, root);
    const inspected = inspectDatabaseFile(dbFile);
    if (!inspected.valid) throw new BackupError('DB_INTEGRITY', '恢复后数据库完整性失败。');
    for (const [table, count] of Object.entries(verified.manifest.counts ?? {})) {
      if (inspected.counts[table] !== count) {
        throw new BackupError('COUNT_MISMATCH', `恢复后计数不一致：${table}`);
      }
    }
    return {
      restored: true,
      targetRoot: root,
      projectId,
      counts: inspected.counts,
      previousStateDir: movedPrevious ? previous : null,
      sourceFilesIncluded: false,
      note: '源文件未包含在备份中；引用仍保留 quote，缺失源文件需要重新同步或重建。',
    };
  } catch (err) {
    try {
      rmSync(stateDir, { recursive: true, force: true });
      if (movedPrevious && existsSync(previous)) renameSync(previous, stateDir);
    } catch {
      // Keep the original error; rollback cleanup is best-effort.
    }
    throw err;
  }
}
