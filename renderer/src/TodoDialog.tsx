import { useEffect, useRef, useState } from 'react';

import type { ReminderItem, TodoItem } from './api';

export default function TodoDialog({
  open,
  onClose,
  todos,
  reminders,
  due,
  hint,
  onRefresh,
  onAction,
}: {
  open: boolean;
  onClose: () => void;
  todos: TodoItem[];
  reminders: ReminderItem[];
  due: ReminderItem[];
  hint: string;
  onRefresh: () => Promise<void> | void;
  onAction: (action: string, extra?: Record<string, unknown>) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState({ title: '', notes: '', due: '', reminder: '' });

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
        <div className="sn-todo-list">
          {todos.length === 0 && <div className="empty-small">还没有待办。</div>}
          {todos.map((todo) => (
            <div className={`sn-todo-row ${todo.status}`} key={todo.id}>
              <input
                type="checkbox"
                checked={todo.status === 'done'}
                aria-label={todo.title}
                onChange={() => void onAction(todo.status === 'done' ? 'reopen' : 'complete', { id: todo.id })}
              />
              <div className="sn-todo-main">
                <strong>{todo.title}</strong>
                {todo.notes && <span>{todo.notes}</span>}
                {todo.dueAt && <span>截止 {new Date(todo.dueAt).toLocaleString()}</span>}
              </div>
              <button className="mini-btn" type="button" onClick={() => void onAction('remove', { id: todo.id })}>删除</button>
            </div>
          ))}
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
            <input className="input" placeholder="标题" value={form.title}
              onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))} />
            <input className="input" type="datetime-local" value={form.due}
              onChange={(event) => setForm((prev) => ({ ...prev, due: event.target.value }))} />
            <input className="input" type="datetime-local" value={form.reminder}
              onChange={(event) => setForm((prev) => ({ ...prev, reminder: event.target.value }))} />
            <input className="input" placeholder="备注（可选）" value={form.notes}
              onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))} />
            <button className="btn-primary sm" type="button" onClick={() => void create()}>添加</button>
          </div>
        </div>
      </div>
      <div className="sn-dialog-foot">
        <button className="btn-ghost" type="button" onClick={onClose}>关闭</button>
      </div>
    </dialog>
  );
}
