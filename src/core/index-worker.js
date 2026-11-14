import { parentPort, workerData } from 'node:worker_threads';

import { closeProject, openProject } from './db.js';
import { indexProject } from './indexer.js';

/**
 * Indexing runs in a worker so the HTTP server (and therefore the UI) keeps
 * responding while a large folder is parsed. Progress is streamed back; the
 * worker owns its own SQLite connection for the duration of the job.
 */
const { root } = workerData;
let project = null;

try {
  project = openProject(root);
  const stats = indexProject({
    db: project.db,
    projectId: project.projectId,
    root,
    onProgress: (progress) => {
      parentPort.postMessage({ type: 'progress', progress });
    },
  });
  parentPort.postMessage({ type: 'done', stats });
} catch (err) {
  parentPort.postMessage({ type: 'error', error: err.message });
} finally {
  if (project) closeProject(project);
}
