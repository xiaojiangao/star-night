export type TodoSource = {
  taskId: string;
  runId: string;
  entryId: string | null;
  legacy: boolean;
};

const MARKER_RE = /^\[startnight:task=([^|\]\n]+)\|run=([^|\]\n]+)\|entry=([^\]\n]+)\]\s*\n?/;
const LEGACY_RE = /^来自任务\s+([^\s·]+)\s*·\s*报告 Run\s+([^\n]+)\s*\n?/;

export function parseTodoSource(notes?: string | null): TodoSource | null {
  if (!notes) return null;
  const marker = MARKER_RE.exec(notes);
  if (marker) {
    return { taskId: marker[1], runId: marker[2], entryId: marker[3], legacy: false };
  }
  const legacy = LEGACY_RE.exec(notes);
  if (legacy) {
    return { taskId: legacy[1], runId: legacy[2].trim(), entryId: null, legacy: true };
  }
  return null;
}

export function stripTodoSource(notes?: string | null): string {
  if (!notes) return '';
  const marker = MARKER_RE.exec(notes);
  if (marker) return notes.slice(marker[0].length).trim();
  const legacy = LEGACY_RE.exec(notes);
  if (legacy) return notes.slice(legacy[0].length).trim();
  return String(notes).trim();
}

export function formatTodoNotes(
  source: { taskId: string; runId: string; entryId: string },
  text: string,
) {
  return `[startnight:task=${source.taskId}|run=${source.runId}|entry=${source.entryId}]\n${text}`;
}

export function todoSourceKey(source: TodoSource) {
  return `${source.taskId}:${source.runId}:${source.entryId ?? ''}`;
}

export function legacyTodoSourceKey(source: TodoSource, text: string) {
  return `${source.taskId}:${source.runId}:${text.trim()}`;
}

export function cleanTodoTitle(value: string) {
  const original = String(value);
  const cleaned = original
    // Keep fenced code content; only strip the fence markers, so a report
    // entry that is entirely a code block still yields a usable title.
    .replace(/```[A-Za-z0-9_-]*\s*/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) return cleaned;
  const fallback = original.replace(/\s+/g, ' ').trim();
  return fallback || '待办事项';
}
