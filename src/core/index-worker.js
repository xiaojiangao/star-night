import { parentPort, workerData } from 'node:worker_threads';

import { closeProject, openProject } from './db.js';
import { indexProject } from './indexer.js';

/**
 * Indexing runs in a worker so the HTTP server (and therefore the UI) keeps
 * responding while a large folder is parsed. Progress is streamed back; the
 * worker owns its own SQLite connection for the duration of the job and closes
 * it *before* reporting completion, so the main thread never sees "done" while
 * the database file is still locked.
 */
const { root } = workerData;
let project = null;
let stats = null;
let failure = null;

try {
  project = openProject(root);
  stats = indexProject({
    db: project.db,
    projectId: project.projectId,
    root,
    onProgress: (progress) => {
      parentPort.postMessage({ type: 'progress', progress });
    },
  });
} catch (err) {
  failure = err.message;
} finally {
  if (project) closeProject(project);
}

if (failure) parentPort.postMessage({ type: 'error', error: failure });
else parentPort.postMessage({ type: 'done', stats });
