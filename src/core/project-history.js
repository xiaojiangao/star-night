import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function historyPath() {
  const home = process.env.STARTNIGHT_HOME || path.join(os.homedir(), '.startnight');
  return path.join(home, 'projects.json');
}

function emptyHistory() {
  return { version: 1, lastRoot: null, recent: [] };
}

function isExistingDir(root) {
  try {
    return existsSync(root) && statSync(root).isDirectory();
  } catch {
    return false;
  }
}

export function loadProjectHistory(filePath = historyPath()) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const recent = Array.isArray(parsed?.recent)
      ? parsed.recent
        .filter((item) => item && typeof item.root === 'string')
        .filter((item) => isExistingDir(item.root))
        .map((item) => ({
          root: item.root,
          name: String(item.name || path.basename(item.root)),
          lastOpenedAt: Number(item.lastOpenedAt) || 0,
        }))
      : [];
    const storedLast = typeof parsed?.lastRoot === 'string' ? parsed.lastRoot : null;
    const lastRoot = storedLast && isExistingDir(storedLast) ? storedLast : (recent[0]?.root ?? null);
    return {
      version: 1,
      lastRoot,
      recent,
    };
  } catch {
    return emptyHistory();
  }
}

function persist(history, filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(history, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(temp, filePath);
}

export function recordProjectOpen(rootInput, nameInput = null, filePath = historyPath()) {
  const root = path.resolve(rootInput);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`项目目录不存在：${root}`);
  }
  const history = loadProjectHistory(filePath);
  const entry = {
    root,
    name: String(nameInput || path.basename(root)),
    lastOpenedAt: Date.now(),
  };
  history.lastRoot = root;
  history.recent = [entry, ...history.recent.filter((item) => item.root !== root)].slice(0, 10);
  persist(history, filePath);
  return entry;
}

export function removeRecentProject(rootInput, filePath = historyPath()) {
  const root = path.resolve(rootInput);
  const history = loadProjectHistory(filePath);
  history.recent = history.recent.filter((item) => item.root !== root);
  if (history.lastRoot === root) {
    history.lastRoot = history.recent[0]?.root ?? null;
  }
  persist(history, filePath);
  return history;
}
