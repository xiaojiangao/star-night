import { watch } from 'node:fs';
import path from 'node:path';

import { isIgnoredRelPath, isIndexable } from './indexer.js';

/**
 * Debounced recursive watcher for one project. It never indexes by itself; the
 * server decides whether a change should start a background job. Tooling noise
 * (.git, node_modules, .startnight, editor swap files) is ignored so saving
 * code does not trigger a storm of reindexes.
 */
export function createProjectWatcher({
  root,
  onChange,
  debounceMs = 1200,
  onError = null,
}) {
  let timer = null;
  let watcher = null;
  let closed = false;

  const schedule = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!closed) onChange();
    }, debounceMs);
    if (typeof timer.unref === 'function') timer.unref();
  };

  const handleEvent = (_eventType, filename) => {
    if (closed || !filename) return;
    const rel = String(filename);
    if (isIgnoredRelPath(rel)) return;
    const ext = path.extname(rel).toLowerCase();
    if (ext && !isIndexable(ext)) return;
    schedule();
  };

  try {
    watcher = watch(root, { recursive: true }, handleEvent);
    watcher.on('error', (err) => {
      if (!closed) onError?.(err);
    });
  } catch (err) {
    onError?.(err);
    return null;
  }

  return {
    close() {
      closed = true;
      clearTimeout(timer);
      timer = null;
      try {
        watcher?.close();
      } catch {
        // already closed
      }
      watcher = null;
    },
  };
}
