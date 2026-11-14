import { randomUUID } from 'node:crypto';

export class TodoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TodoError';
    this.code = code;
  }
}

/**
 * CORE-06: project todos and reminders. Reminders are local only; missed
 * reminders are returned in aggregate instead of firing a storm of toasts.
 */
export class TodoService {
  constructor({ db, projectId }) {
    this.db = db;
    this.projectId = projectId;
  }

  list({ status = null, limit = 200 } = {}) {
    const rows = status
      ? this.db.prepare(`
          SELECT * FROM todos WHERE project_id = ? AND status = ?
          ORDER BY COALESCE(due_at, 9223372036854775807), priority DESC, created_at ASC
          LIMIT ?
        `).all(this.projectId, status, limit)
      : this.db.prepare(`
          SELECT * FROM todos WHERE project_id = ?
          ORDER BY COALESCE(due_at, 9223372036854775807), priority DESC, created_at ASC
          LIMIT ?
        `).all(this.projectId, limit);
    return rows.map(rowView);
  }

  get(id) {
    const row = this.db.prepare(
      'SELECT * FROM todos WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return row ? rowView(row) : null;
  }

  create({ title, notes = null, priority = 1, dueAt = null, reminderAt = null } = {}) {
    if (!title || !String(title).trim()) {
      throw new TodoError('TODO_TITLE', '待办需要标题。');
    }
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO todos
        (id, project_id, title, notes, status, priority, due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      String(title).trim(),
      notes == null ? null : String(notes),
      Number(priority) || 1,
      dueAt == null ? null : Number(dueAt),
      now,
      now,
    );
    if (reminderAt != null) {
      this.createReminder({ todoId: id, title: String(title).trim(), dueAt: reminderAt });
    }
    return this.get(id);
  }

  update(id, fields = {}) {
    const current = this.get(id);
    if (!current) throw new TodoError('TODO_NOT_FOUND', '找不到待办。');
    const next = {
      title: fields.title == null ? current.title : String(fields.title).trim(),
      notes: fields.notes === undefined ? current.notes : fields.notes,
      priority: fields.priority == null ? current.priority : Number(fields.priority) || 1,
      dueAt: fields.dueAt === undefined ? current.dueAt : fields.dueAt,
    };
    this.db.prepare(`
      UPDATE todos SET title = ?, notes = ?, priority = ?, due_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(
      next.title,
      next.notes,
      next.priority,
      next.dueAt == null ? null : Number(next.dueAt),
      Date.now(),
      id,
      this.projectId,
    );
    return this.get(id);
  }

  complete(id) {
    const todo = this.get(id);
    if (!todo) throw new TodoError('TODO_NOT_FOUND', '找不到待办。');
    const now = Date.now();
    this.db.prepare(`
      UPDATE todos SET status = 'done', completed_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(now, now, id, this.projectId);
    this.db.prepare(`
      UPDATE reminders SET status = 'cancelled'
      WHERE project_id = ? AND todo_id = ? AND status = 'pending'
    `).run(this.projectId, id);
    return this.get(id);
  }

  reopen(id) {
    const todo = this.get(id);
    if (!todo) throw new TodoError('TODO_NOT_FOUND', '找不到待办。');
    this.db.prepare(`
      UPDATE todos SET status = 'open', completed_at = NULL, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), id, this.projectId);
    return this.get(id);
  }

  remove(id) {
    this.db.prepare(
      'DELETE FROM reminders WHERE project_id = ? AND todo_id = ?',
    ).run(this.projectId, id);
    this.db.prepare(
      'DELETE FROM todos WHERE id = ? AND project_id = ?',
    ).run(id, this.projectId);
    return { removed: id };
  }

  createReminder({ todoId = null, title, dueAt, } = {}) {
    if (!title || dueAt == null) {
      throw new TodoError('REMINDER_FIELDS', '提醒需要标题与到期时间。');
    }
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO reminders
        (id, project_id, todo_id, title, due_at, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)
    `).run(id, this.projectId, todoId, String(title), Number(dueAt), Date.now());
    return this.reminder(id);
  }

  reminders({ status = null, limit = 100 } = {}) {
    const rows = status
      ? this.db.prepare(`
          SELECT * FROM reminders WHERE project_id = ? AND status = ?
          ORDER BY due_at ASC LIMIT ?
        `).all(this.projectId, status, limit)
      : this.db.prepare(`
          SELECT * FROM reminders WHERE project_id = ?
          ORDER BY due_at ASC LIMIT ?
        `).all(this.projectId, limit);
    return rows.map(reminderView);
  }

  reminder(id) {
    const row = this.db.prepare(
      'SELECT * FROM reminders WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return row ? reminderView(row) : null;
  }

  /** Due reminders are aggregated: overdue ones stay in one list. */
  due(now = Date.now(), { limit = 20 } = {}) {
    return this.db.prepare(`
      SELECT * FROM reminders
      WHERE project_id = ? AND status = 'pending' AND due_at <= ?
      ORDER BY due_at ASC LIMIT ?
    `).all(this.projectId, now, limit).map(reminderView);
  }

  acknowledge(ids = []) {
    const now = Date.now();
    const update = this.db.prepare(`
      UPDATE reminders SET status = 'notified', notified_at = ?
      WHERE id = ? AND project_id = ? AND status = 'pending'
    `);
    let changed = 0;
    for (const id of ids) changed += Number(update.run(now, String(id), this.projectId).changes || 0);
    return changed;
  }
}

function rowView(row) {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status,
    priority: row.priority,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function reminderView(row) {
  return {
    id: row.id,
    todoId: row.todo_id,
    title: row.title,
    dueAt: row.due_at,
    status: row.status,
    notifiedAt: row.notified_at,
  };
}

export function createTodoService(options) {
  return new TodoService(options);
}
