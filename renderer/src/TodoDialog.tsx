import { useEffect, useRef, useState } from 'react';

import type { ReminderItem, TodoItem } from './api';
import { cleanTodoTitle, parseTodoSource, stripTodoSource } from './todoSource';

export default function TodoDialog({
  open,
  onClose,
  todos,
  reminders,
  due,
  hint,
  onRefresh,
  onAction,
  onOpenTaskSource,
}: {
  open: boolean;
  onClose: () => void;
  todos: TodoItem[];
  reminders: ReminderItem[];
  due: ReminderItem[];
  hint: string;
  onRefresh: () => Promise<void> | void;
  onAction: (action: string, extra?: Record<string, unknown>) => Promise<void>;
  onOpenTaskSource?: (taskId: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState({ title: '', notes: '', due: '', reminder: '' });
  const [filter, setFilter] = useState<'open' | 'done'>('open');
  const shown = todos.filter((todo) => todo.status === filter);

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      void onRefresh();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function create() {
    const dueAt = form.due ? new Date(form.due).getTime() : null;
    const reminderAt = form.reminder ? new Date(form.reminder).getTime() : null;
    await onAction('create', {
      title: form.title,
      notes: form.notes,
      dueAt,
      reminderAt,
    });
    setForm({ title: '', notes: '', due: '', reminder: '' });
    setFilter('open');
  }

  return (
    <dialog className="sn-dialog" id="todoDialog" ref={ref} aria-label="待办与提醒" onCancel={onClose} onClose={onClose}>
      <div className="sn-dialog-head">
        <strong>待办与提醒</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        {hint && <p className="sn-note">{hint}</p>}
        {due.length > 0 && (
          <div className="sn-due-reminders">
            <strong>已到期提醒 · {due.length}</strong>
            {due.map((item) => <div key={item.id}>· {item.title}（{new Date(item.dueAt).toLocaleString()}）</div>)}
            <button className="mini-btn" type="button" onClick={() => void onAction('acknowledge', { ids: due.map((item) => item.id) })}>
              全部确认
            </button>
          </div>
        )}
        <div className="sn-todo-filters" id="todoFilters">
          <button
            className={`mini-btn${filter === 'open' ? ' active' : ''}`}
            id="todoFilterOpen"
            type="button"
            onClick={() => setFilter('open')}
          >
            待办 {todos.filter((todo) => todo.status === 'open').length}
          </button>
          <button
            className={`mini-btn${filter === 'done' ? ' active' : ''}`}
            id="todoFilterDone"
            type="button"
            onClick={() => setFilter('done')}
          >
            已完成 {todos.filter((todo) => todo.status === 'done').length}
          </button>
        </div>
        <div className="sn-todo-list">
          {shown.length === 0 && (
            <div className="empty-small">
              {filter === 'open' ? '没有未完成待办。' : '还没有已完成待办。'}
            </div>
          )}
          {shown.map((todo) => {
            const source = parseTodoSource(todo.notes);
            const noteText = stripTodoSource(todo.notes);
            const title = source ? cleanTodoTitle(todo.title) : todo.title;
            return (
              <div
                className={`sn-todo-row ${todo.status}`}
                key={todo.id}
                data-todo-id={todo.id}
                data-todo-status={todo.status}
                data-todo-source={source ? '1' : '0'}
              >
                <input
                  type="checkbox"
                  checked={todo.status === 'done'}
                  aria-label={todo.title}
                  onChange={() => void onAction(todo.status === 'done' ? 'reopen' : 'complete', { id: todo.id })}
                />
                <div className="sn-todo-main">
                  <strong>{title}</strong>
                  <span className="sn-todo-badges">
                    {source
                      ? <em className="sn-todo-badge source">来自任务报告</em>
                      : <em className="sn-todo-badge manual">手动</em>}
                    {source?.legacy && <em className="sn-todo-badge legacy">旧格式</em>}
                  </span>
                  {!source && noteText && <span data-todo-note="1">{noteText}</span>}
                  {todo.dueAt && <span>截止 {new Date(todo.dueAt).toLocaleString()}</span>}
                </div>
                {source && onOpenTaskSource && (
                  <button
                    className="mini-btn"
                    type="button"
                    data-open-source="1"
                    data-source-task={source.taskId}
                    onClick={() => onOpenTaskSource(source.taskId)}
                  >
                    查看来源
                  </button>
                )}
                <button
                  className="mini-btn"
                  type="button"
                  data-todo-remove="1"
                  onClick={() => void onAction('remove', { id: todo.id })}
                >
                  删除
                </button>
              </div>
            );
          })}
        </div>
        {reminders.length > 0 && (
          <div className="sn-reminder-list">
            <div className="sn-provider-title">等待提醒</div>
            {reminders.map((item) => (
              <div key={item.id}>· {item.title}（{new Date(item.dueAt).toLocaleString()}）</div>
            ))}
          </div>
        )}
        <div className="sn-dock-register">
          <div className="sn-provider-title">新建待办</div>
          <div className="sn-provider-form">
            <input className="input" id="todoTitleInput" placeholder="标题" value={form.title}
              onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))} />
            <input className="input" type="datetime-local" value={form.due}
              onChange={(event) => setForm((prev) => ({ ...prev, due: event.target.value }))} />
            <input className="input" type="datetime-local" value={form.reminder}
              onChange={(event) => setForm((prev) => ({ ...prev, reminder: event.target.value }))} />
            <input className="input" placeholder="备注（可选）" value={form.notes}
              onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))} />
            <button className="btn-primary sm" id="todoAddBtn" type="button" onClick={() => void create()}>添加</button>
          </div>
        </div>
      </div>
      <div className="sn-dialog-foot">
        <button className="btn-ghost" type="button" onClick={onClose}>关闭</button>
      </div>
    </dialog>
  );
}
