import { closeProject, openProject } from './db.js';
import { createLaneScheduler } from './lane-scheduler.js';
import { createWriteScheduler } from './write-scheduler.js';

/**
 * One DatabaseWriter connection per project root. Request handlers acquire a
 * shared handle; the index job uses the same connection, so there is never a
 * second writer for the same database inside the app process.
 */
export function createProjectStore({
  processInstanceId = null,
  singleInstanceOwned = false,
} = {}) {
  const cache = new Map();

  function ensure(root) {
    let project = cache.get(root);
    if (!project) {
      project = openProject(root, { processInstanceId, singleInstanceOwned });
      project.refs = 0;
      project.writes = createWriteScheduler();
      project.lanes = createLaneScheduler();
      cache.set(root, project);
    }
    return project;
  }

  function acquire(root) {
    const project = ensure(root);
    project.refs += 1;
    return project;
  }

  function release(project) {
    if (!project) return;
    project.refs = Math.max(0, (project.refs || 0) - 1);
  }

  function closeAll() {
    for (const project of cache.values()) {
      project.writes?.close();
      project.lanes?.close();
      closeProject(project);
    }
    cache.clear();
  }

  function closeIdle() {
    for (const [root, project] of cache.entries()) {
      if ((project.refs || 0) > 0) continue;
      project.writes?.close();
      project.lanes?.close();
      closeProject(project);
      cache.delete(root);
    }
  }

  function roots() {
    return [...cache.keys()];
  }

  return {
    ensure, acquire, release, closeAll, closeIdle, roots,
  };
}
