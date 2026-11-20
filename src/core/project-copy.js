import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';

/**
 * Shared helpers for creating an isolated project copy and comparing the
 * original project before/after an out-of-tree run.
 *
 * These helpers intentionally describe file copying and integrity evidence
 * only. They are not a sandbox and do not isolate processes, network or file
 * access outside the copy.
 */
export const BASELINE_COPY_EXCLUDES = new Set([
  '.git', '.startnight', '.cache', 'tmp', '.tmp', 'coverage', 'release', 'dist',
]);

export const SNAPSHOT_MAX_FILES = 3000;

export const SNAPSHOT_EXCLUDES = new Set([
  '.git', 'node_modules', '.startnight', 'dist', 'release',
  'coverage', '.cache', 'tmp', '.tmp', 'src/web/react',
]);

export function walkFiles(root, relative = '', out = []) {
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

export function snapshotProject(root) {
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

export function changedFiles(before, after) {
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

export function baselineCopyFilter(root) {
  const absoluteRoot = path.resolve(root);
  return (source) => {
    const relative = path.relative(absoluteRoot, source);
    if (!relative) return true;
    const topLevel = relative.split(path.sep)[0];
    return !BASELINE_COPY_EXCLUDES.has(topLevel);
  };
}

export function cleanupBaselineCopy(copyRoot, removeCopy) {
  try {
    removeCopy(copyRoot);
    return { status: 'pass', detail: '临时项目副本已清理' };
  } catch (error) {
    return { status: 'fail', detail: error.message };
  }
}

export function projectMutationEvidence(before, after) {
  const changed = changedFiles(before, after);
  return {
    projectUnchanged: changed ? changed.length === 0 : null,
    changedFiles: changed ?? [],
    snapshotComplete: changed !== null,
  };
}

/**
 * Copy a project tree with the standard exclusions. Electron's patched fs
 * treats .asar as a package archive and can fail on node_modules; original-fs
 * bypasses that patch while keeping the same copy semantics. Node tests use
 * node:fs/promises.
 */
export async function copyProjectTree(root, destination) {
  const options = { recursive: true, filter: baselineCopyFilter(root) };
  if (process.versions?.electron) {
    try {
      const originalFs = (await import('original-fs')).default;
      if (originalFs?.promises?.cp) {
        return await originalFs.promises.cp(root, destination, options);
      }
    } catch {
      // Fall through to node:fs/promises.
    }
  }
  return cp(root, destination, options);
}

export function summarizeSnapshot(snapshot) {
  if (!snapshot || snapshot.tooLarge) return null;
  const entries = [...snapshot.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const [file, value] of entries) hash.update(`${file}\0${value}\n`);
  return hash.digest('hex');
}
