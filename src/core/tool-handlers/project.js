import path from 'node:path';

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params)?.count ?? 0);
}

function indexStatus(files) {
  if (files.failed > 0) return 'degraded';
  if (files.files === 0) return 'empty';
  if (files.ready < files.files) return 'indexing';
  return 'ready';
}

export function createProjectHandlers({ db, projectId, root }) {
  return {
    'project.status': async (args) => {
      const include = new Set(args.include ?? ['index', 'jobs', 'documents']);
      const project = db.prepare('SELECT id, root FROM projects WHERE id = ?').get(projectId);
      const content = {
        projectId,
        root: project?.root ?? path.resolve(root),
      };

      if (include.has('index')) {
        const files = db.prepare(`
          SELECT
            COUNT(*) AS files,
            SUM(CASE WHEN index_status = 'ready' THEN 1 ELSE 0 END) AS ready,
            SUM(CASE WHEN index_status = 'error' THEN 1 ELSE 0 END) AS failed
          FROM files WHERE project_id = ?
        `).get(projectId);
        content.index = {
          state: indexStatus({
            files: Number(files?.files ?? 0),
            ready: Number(files?.ready ?? 0),
            failed: Number(files?.failed ?? 0),
          }),
          files: Number(files?.files ?? 0),
          failed: Number(files?.failed ?? 0),
        };
      }

      if (include.has('jobs')) {
        content.jobs = {
          running: count(db, "SELECT COUNT(*) AS count FROM jobs WHERE project_id = ? AND status = 'running'", projectId),
          paused: count(db, "SELECT COUNT(*) AS count FROM jobs WHERE project_id = ? AND status = 'paused'", projectId),
        };
      }

      if (include.has('documents')) {
        content.documents = {
          open: count(db, 'SELECT COUNT(*) AS count FROM document_sessions WHERE document_id IN (SELECT id FROM documents WHERE project_id = ?) AND closed_at IS NULL', projectId),
          dirty: count(db, 'SELECT COUNT(*) AS count FROM document_sessions WHERE document_id IN (SELECT id FROM documents WHERE project_id = ?) AND closed_at IS NULL AND dirty = 1', projectId),
        };
      }

      return {
        content,
        sourceRef: `project:${projectId}`,
      };
    },
  };
}
