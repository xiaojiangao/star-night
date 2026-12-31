import {
  useEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';

import ChangeProposalDialog from './ChangeProposalDialog';
import TaskPlanDialog from './TaskPlanDialog';
import TaskHistoryDialog from './TaskHistoryDialog';
import WorkbenchHome from './WorkbenchHome';
import DockingDialog from './DockingDialog';
import EditReviewPanel, { type EditProposalView } from './EditReviewPanel';
import AgentEditPanel from './AgentEditPanel';
import AgentTaskPanel from './AgentTaskPanel';
import WorkspaceEditor, { type EditorViewState } from './WorkspaceEditor';
import EvolutionDialog from './EvolutionDialog';
import TodoDialog from './TodoDialog';
import WorldDialog from './WorldDialog';
import EnvironmentDialog from './EnvironmentDialog';
import {
  api,
  requestAskStream,
  requestChatStream,
  type AskResult,
  type ClarificationCard,
  type ClarificationOption,
  type Evidence,
  type FileContent,
  type IndexJob,
  type JobVerification,
  type KnowledgeCollection,
  type DockCapability,
  type DockSession,
  type EvolutionProposal,
  type TodoItem,
  type ReminderItem,
  type ProviderProfile,
  type ProviderProfiles,
  type ProjectFile,
  type ProjectSummary,
  type RunRow,
} from './api';
import {
  FILE_TYPE_LABEL,
  VERIFY_LABELS,
  basename,
  escapeHtml,
  formatBytes,
  formatLocator,
  formatTime,
  highlightCodeLine,
  iconClass,
  iconFor,
  kindOf,
  linkifyCitations,
  parseLocator,
  renderDocx,
  renderLineRows,
  renderXlsx,
  renderPptx,
  pptxSlideIndexForLocator,
  xlsxSheetIndexForLocator,
  renderMarkdown,
  renderPdf,
  renderTable,
} from './pure';
import type { DocxBlock, PptxSlide, XlsxSheet } from './pure';

type Quote = {
  text: string;
  file: string;
  locator?: string;
  hash?: string;
  mtime?: number;
  size?: number;
};
type MessageStatus = 'loading' | 'done' | 'error' | 'stopped' | 'memory';
type Message = {
  id: string;
  role: 'user' | 'assistant';
  text?: string;
  quote?: Quote | null;
  time?: string;
  status?: MessageStatus;
  streamText?: string;
  result?: AskResult;
  error?: string;
  note?: string;
  content?: string;
  durationMs?: number;
};
type Cached = FileContent & { locator?: string };
type Toast = { id: number; title: string; desc?: string; type?: string };
type Recent = { root: string; name: string; lastOpenedAt?: number };
type TreeNode = { folders: Map<string, TreeNode>; files: ProjectFile[] };

const PROVIDER_DEFAULTS: Record<string, string> = {
  mock: 'mock',
  ollama: 'qwen3:30b-a3b',
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-4o-mini',
  deepseek: 'deepseek-chat',
};

const MEMORY_STATUS_LABELS: Record<string, string> = {
  active: '已启用',
  proposed: '待确认',
  rejected: '已忽略',
  archived: '已归档',
  superseded: '已替代',
  needs_review: '待复核',
};

const MEMORY_EVIDENCE_LABELS: Record<string, string> = {
  verified: '已验证',
  inferred: '推断',
  uncertain: '不确定',
};

function Icon({ name, className = '' }: { name: string; className?: string }) {
  return <svg className={className} aria-hidden="true" focusable="false"><use href={`#i-${name}`} /></svg>;
}

function projectInitial(name?: string) {
  return String(name || 'SN').slice(0, 2).toUpperCase();
}

function timeNow() {
  const date = new Date();
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function uid(prefix: string) {
  return `${prefix}${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
}

function loadRecent(): Recent[] {
  try {
    const raw = JSON.parse(localStorage.getItem('startnight.recent') || '[]');
    return Array.isArray(raw) ? raw.filter((item) => item?.root).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function buildTree(files: ProjectFile[]): TreeNode {
  const root: TreeNode = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.rel_path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      if (!node.folders.has(name)) node.folders.set(name, { folders: new Map(), files: [] });
      node = node.folders.get(name)!;
    }
    node.files.push(file);
  }
  return root;
}

function parseRemember(text: string): string | null {
  const patterns = [
    /^(?:请)?记住[:：,，\s]+([\s\S]+)$/,
    /^remember(?: that)?[:,]?\s+([\s\S]+)$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return null;
}

export default function App() {
  const [root, setRoot] = useState(() => localStorage.getItem('startnight.root') || '');
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [indexJob, setIndexJob] = useState<IndexJob | null>(null);
  const [jobs, setJobs] = useState<any[]>([]);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [cache, setCache] = useState<Record<string, Cached>>({});
  const [xlsxSheetByFile, setXlsxSheetByFile] = useState<Record<string, number>>({});
  const [pptxSlideByFile, setPptxSlideByFile] = useState<Record<string, number>>({});
  const [messages, setMessages] = useState<Message[]>([]);
  const [provider, setProvider] = useState(() => localStorage.getItem('startnight.provider') || 'ollama');
  const [model, setModel] = useState(() => localStorage.getItem('startnight.model') || 'qwen3:30b-a3b');
  const [profileId, setProfileId] = useState(() => localStorage.getItem('startnight.profileId') || '');
  const [profiles, setProfiles] = useState<ProviderProfile[]>([]);
  const [defaultProfileId, setDefaultProfileId] = useState('');
  const [providersInitialized, setProvidersInitialized] = useState(true);
  const [models, setModels] = useState<string[]>([]);
  const [mode, setMode] = useState<'chat' | 'auto' | 'file'>('chat');
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [pendingQuote, setPendingQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [composer, setComposer] = useState('');
  const [treeQuery, setTreeQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [assistantExpanded, setAssistantExpanded] = useState(() => localStorage.getItem('startnight.assistantDisplay') === 'expanded');
  useEffect(() => {
    localStorage.setItem('startnight.assistantDisplay', assistantExpanded ? 'expanded' : 'collapsed');
  }, [assistantExpanded]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        setAssistantExpanded((value) => !value);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [paletteContent, setPaletteContent] = useState<Evidence[]>([]);
  const [rootDialogOpen, setRootDialogOpen] = useState(false);
  const rootInputRef = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);
  const [traceRunId, setTraceRunId] = useState<string | null>(null);
  const [trace, setTrace] = useState<any>(null);
  const [theme, setTheme] = useState(() => localStorage.getItem('startnight.theme') || 'light');
  const [sessionId, setSessionId] = useState(() => uid('s'));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [selection, setSelection] = useState<(Quote & { rect: DOMRect }) | null>(null);
  const [modelMenu, setModelMenu] = useState<{ open: boolean; x: number; y: number }>({ open: false, x: 0, y: 0 });
  const [desktop, setDesktop] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memories, setMemories] = useState<any[]>([]);
  const [memoryContent, setMemoryContent] = useState('');
  const [memoryType, setMemoryType] = useState('decision');
  const [memoryEvidenceStatus, setMemoryEvidenceStatus] = useState('uncertain');
  const [memorySource, setMemorySource] = useState<{ runId?: string; chunkId?: string; chunkIds?: string[] } | null>(null);
  const [memoryHint, setMemoryHint] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesContent, setRulesContent] = useState('');
  const [rulesHint, setRulesHint] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsProvider, setSettingsProvider] = useState(provider);
  const [settingsModel, setSettingsModel] = useState(model);
  const [settingsProfileId, setSettingsProfileId] = useState(profileId);
  const [profileForm, setProfileForm] = useState({
    id: '', name: '', provider: 'deepseek', model: 'deepseek-chat',
    baseUrl: '', apiKey: '', authToken: '',
  });
  const [profileHint, setProfileHint] = useState('');
  const [lanInfo, setLanInfo] = useState<any>(null);
  const [ownershipInfo, setOwnershipInfo] = useState<any>(null);
  const [lanVisible, setLanVisible] = useState(false);
  const [settingsTools, setSettingsTools] = useState<any[]>([]);
  const [dockOpen, setDockOpen] = useState(false);
  const [changeProposalOpen, setChangeProposalOpen] = useState(false);
  const [taskPlanOpen, setTaskPlanOpen] = useState(false);
  const [taskPlanSeed, setTaskPlanSeed] = useState<{ question: string; file?: string; nonce: number } | null>(null);
  const [taskHistoryOpen, setTaskHistoryOpen] = useState(false);
  const [taskHistoryTaskId, setTaskHistoryTaskId] = useState('');
  const [workbenchRefresh, setWorkbenchRefresh] = useState(0);
  const [changeProposalSeed, setChangeProposalSeed] = useState({ goal: '', targetFile: '' });
  const [evolutionOpen, setEvolutionOpen] = useState(false);
  const [proposals, setProposals] = useState<EvolutionProposal[]>([]);
  const [evolutionHint, setEvolutionHint] = useState('');
  const [todoOpen, setTodoOpen] = useState(false);
  const [worldOpen, setWorldOpen] = useState(false);
  const [envOpen, setEnvOpen] = useState(false);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [dueReminders, setDueReminders] = useState<ReminderItem[]>([]);
  const [todoHint, setTodoHint] = useState('');
  const [docks, setDocks] = useState<DockSession[]>([]);
  const [selectedDockId, setSelectedDockId] = useState('');
  const [dockHint, setDockHint] = useState('');
  const [dockResult, setDockResult] = useState('');
  const [settingsModelHint, setSettingsModelHint] = useState('未检测');
  const [settingsEnv, setSettingsEnv] = useState('浏览器工作台');
  const [importBusy, setImportBusy] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupOutput, setBackupOutput] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreDir, setRestoreDir] = useState('');
  const [restoreTarget, setRestoreTarget] = useState('');
  const [restoreForce, setRestoreForce] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [backupHint, setBackupHint] = useState('');
  const [editorModes, setEditorModes] = useState<Record<string, boolean>>({});
  const [editorStates, setEditorStates] = useState<Record<string, EditorViewState>>({});
  const [aiView, setAiView] = useState<'chat' | 'edit' | 'agent' | 'agent-task'>('chat');
  const [editInstruction, setEditInstruction] = useState('');
  const [editProposal, setEditProposal] = useState<EditProposalView | null>(null);
  const [editTransaction, setEditTransaction] = useState<any>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const [editCloudConfirm, setEditCloudConfirm] = useState(false);

  const previewRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const rootDialogRef = useRef<HTMLDialogElement>(null);
  const traceDialogRef = useRef<HTMLDialogElement>(null);
  const memoryDialogRef = useRef<HTMLDialogElement>(null);
  const rulesDialogRef = useRef<HTMLDialogElement>(null);
  const backupDialogRef = useRef<HTMLDialogElement>(null);
  const settingsDialogRef = useRef<HTMLDialogElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const openedRef = useRef(false);

  useEffect(() => {
    const input = composerRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
  }, [composer]);

  const files = project?.files || [];
  const personalFiles = project?.personalFiles || [];
  const runs = project?.runs || [];
  const counts = project?.counts || { files: 0, ready: 0, chunks: 0 };

  function pushToast(title: string, desc = '', type = 'info') {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, title, desc, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((item) => item.id !== id)), 4200);
  }

  function rememberRecent(data: ProjectSummary) {
    setRecent((prev) => {
      const next = [
        { root: data.root, name: data.name, lastOpenedAt: Date.now() },
        ...prev.filter((item) => item.root !== data.root),
      ].slice(0, 8);
      localStorage.setItem('startnight.recent', JSON.stringify(next));
      return next;
    });
    void api('/api/projects/recent', {
      method: 'POST',
      body: JSON.stringify({ root: data.root, name: data.name }),
    }).catch(() => {});
  }

  function applySummary(data: ProjectSummary) {
    setProject(data);
    setIndexJob((prev) => data.indexJob || data.latestJob || prev);
  }

  async function refreshStatus(quiet = false) {
    if (!root) return null;
    try {
      const data = await api<ProjectSummary>(`/api/status?root=${encodeURIComponent(root)}`);
      applySummary(data);
      return data;
    } catch (err) {
      if (!quiet) pushToast('读取项目失败', (err as Error).message, 'warn');
      return null;
    }
  }

  async function loadEvolution() {
    if (!root) return;
    try {
      const data = await api<{ proposals: EvolutionProposal[] }>(
        `/api/evolution?root=${encodeURIComponent(root)}`,
      );
      setProposals(data.proposals || []);
    } catch (err) {
      setEvolutionHint((err as Error).message);
    }
  }

  async function evolutionAction(action: string, id: string, extra: Record<string, unknown> = {}) {
    if (!root) return;
    setEvolutionHint('处理中…');
    try {
      await api('/api/evolution', {
        method: 'POST',
        body: JSON.stringify({ root, action, id, ...extra }),
      });
      setEvolutionHint('完成');
      await loadEvolution();
    } catch (err) {
      setEvolutionHint((err as Error).message);
    }
  }

  async function proposeEvolution(payload: Record<string, unknown>) {
    if (!root) return;
    setEvolutionHint('提交中…');
    try {
      await api('/api/evolution', {
        method: 'POST',
        body: JSON.stringify({ root, action: 'propose', proposal: payload }),
      });
      setEvolutionHint('提案已保存；需要评测与审批的不会自动部署。');
      await loadEvolution();
    } catch (err) {
      setEvolutionHint((err as Error).message);
    }
  }

  async function loadJobs() {
    if (!root) return;
    try {
      const data = await api<{ jobs: any[] }>(`/api/jobs?root=${encodeURIComponent(root)}`);
      setJobs(data.jobs || []);
    } catch {
      setJobs([]);
    }
  }

  async function jobAction(action: string, id: string) {
    if (!root) return;
    try {
      await api('/api/jobs', {
        method: 'POST',
        body: JSON.stringify({ root, action, id }),
      });
      await loadJobs();
      await refreshStatus(true);
      pushToast('任务已更新', action, 'success');
    } catch (err) {
      pushToast('任务操作失败', humanizeError((err as Error).message), 'warn');
    }
  }

  async function loadTodos({ notify = true } = {}) {
    if (!root) return;
    try {
      const data = await api<{
        todos: TodoItem[];
        reminders: ReminderItem[];
        due: ReminderItem[];
      }>(`/api/todos?root=${encodeURIComponent(root)}&due=1`);
      setTodos(data.todos || []);
      setReminders(data.reminders || []);
      setDueReminders(data.due || []);
      if (notify && data.due?.length) {
        const titles = data.due.map((item) => item.title).slice(0, 4).join('、');
        pushToast(
          `待办提醒 · ${data.due.length}`,
          data.due.length > 4 ? `${titles}…` : titles,
          'warn',
        );
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            new Notification('StarNight 待办提醒', { body: titles });
          }
        } catch {
          // Browser notifications are optional.
        }
        await api('/api/todos', {
          method: 'POST',
          body: JSON.stringify({
            root,
            action: 'acknowledge',
            ids: data.due.map((item) => item.id),
          }),
        });
      }
    } catch (err) {
      setTodoHint((err as Error).message);
    }
  }

  async function createTaskTodo({ title, notes }: { title: string; notes: string }) {
    if (!root) throw new Error('先打开一个项目。');
    await api('/api/todos', {
      method: 'POST',
      body: JSON.stringify({ root, action: 'create', title, notes }),
    });
    pushToast('已创建待办', title, 'success');
    await loadTodos({ notify: false });
  }

  async function todoAction(action: string, extra: Record<string, unknown> = {}) {
    if (!root) return;
    try {
      await api('/api/todos', {
        method: 'POST',
        body: JSON.stringify({ root, action, ...extra }),
      });
      setTodoHint('已更新');
      await loadTodos({ notify: false });
    } catch (err) {
      setTodoHint((err as Error).message);
    }
  }

  async function loadOwnership() {
    if (!root) {
      setOwnershipInfo(null);
      return;
    }
    try {
      const data = await api<any>(`/api/ownership?root=${encodeURIComponent(root)}`);
      setOwnershipInfo(data);
    } catch {
      setOwnershipInfo(null);
    }
  }

  async function loadLanInfo() {
    try {
      const data = await api<any>('/api/lan');
      setLanInfo(data);
    } catch {
      setLanInfo(null);
    }
  }

  async function refreshProviders() {
    try {
      const data = await api<ProviderProfiles>('/api/providers');
      setProfiles(data.profiles || []);
      setDefaultProfileId(data.defaultProfileId || '');
      setProvidersInitialized(data.initialized !== false);
      const stored = localStorage.getItem('startnight.profileId') || '';
      // v0.1 freeze: never auto-select a cloud provider. A saved profile or an
      // explicit default is the user's choice; otherwise stay local.
      const chosen = data.profiles.find((item) => item.id === stored)
        || data.profiles.find((item) => item.id === data.defaultProfileId)
        || data.profiles.find((item) => item.id === profileId)
        || data.profiles.find((item) => item.provider === 'ollama' && item.configured)
        || data.profiles.find((item) => item.provider === 'mock')
        || data.profiles[0];
      if (chosen) {
        setProfileId(chosen.id);
        setSettingsProfileId(chosen.id);
        setProvider(chosen.provider);
        setSettingsProvider(chosen.provider);
        setModel(chosen.model);
        setSettingsModel(chosen.model);
      }
      if (data.initialized === false && !stored) {
        setProfileHint('首次使用：请先添加或选择一个模型 Provider。');
        setSettingsOpen(true);
      }
      return data;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    const off = (window as any).startnight?.onGlobalSelection?.((payload: { text: string; error?: string }) => {
      if (payload?.error) {
        pushToast('全局划词', payload.error, 'warn');
        return;
      }
      if (!payload?.text) return;
      setComposer(payload.text);
      pushToast('已读取全局选择', '内容已填入输入框，补充问题后发送。', 'success');
      setTimeout(() => composerRef.current?.focus(), 50);
    });
    return () => off?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setEditProposal(null);
    setEditTransaction(null);
    setEditError('');
    setAiView('chat');
    // A proposal is bound to one document session; never show it beside another tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  useEffect(() => {
    void refreshProviders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    api<{ collections: KnowledgeCollection[] }>(
      `/api/collections?root=${encodeURIComponent(root)}`,
    ).then((data) => {
      if (cancelled) return;
      setCollections(data.collections || []);
      setSelectedCollections((prev) => {
        if (prev.length) return prev.filter((id) => (data.collections || []).some((item) => item.id === id));
        const project = (data.collections || []).find((item) => item.kind === 'project');
        return project ? [project.id] : [];
      });
    }).catch(() => {
      if (!cancelled) setCollections([]);
    });
    return () => { cancelled = true; };
  }, [root]);

  async function loadSession(path: string, same: boolean) {
    if (same && messages.length) return;
    const since = Number(localStorage.getItem(`startnight.since:${path}`) || 0);
    try {
      const data = await api<{
        runs: any[];
        clarifications?: { id: string; question: string; card: ClarificationCard; createdAt?: number }[];
      }>(
        `/api/session?root=${encodeURIComponent(path)}&since=${since}&limit=10`,
      );
      if (!data.runs?.length && !data.clarifications?.length) return;
      const restored: Message[] = [];
      for (const run of data.runs) {
        restored.push({
          id: `u-${run.id}`, role: 'user', text: run.question, time: formatTime(run.startedAt),
        });
        if (run.answer) {
          restored.push({
            id: `a-${run.id}`,
            role: 'assistant',
            status: 'done',
            time: formatTime(run.finishedAt || run.startedAt),
            result: {
              runId: run.id,
              answer: run.answer,
              claims: run.claims || [],
              assumption: run.assumption || null,
              verification: run.verification || { status: 'failed', reasons: [] },
              citations: [],
              evidence: [],
              model: run.model,
            },
          });
        } else if (['running', 'interrupted', 'error', 'cancelled'].includes(run.status)) {
          restored.push({
            id: `a-${run.id}`,
            role: 'assistant',
            status: 'error',
            time: formatTime(run.finishedAt || run.startedAt),
            error: `上次运行未完成（${run.status}）。可在 Trace 中查看或从检查点恢复。`,
          });
        }
      }
      for (const item of data.clarifications || []) {
        restored.push({
          id: `u-${item.id}`,
          role: 'user',
          text: item.question,
          time: formatTime(item.createdAt),
        });
        restored.push({
          id: `a-${item.id}`,
          role: 'assistant',
          status: 'done',
          time: formatTime(item.createdAt),
          result: {
            runId: '',
            answer: '',
            citations: [],
            evidence: [],
            verification: { status: 'pending', reasons: [] },
            clarify: item.card,
          },
        });
      }
      setMessages(restored);
    } catch {
      // best effort
    }
  }

  async function startIndex(path = root) {
    if (!path) {
      openRootDialog();
      return;
    }
    try {
      const data = await api<{ job: IndexJob }>('/api/index', {
        method: 'POST',
        body: JSON.stringify({ root: path }),
      });
      setIndexJob(data.job);
      pushToast('索引已开始', '解析与写入在后台进行，对话不受影响。');
    } catch (err) {
      pushToast('索引启动失败', (err as Error).message, 'warn');
    }
  }

  async function cancelIndex() {
    if (!root) return;
    try {
      const data = await api<{ job: IndexJob }>('/api/index/cancel', {
        method: 'POST',
        body: JSON.stringify({ root }),
      });
      setIndexJob(data.job);
      pushToast('索引已取消', '已提交的文件会保留。', 'warn');
      await refreshStatus(true);
    } catch (err) {
      pushToast('取消失败', (err as Error).message, 'warn');
    }
  }

  function openRootDialog() {
    if (rootInputRef.current) rootInputRef.current.value = root;
    setRootDialogOpen(true);
  }

  async function openRoot(path: string, quiet = false) {
    try {
      const data = await api<ProjectSummary>(`/api/status?root=${encodeURIComponent(path)}`);
      const same = data.root === root;
      setRoot(data.root);
      localStorage.setItem('startnight.root', data.root);
      setProject(data);
      setIndexJob(data.indexJob || data.latestJob || null);
      if (!same) {
        let layout = null;
        try {
          layout = JSON.parse(localStorage.getItem(`startnight.tabs:${data.root}`) || 'null');
        } catch {
          layout = null;
        }
        setMessages([]);
        setOpenTabs(Array.isArray(layout?.openTabs) ? layout.openTabs.filter((item: unknown) => typeof item === 'string') : []);
        setActiveTab(typeof layout?.activeTab === 'string' ? layout.activeTab : null);
        setCache({});
        setXlsxSheetByFile({});
        setPptxSlideByFile({});
        setSessionId(uid('s'));
      }
      rememberRecent(data);
      setRootDialogOpen(false);
      if (!quiet) pushToast('已打开项目', data.name, 'success');
      if (data.counts.files === 0 && data.indexJob?.state !== 'running') {
        await startIndex(data.root);
      } else if (data.indexJob?.state === 'running') {
        setIndexJob(data.indexJob);
      }
      await loadSession(data.root, same);
    } catch (err) {
      pushToast('打开失败', (err as Error).message, 'warn');
    }
  }

  async function openFile(
    rel: string,
    locator = '',
    collectionId = '',
    displayPath = '',
    forceRefresh = false,
  ) {
    if (!rel) return;
    setOpenTabs((prev) => (prev.includes(rel) ? prev : [...prev, rel]));
    setActiveTab(rel);
    if (root) {
      void api('/api/session/open', {
        method: 'POST',
        body: JSON.stringify({ root, path: rel, sessionId }),
      }).catch(() => {});
    }
    if (!forceRefresh && cache[rel]) {
      const cached = cache[rel];
      setCache((prev) => ({ ...prev, [rel]: { ...prev[rel], locator } }));
      const sheetIndex = xlsxSheetIndexForLocator(locator, cached.worksheets || []);
      if (sheetIndex != null) setXlsxSheetByFile((prev) => ({ ...prev, [rel]: sheetIndex }));
      const slideIndex = pptxSlideIndexForLocator(locator, cached.slides || []);
      if (slideIndex != null) setPptxSlideByFile((prev) => ({ ...prev, [rel]: slideIndex }));
      return;
    }
    try {
      const fileParam = displayPath || rel;
      const data = await api<FileContent>(
        `/api/file?root=${encodeURIComponent(root)}&file=${encodeURIComponent(fileParam)}`
        + (collectionId ? `&collectionId=${encodeURIComponent(collectionId)}` : ''),
      );
      setCache((prev) => ({ ...prev, [rel]: { ...data, locator } }));
      const sheetIndex = xlsxSheetIndexForLocator(locator, data.worksheets || []);
      if (sheetIndex != null) setXlsxSheetByFile((prev) => ({ ...prev, [rel]: sheetIndex }));
      const slideIndex = pptxSlideIndexForLocator(locator, data.slides || []);
      if (slideIndex != null) setPptxSlideByFile((prev) => ({ ...prev, [rel]: slideIndex }));
    } catch (err) {
      // A failed manual refresh must not replace a valid preview with a
      // half-built cache entry.
      if (forceRefresh && cache[rel]) {
        pushToast('重新读取失败', (err as Error).message, 'warn');
        return;
      }
      setCache((prev) => ({
        ...prev,
        [rel]: { type: 'text', error: (err as Error).message, locator },
      }));
    }
  }

  function selectXlsxSheet(rel: string, index: number) {
    setXlsxSheetByFile((prev) => ({ ...prev, [rel]: index }));
    setCache((prev) => (prev[rel] ? {
      ...prev,
      [rel]: { ...prev[rel], locator: '' },
    } : prev));
  }

  function selectPptxSlide(rel: string, index: number) {
    setPptxSlideByFile((prev) => ({ ...prev, [rel]: index }));
    setCache((prev) => (prev[rel] ? {
      ...prev,
      [rel]: { ...prev[rel], locator: '' },
    } : prev));
  }

  function closeTab(rel: string) {
    const editor = editorStates[rel];
    if (editor?.dirty && !window.confirm('该文件有未保存修改，仍要关闭吗？')) return;
    if (editor?.session?.sessionId && root) {
      void api('/api/documents/close', {
        method: 'POST',
        body: JSON.stringify({ root, sessionId: editor.session.sessionId }),
      }).catch(() => {});
    }
    setEditorModes((prev) => {
      const next = { ...prev };
      delete next[rel];
      return next;
    });
    setEditorStates((prev) => {
      const next = { ...prev };
      delete next[rel];
      return next;
    });
    setOpenTabs((prev) => {
      const next = prev.filter((item) => item !== rel);
      if (activeTab === rel) setActiveTab(next[next.length - 1] || null);
      return next;
    });
  }

  function patchEditor(rel: string, patch: Partial<EditorViewState>) {
    setEditorStates((prev) => {
      const current = prev[rel] || { content: '', savedContent: '', dirty: false };
      return { ...prev, [rel]: { ...current, ...patch } };
    });
  }

  async function loadEditor(rel: string, force = false) {
    if (!root || !rel) return;
    const existing = editorStates[rel];
    if (!force && existing?.session?.sessionId) {
      setEditorModes((prev) => ({ ...prev, [rel]: true }));
      return;
    }
    setEditorModes((prev) => ({ ...prev, [rel]: true }));
    patchEditor(rel, { loading: true, error: null });
    try {
      const opened = await api<any>('/api/documents/open', {
        method: 'POST',
        body: JSON.stringify({ root, file: rel, mode: 'edit' }),
      });
      const read = await api<any>(
        `/api/documents/read?root=${encodeURIComponent(root)}&sessionId=${encodeURIComponent(opened.session.sessionId)}`,
      );
      const content = read.content ?? '';
      setEditorStates((prev) => ({
        ...prev,
        [rel]: {
          loading: false,
          error: null,
          content,
          savedContent: content,
          dirty: false,
          document: opened.document,
          session: opened.session,
          version: read.baseVersion || opened.version,
          format: read.format,
          selection: null,
        },
      }));
      setCache((prev) => ({
        ...prev,
        [rel]: {
          ...(prev[rel] || {}),
          type: 'text',
          content,
          hash: opened.document?.currentHash,
          size: opened.document?.size,
          mtime: opened.document?.mtime,
        } as FileContent,
      }));
    } catch (err) {
      patchEditor(rel, { loading: false, error: (err as Error).message });
    }
  }

  function setEditorModeFor(rel: string, value: boolean) {
    if (!value) {
      setEditorModes((prev) => ({ ...prev, [rel]: false }));
      return;
    }
    void loadEditor(rel);
  }

  function updateEditorContent(rel: string, content: string) {
    setEditorStates((prev) => {
      const current = prev[rel];
      if (!current) return prev;
      return {
        ...prev,
        [rel]: { ...current, content, dirty: content !== current.savedContent },
      };
    });
  }

  function updateEditorSelection(rel: string, selection: EditorViewState['selection']) {
    setEditorStates((prev) => {
      const current = prev[rel];
      if (!current) return prev;
      return { ...prev, [rel]: { ...current, selection } };
    });
  }

  async function saveEditor(rel: string) {
    const state = editorStates[rel];
    if (!root || !state?.session?.sessionId || state.saving) return;
    patchEditor(rel, { saving: true, error: null });
    try {
      const saved = await api<any>('/api/documents/save', {
        method: 'POST',
        body: JSON.stringify({
          root,
          sessionId: state.session.sessionId,
          content: state.content,
          expectedVersionId: state.session.baseVersionId || state.version?.id,
          expectedHash: state.version?.contentHash,
        }),
      });
      const read = await api<any>(
        `/api/documents/read?root=${encodeURIComponent(root)}&sessionId=${encodeURIComponent(state.session.sessionId)}`,
      );
      const content = read.content ?? state.content;
      setEditorStates((prev) => ({
        ...prev,
        [rel]: {
          ...prev[rel],
          content,
          savedContent: content,
          dirty: false,
          saving: false,
          version: read.baseVersion || saved.version,
          session: saved.session || state.session,
          error: null,
        },
      }));
      setCache((prev) => ({
        ...prev,
        [rel]: { ...(prev[rel] || {}), type: 'text', content, hash: read.observedHash } as FileContent,
      }));
      pushToast('文件已保存', `${basename(rel)} · v${(read.baseVersion || saved.version)?.versionNumber ?? ''}`, 'success');
    } catch (err) {
      patchEditor(rel, { saving: false, error: (err as Error).message });
      pushToast('保存失败', (err as Error).message, 'warn');
    }
  }

  async function undoEditor(rel: string) {
    const state = editorStates[rel];
    if (!state?.session?.sessionId) return;
    try {
      const result = await api<any>('/api/documents/undo', {
        method: 'POST',
        body: JSON.stringify({ root, sessionId: state.session.sessionId }),
      });
      setEditorStates((prev) => ({
        ...prev,
        [rel]: {
          ...prev[rel],
          content: result.content ?? prev[rel].content,
          dirty: (result.content ?? prev[rel].content) !== prev[rel].savedContent,
          selection: null,
        },
      }));
    } catch (err) {
      pushToast('撤销失败', (err as Error).message, 'warn');
    }
  }

  async function redoEditor(rel: string) {
    const state = editorStates[rel];
    if (!state?.session?.sessionId) return;
    try {
      const result = await api<any>('/api/documents/redo', {
        method: 'POST',
        body: JSON.stringify({ root, sessionId: state.session.sessionId }),
      });
      setEditorStates((prev) => ({
        ...prev,
        [rel]: {
          ...prev[rel],
          content: result.content ?? prev[rel].content,
          dirty: (result.content ?? prev[rel].content) !== prev[rel].savedContent,
          selection: null,
        },
      }));
    } catch (err) {
      pushToast('重做失败', (err as Error).message, 'warn');
    }
  }

  async function generateEditProposal(confirmed = false) {
    const state = activeTab ? editorStates[activeTab] : null;
    if (!root || !activeTab || !state?.session?.sessionId) return;
    if (state.dirty) {
      setEditError('请先保存手动修改，再生成 AI 提案。');
      return;
    }
    if (!editInstruction.trim()) {
      setEditError('请说明要如何修改。');
      return;
    }
    setEditBusy(true);
    setEditError('');
    try {
      const data = await api<any>('/api/documents/proposals/generate', {
        method: 'POST',
        body: JSON.stringify({
          root,
          sessionId: state.session.sessionId,
          instruction: editInstruction,
          selection: state.selection
            ? { start: state.selection.start, end: state.selection.end, text: state.selection.text }
            : null,
          provider,
          profileId: profileId || undefined,
          model: provider === 'mock' ? 'mock' : model,
          sensitivity: 'L2',
          confirmed: confirmed === true,
        }),
      });
      setEditProposal(data.proposal);
      setEditTransaction(null);
      setEditCloudConfirm(false);
      setAiView('edit');
    } catch (err) {
      const message = (err as Error).message;
      // L2 内容走云端需要逐次确认；确认后重试同一次请求。
      if (!confirmed && /需要确认/.test(message)) {
        setEditCloudConfirm(true);
      } else {
        setEditError(message);
      }
    } finally {
      setEditBusy(false);
    }
  }

  async function reviewEditProposal(decisions: Array<{ operationId: string; decision: 'accept' | 'reject' }>) {
    if (!editProposal) return;
    setEditBusy(true);
    setEditError('');
    try {
      const data = await api<any>('/api/documents/proposals/review', {
        method: 'POST',
        body: JSON.stringify({ root, proposalId: editProposal.proposalId, decisions, reviewer: 'user' }),
      });
      setEditProposal(data.proposal);
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  async function applyEditProposal() {
    if (!editProposal) return;
    setEditBusy(true);
    setEditError('');
    try {
      const approval = await api<any>('/api/documents/proposals/apply-approval', {
        method: 'POST',
        body: JSON.stringify({ root, proposalId: editProposal.proposalId }),
      });
      const data = await api<any>('/api/documents/proposals/apply', {
        method: 'POST',
        body: JSON.stringify({
          root,
          proposalId: editProposal.proposalId,
          approvalId: approval.approvalId,
          approvalToken: approval.approvalToken,
        }),
      });
      setEditTransaction(data.transaction);
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  async function verifyEditTransaction() {
    if (!editTransaction) return;
    setEditBusy(true);
    setEditError('');
    try {
      const data = await api<any>('/api/documents/edit-transactions/verify', {
        method: 'POST',
        body: JSON.stringify({ root, transactionId: editTransaction.transactionId }),
      });
      setEditTransaction(data);
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  async function saveEditTransaction() {
    if (!editTransaction || !activeTab) return;
    setEditBusy(true);
    setEditError('');
    try {
      const approval = await api<any>('/api/documents/edit-transactions/save-approval', {
        method: 'POST',
        body: JSON.stringify({ root, transactionId: editTransaction.transactionId }),
      });
      const data = await api<any>('/api/documents/edit-transactions/save', {
        method: 'POST',
        body: JSON.stringify({
          root,
          transactionId: editTransaction.transactionId,
          approvalId: approval.approvalId,
          approvalToken: approval.approvalToken,
        }),
      });
      setEditTransaction(data.transaction);
      const state = editorStates[activeTab];
      if (state?.session?.sessionId) {
        const read = await api<any>(
          `/api/documents/read?root=${encodeURIComponent(root)}&sessionId=${encodeURIComponent(state.session.sessionId)}`,
        );
        setEditorStates((prev) => ({
          ...prev,
          [activeTab]: {
            ...prev[activeTab],
            content: read.content ?? prev[activeTab].content,
            savedContent: read.content ?? prev[activeTab].content,
            dirty: false,
            version: read.baseVersion || data.save?.version,
            session: data.save?.session || prev[activeTab].session,
          },
        }));
      }
      pushToast('AI 修改已保存', '已生成新版本；旧版本保留', 'success');
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  async function waitForIndex() {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const data = await api<{ job: IndexJob }>(
        `/api/index/status?root=${encodeURIComponent(root)}`,
      );
      setIndexJob(data.job);
      if (!data.job || data.job.state === 'idle' || data.job.state === 'done') {
        await refreshStatus(true);
        return;
      }
      if (data.job.state === 'error') throw new Error(data.job.error || '索引失败');
      await new Promise((resolve) => setTimeout(resolve, 450));
    }
    throw new Error('索引耗时过长，请稍后在任务队列查看。');
  }

  async function send(
    rawText: string,
    quoteArg: Quote | null = null,
    clarifyArg: {
      clarifyAnswer?: string;
      confirmedHighRisk?: boolean;
      clarifyCount?: number;
      clarifyDefault?: boolean;
      assumption?: string;
    } | null = null,
  ) {
    const text = rawText.trim();
    if ((!text && !quoteArg) || busyRef.current) return;
    if (!root && mode !== 'chat') {
      openRootDialog();
      return;
    }

    // Ordinary chat is isolated from project memory; only project/file workflows may write it.
    const remembered = mode === 'chat' || !root || quoteArg ? null : parseRemember(text);
    if (remembered) {
      try {
        const data = await api<{ memory: { content: string }; conflict: boolean }>('/api/memory', {
          method: 'POST',
          body: JSON.stringify({
            root, action: 'remember', content: remembered, type: 'fact', supersedeExisting: true,
          }),
        });
        setMessages((prev) => [
          ...prev,
          { id: uid('u'), role: 'user', text, time: timeNow() },
          {
            id: uid('m'),
            role: 'assistant',
            status: 'memory',
            content: data.memory.content,
            time: timeNow(),
          },
        ]);
        setComposer('');
        pushToast(data.conflict ? '已记住并替换同主题旧结论' : '已写入项目记忆', '', 'success');
      } catch (err) {
        pushToast('记忆写入失败', (err as Error).message, 'warn');
      }
      return;
    }

    const history = messages
      .filter((message) => message.role === 'user' || message.result?.answer)
      .slice(-6)
      .map((message) => ({
        role: message.role,
        content: message.role === 'user' ? message.text : message.result?.answer,
      }));

    const assistantId = uid('a');
    setMessages((prev) => [
      ...prev,
      { id: uid('u'), role: 'user', text, quote: quoteArg, time: timeNow() },
      { id: assistantId, role: 'assistant', status: 'loading', streamText: '', time: timeNow() },
    ]);
    setPendingQuote(null);
    setComposer('');
    setBusy(true);
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;

    const payload: Record<string, unknown> = {
      ...(root ? { root } : {}),
      question: quoteArg ? `我选中了这段内容：\n“${quoteArg.text}”\n\n${text}` : text,
      provider,
      profileId: profileId || undefined,
      model: provider === 'mock' ? 'mock' : model,
      sessionId,
      history,
    };
    if (mode === 'file' && activeTab) payload.file = activeTab;
    if (quoteArg) payload.quote = quoteArg;
    if (selectedCollections.length) payload.collections = selectedCollections;
    if (clarifyArg?.clarifyAnswer) payload.clarifyAnswer = clarifyArg.clarifyAnswer;
    if (clarifyArg?.confirmedHighRisk) payload.confirmedHighRisk = true;
    if (clarifyArg?.clarifyCount) payload.clarifyCount = clarifyArg.clarifyCount;
    if (clarifyArg?.clarifyDefault) payload.clarifyDefault = true;
    if (clarifyArg?.assumption) payload.assumption = clarifyArg.assumption;

    const updateAssistant = (patch: Partial<Message>) => {
      setMessages((prev) => prev.map((message) => (
        message.id === assistantId ? { ...message, ...patch } : message
      )));
    };

    const askStartedAt = Date.now();
    try {
      const onToken = (delta: string) => {
        setMessages((prev) => prev.map((message) => (
          message.id === assistantId
            ? { ...message, streamText: `${message.streamText || ''}${delta}` }
            : message
        )));
      };
      const result = mode === 'chat'
        ? await requestChatStream(payload, onToken, controller.signal)
        : await requestAskStream(payload, onToken, async (message) => {
          updateAssistant({ note: message });
          await waitForIndex();
        }, controller.signal);
      updateAssistant({
        status: 'done',
        result,
        time: timeNow(),
        durationMs: Date.now() - askStartedAt,
      });
      if (result.action?.type === 'open-file' && result.action.path) {
        void openFile(result.action.path);
      }
      if (mode !== 'chat') await refreshStatus(true);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        updateAssistant({ status: 'stopped', error: '已停止生成' });
      } else {
        updateAssistant({ status: 'error', error: (err as Error).message });
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
      abortRef.current = null;
    }
  }

  function answerClarification(card: ClarificationCard, choice: ClarificationOption) {
    if (card.kind === 'high-risk' && choice.id === 'cancel') {
      pushToast('已取消', '高风险操作没有执行', 'warn');
      return;
    }
    const nextQuestion = card.kind === 'high-risk' || card.kind === 'limit'
      ? (card.originalQuestion || choice.value)
      : choice.value;
    const asked = messages.filter((message) => message.result?.clarify).length + 1;
    void send(nextQuestion, null, {
      clarifyAnswer: choice.id,
      confirmedHighRisk: choice.confirmHighRisk === true,
      clarifyCount: asked,
      clarifyDefault: choice.default === true,
      assumption: choice.default && card.kind === 'ambiguous'
        ? `按默认：${choice.label}`
        : undefined,
    });
  }

  function newChat() {
    setMessages([]);
    setPendingQuote(null);
    setSessionId(uid('s'));
    const since = Date.now();
    if (root) localStorage.setItem(`startnight.since:${root}`, String(since));
  }

  async function resumeTrace(runId: string) {
    try {
      const data = await api<AskResult>('/api/resume', {
        method: 'POST',
        body: JSON.stringify({
          root,
          runId,
          provider,
          model: provider === 'mock' ? 'mock' : model,
        }),
      });
      pushToast('已从检查点恢复运行', `验证：${data.verification.status}`, 'success');
      await openTrace(runId);
      await refreshStatus(true);
    } catch (err) {
      pushToast('恢复失败', (err as Error).message, 'warn');
    }
  }

  async function openTrace(runId: string) {
    setTraceRunId(runId);
    setTrace(null);
    try {
      const data = await api(`/api/observability?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(runId)}`);
      setTrace(data);
    } catch (err) {
      setTrace({ error: (err as Error).message });
    }
  }

  async function loadMemories() {
    if (!root) return;
    try {
      const data = await api<{ memories: any[] }>(`/api/memory?root=${encodeURIComponent(root)}&status=all`);
      setMemories(data.memories || []);
    } catch (err) {
      setMemoryHint((err as Error).message);
    }
  }

  function openMemoryDialog(
    prefill = '',
    type = 'decision',
    source: { runId?: string; chunkId?: string; chunkIds?: string[] } | null = null,
  ) {
    if (!root) {
      pushToast('先打开一个项目', '', 'warn');
      return;
    }
    setMemoryContent(prefill);
    setMemoryType(['decision', 'fact', 'preference', 'glossary', 'outcome'].includes(type) ? type : 'decision');
    setMemoryEvidenceStatus('uncertain');
    setMemorySource(source);
    setMemoryHint(prefill ? '请核对候选结论、证据状态与来源，确认后保存。' : '');
    setMemoryOpen(true);
    void loadMemories();
  }

  async function saveMemory() {
    if (!root || !memoryContent.trim()) {
      setMemoryHint('内容不能为空。');
      return;
    }
    try {
      const data = await api<{ memory: any; conflict: boolean }>('/api/memory', {
        method: 'POST',
        body: JSON.stringify({
          root,
          action: 'remember',
          content: memoryContent.trim(),
          type: memoryType,
          evidenceStatus: memoryEvidenceStatus,
          sourceType: memorySource ? 'answer' : 'user_explicit',
          sourceRunId: memorySource?.runId,
          sourceChunkId: memorySource?.chunkId,
          sourceChunkIds: memorySource?.chunkIds,
          supersedeExisting: true,
        }),
      });
      setMemoryContent('');
      setMemorySource(null);
      setMemoryHint(data.conflict ? '已保存并替换同主题旧记忆。' : '已保存并启用。');
      await loadMemories();
      pushToast('记忆已保存', '下一次提问会作为记忆注入。', 'success');
    } catch (err) {
      setMemoryHint((err as Error).message);
    }
  }

  async function memoryAction(action: string, id: string) {
    try {
      await api('/api/memory', {
        method: 'POST',
        body: JSON.stringify({ root, action, id }),
      });
      await loadMemories();
      pushToast(action === 'forget' ? '记忆已归档' : '记忆已更新');
    } catch (err) {
      pushToast('操作失败', (err as Error).message, 'warn');
    }
  }

  async function openRulesDialog() {
    if (!root) {
      pushToast('先打开一个项目', '', 'warn');
      return;
    }
    setRulesHint('加载中…');
    setRulesOpen(true);
    try {
      const data = await api<{ content: string; exists: boolean }>(`/api/rules?root=${encodeURIComponent(root)}`);
      setRulesContent(data.content || '');
      setRulesHint(data.exists ? '规则会注入每次问答的 System Prompt。' : '还没有规则，保存后会创建 .startnight/rules.md。');
    } catch (err) {
      setRulesHint((err as Error).message);
    }
  }

  async function saveRules() {
    try {
      const data = await api<{ bytes: number }>('/api/rules', {
        method: 'POST',
        body: JSON.stringify({ root, content: rulesContent }),
      });
      setRulesHint(`已保存 ${data.bytes} 字节，下一次提问生效。`);
      pushToast('项目规则已保存', '.startnight/rules.md', 'success');
    } catch (err) {
      setRulesHint((err as Error).message);
    }
  }

  async function openSettings() {
    setSettingsProvider(provider);
    setSettingsModel(model);
    setSettingsModelHint('未检测');
    setSettingsOpen(true);
    if (window.startnight?.isDesktop) {
      try {
        const info = await window.startnight.getInfo();
        setSettingsEnv(`Electron ${info.electronVersion} · Chrome ${info.chromeVersion}`);
      } catch {
        setSettingsEnv('Electron（信息不可用）');
      }
    } else {
      setSettingsEnv('浏览器工作台');
    }
    if (root) {
      try {
        const data = await api<{ tools: any[] }>(`/api/tools?root=${encodeURIComponent(root)}`);
        setSettingsTools(data.tools || []);
      } catch {
        setSettingsTools([]);
      }
    }
  }

  function humanizeError(message: string) {
    if (/429|rate limit|限流/i.test(message)) return `${message}
建议：稍后重试，或切换到其他 Provider。`;
    if (/APPROVAL|审批/i.test(message)) return `${message}
建议：在审批界面确认后重试。`;
    if (/L3|零出站|egress|出站/i.test(message)) return `${message}
建议：改用本地 Provider，或降低数据分级。`;
    if (/队列已满|queue/i.test(message)) return `${message}
建议：等待后台任务完成，或降低并发。`;
    if (/CLOUD_NOT_CONFIGURED|未配置|API Key|Key/i.test(message)) return `${message}
建议：到设置 → Provider 配置中检查模型与密钥。`;
    if (/timeout|超时/i.test(message)) return `${message}
建议：检查网络/本地模型状态，或重试。`;
    return message;
  }

  async function loadDocks() {
    if (!root) return;
    try {
      const data = await api<{ docks: DockSession[] }>(`/api/docks?root=${encodeURIComponent(root)}`);
      setDocks(data.docks || []);
      const current = data.docks?.find((item) => item.id === selectedDockId) || data.docks?.[0];
      if (current) setSelectedDockId(current.id);
    } catch (err) {
      setDockHint((err as Error).message);
    }
  }

  async function dockAction(action: string, dockId: string, extra: Record<string, unknown> = {}) {
    if (!root) return;
    setDockHint('处理中…');
    try {
      const data = await api<any>('/api/docks', {
        method: 'POST',
        body: JSON.stringify({ root, action, dockId, ...extra }),
      });
      setDockHint(action === 'authorize' && data.token ? '已授权；令牌只在本机使用。' : '完成');
      await loadDocks();
    } catch (err) {
      setDockHint((err as Error).message);
    }
  }

  async function registerDock(form: {
    kind: string; name: string; endpoint: string; identity: string; trust: string;
    capability: string; risk: string; dataClassification: string; approval: string;
  }) {
    if (!root) return;
    setDockHint('注册中…');
    try {
      await api('/api/docks', {
        method: 'POST',
        body: JSON.stringify({
          root,
          action: 'register',
          kind: form.kind,
          name: form.name,
          endpoint: form.endpoint,
          identity: form.identity,
          trust: form.trust,
          capabilities: [{
            name: form.capability,
            version: '1.0.0',
            description: `${form.name} 的 ${form.capability}`,
            inputSchema: { type: 'object' },
            outputSchema: { type: 'object' },
            risk: form.risk,
            dataClassification: form.dataClassification,
            approval: form.approval,
          }],
        }),
      });
      setDockHint('已注册；请按顺序验证 → 协商 → 授权。');
      await loadDocks();
    } catch (err) {
      setDockHint((err as Error).message);
    }
  }

  async function invokeDock(input: {
    dockId: string; capability: string; args: string; approvalId: string; approvedEgress: boolean;
  }) {
    const dock = docks.find((item) => item.id === input.dockId);
    if (!dock) return;
    setDockHint('调用中…');
    setDockResult('');
    try {
      let args = {};
      try {
        args = JSON.parse(input.args || '{}');
      } catch {
        throw new Error('参数不是合法 JSON。');
      }
      const result = await api<any>('/api/docks', {
        method: 'POST',
        body: JSON.stringify({
          root,
          action: 'invoke',
          dockId: dock.id,
          capability: input.capability,
          args,
          approvalId: input.approvalId || null,
          approvedEgress: input.approvedEgress,
        }),
      });
      setDockResult(JSON.stringify(result, null, 2));
      setDockHint('调用完成；外部结果标记为 data / untrusted。');
      await loadDocks();
    } catch (err) {
      setDockHint(humanizeError((err as Error).message));
    }
  }

  async function saveSettings() {
    const chosen = profiles.find((item) => item.id === settingsProfileId);
    if (chosen && chosen.configured === false) {
      pushToast('模型来源未配置', '先在下方 Provider 配置中填入 API Key 并保存。', 'warn');
      return;
    }
    const nextProvider = chosen?.provider || settingsProvider;
    setProvider(nextProvider);
    setModel(settingsModel);
    setProfileId(settingsProfileId);
    localStorage.setItem('startnight.provider', nextProvider);
    localStorage.setItem('startnight.model', settingsModel);
    if (settingsProfileId) localStorage.setItem('startnight.profileId', settingsProfileId);
    else localStorage.removeItem('startnight.profileId');
    setSettingsOpen(false);
    pushToast('设置已保存', `${chosen?.name || nextProvider} · ${settingsModel}`, 'success');
  }

  async function saveProviderProfile() {
    setProfileHint('保存中…');
    try {
      const data = await api<ProviderProfiles & { ok: boolean }>('/api/providers/config', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save',
          profile: {
            id: profileForm.id || undefined,
            name: profileForm.name,
            provider: profileForm.provider,
            model: profileForm.model,
            baseUrl: profileForm.baseUrl,
            apiKey: profileForm.apiKey || undefined,
            authToken: profileForm.authToken || undefined,
          },
        }),
      });
      setProfiles(data.profiles || []);
      setDefaultProfileId(data.defaultProfileId || '');
      setProvidersInitialized(data.initialized !== false);
      const saved = data.profiles?.find((item) => (
        item.name === profileForm.name && item.provider === profileForm.provider
      ));
      if (saved) {
        setSettingsProfileId(saved.id);
        setProfileId(saved.id);
        setSettingsProvider(saved.provider);
        setProvider(saved.provider);
        setSettingsModel(saved.model);
        setModel(saved.model);
      }
      setProfileForm({ id: '', name: '', provider: 'deepseek', model: 'deepseek-chat', baseUrl: '', apiKey: '', authToken: '' });
      setProfileHint('已保存；API Key 只保存在本机配置，不会进入项目或同步包。');
    } catch (err) {
      setProfileHint((err as Error).message);
    }
  }

  async function removeProviderProfile(id: string) {
    try {
      const data = await api<ProviderProfiles>('/api/providers/config', {
        method: 'POST',
        body: JSON.stringify({ action: 'remove', id }),
      });
      setProfiles(data.profiles || []);
      setDefaultProfileId(data.defaultProfileId || '');
      await refreshProviders();
    } catch (err) {
      setProfileHint((err as Error).message);
    }
  }

  async function makeDefaultProfile(id: string) {
    try {
      const data = await api<ProviderProfiles>('/api/providers/config', {
        method: 'POST',
        body: JSON.stringify({ action: 'default', id }),
      });
      setDefaultProfileId(data.defaultProfileId || '');
      await refreshProviders();
    } catch (err) {
      setProfileHint((err as Error).message);
    }
  }

  async function exportData() {
    if (!root) {
      pushToast('先打开一个项目', '', 'warn');
      return;
    }
    try {
      const data = await api<any>(`/api/export?root=${encodeURIComponent(root)}`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `startnight-${project?.name || 'project'}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      pushToast('导出完成', `${data.memories.length} 条记忆 · ${data.runs.length} 条 Run`, 'success');
    } catch (err) {
      pushToast('导出失败', (err as Error).message, 'warn');
    }
  }

  async function exportMarkdown() {
    if (!root) {
      pushToast('先打开一个项目', '', 'warn');
      return;
    }
    try {
      const response = await fetch(`/api/export/markdown?root=${encodeURIComponent(root)}`);
      if (!response.ok) throw new Error(`导出失败（HTTP ${response.status}）`);
      const text = await response.text();
      if (!text.trim().startsWith('# StartNight')) throw new Error('导出内容不是可读的 Markdown。');
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `startnight-${project?.name || 'project'}.md`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      pushToast('Markdown 导出完成', '可直接用任意编辑器打开。', 'success');
    } catch (err) {
      pushToast('Markdown 导出失败', (err as Error).message, 'warn');
    }
  }

  async function handleImportFile(file: File) {
    if (!root) return;
    setImportBusy(true);
    try {
      const packageData = JSON.parse(await file.text());
      const result = await api<any>('/api/import', {
        method: 'POST',
        body: JSON.stringify({ root, package: packageData }),
      });
      pushToast(
        '导入完成',
        `记忆 ${result.memoriesImported} 条（重复 ${result.memoriesDuplicate}，冲突 ${result.memoriesConflict}）· 规则 ${result.rulesWritten ? '已写入' : '未变'}`,
        'success',
      );
      await refreshStatus(true);
      if (memoryOpen) await loadMemories();
    } catch (err) {
      pushToast('导入失败', (err as Error).message, 'warn');
    } finally {
      setImportBusy(false);
    }
  }

  function openBackupDialog() {
    setBackupOutput('');
    setBackupHint('备份包含数据库、索引与规则，不包含源文件和 Provider 密钥。');
    setBackupOpen(true);
  }

  function openChangeProposalDialog(seed: { goal?: string; targetFile?: string } = {}) {
    setChangeProposalSeed({
      goal: seed.goal || '',
      targetFile: seed.targetFile || '',
    });
    setChangeProposalOpen(true);
  }

  function openTaskHistory(taskId?: string) {
    setTaskPlanOpen(false);
    setTaskHistoryTaskId(taskId || '');
    setTaskHistoryOpen(true);
  }

  function openTaskPlan(question = '', file = '') {
    setTaskPlanSeed(question
      ? { question, file: file || undefined, nonce: Date.now() + Math.random() }
      : null);
    setTaskPlanOpen(true);
  }

  async function createBackup() {
    if (!root) {
      pushToast('先打开一个项目', '', 'warn');
      return;
    }
    setBackupBusy(true);
    setBackupHint('正在生成一致性快照…');
    try {
      const data = await api<any>('/api/backup', {
        method: 'POST',
        body: JSON.stringify({ root, outputDir: backupOutput.trim() || undefined }),
      });
      setBackupOutput(data.outputDir);
      setBackupHint(`备份完成：${data.outputDir}`);
      pushToast('数据库备份完成', data.outputDir, 'success');
    } catch (err) {
      setBackupHint((err as Error).message);
      pushToast('备份失败', (err as Error).message, 'warn');
    } finally {
      setBackupBusy(false);
    }
  }

  async function verifyBackup() {
    if (!backupOutput.trim()) {
      pushToast('缺少备份目录', '先创建备份或填写已有备份目录。', 'warn');
      return;
    }
    setBackupBusy(true);
    try {
      const data = await api<any>(`/api/backup/verify?dir=${encodeURIComponent(backupOutput.trim())}`);
      setBackupHint(`校验通过：${data.manifest?.project?.name || '项目'} · ${data.dbBytes} 字节`);
      pushToast('备份校验通过', 'hash、完整性与计数一致。', 'success');
    } catch (err) {
      setBackupHint((err as Error).message);
      pushToast('备份校验失败', (err as Error).message, 'warn');
    } finally {
      setBackupBusy(false);
    }
  }

  async function restoreBackup() {
    if (!restoreDir.trim() || !restoreTarget.trim()) {
      pushToast('缺少路径', '恢复需要备份目录与目标项目目录。', 'warn');
      return;
    }
    setRestoreBusy(true);
    try {
      const data = await api<any>('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({
          backupDir: restoreDir.trim(),
          targetRoot: restoreTarget.trim(),
          force: restoreForce,
        }),
      });
      setBackupHint(`恢复完成：${data.targetRoot}（源文件需重新索引）`);
      pushToast('恢复到新目录完成', data.targetRoot, 'success');
    } catch (err) {
      setBackupHint((err as Error).message);
      pushToast('恢复失败', (err as Error).message, 'warn');
    } finally {
      setRestoreBusy(false);
    }
  }

  function openModelMenu(event: ReactMouseEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setModelMenu({ open: true, x: Math.max(8, rect.right - 240), y: rect.bottom + 6 });
  }

  // Initial load, theme, desktop bridge, shortcuts.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('startnight.theme', theme);
  }, [theme]);

  useEffect(() => {
    api<{ models: string[] }>('/api/models')
      .then((data) => setModels(data.models || []))
      .catch(() => setModels([]));
    if (window.startnight?.isDesktop) {
      setDesktop(true);
      const unsubscribe = window.startnight.onMenuAction((action) => {
        if (action === 'open-project') openRootDialog();
        else if (action === 'update-index') startIndex();
        else if (action === 'open-palette') setPaletteOpen(true);
        else if (action === 'new-chat') newChat();
        else if (action === 'toggle-theme') setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
        else if (action === 'open-drawer') setDrawerOpen(true);
      });
      return unsubscribe;
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    let cancelled = false;
    void (async () => {
      let history: { lastRoot?: string | null; recent?: Recent[] } | null = null;
      try {
        history = await api<{ lastRoot?: string | null; recent?: Recent[] }>('/api/projects/recent');
      } catch {
        history = null;
      }
      if (cancelled) return;
      if (history?.recent?.length) {
        // Server history is authoritative; localStorage can contain stale
        // entries from an old origin or a removed test workspace.
        const serverRecent = history.recent.slice(0, 8);
        setRecent(serverRecent);
        localStorage.setItem('startnight.recent', JSON.stringify(serverRecent));
      } else if (recent.length) {
        localStorage.setItem('startnight.recent', JSON.stringify(recent));
      }
      // Server-side lastRoot is the source of truth; localStorage may be from
      // an older origin or a deleted test workspace.
      const target = history?.lastRoot || root || '';
      if (target) await openRoot(target, true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!root || indexJob?.state !== 'running') return undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        const data = await api<{ job: IndexJob }>(
          `/api/index/status?root=${encodeURIComponent(root)}`,
        );
        if (cancelled) return;
        if (data.job.state !== 'running') {
          // Refresh the summary *before* leaving the running state: changing
          // indexJob re-runs this effect and would cancel the pending summary.
          try {
            const summary = await api<ProjectSummary>(
              `/api/status?root=${encodeURIComponent(root)}`,
            );
            if (!cancelled) applySummary(summary);
          } catch {
            // The idle poll will retry the summary.
          }
        }
        if (!cancelled) setIndexJob(data.job);
      } catch {
        // retry on next tick
      }
    };
    const timer = setInterval(tick, 600);
    tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, indexJob?.state]);

  useEffect(() => {
    if (!root) return undefined;
    const timer = setInterval(async () => {
      if (document.hidden || busyRef.current) return;
      try {
        const data = await api<ProjectSummary>(`/api/status?root=${encodeURIComponent(root)}`);
        applySummary(data);
      } catch {
        // ignore
      }
    }, 8000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    if (messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (rootDialogOpen) rootDialogRef.current?.showModal();
    else rootDialogRef.current?.close();
  }, [rootDialogOpen]);

  useEffect(() => {
    if (traceRunId) traceDialogRef.current?.showModal();
    else traceDialogRef.current?.close();
  }, [traceRunId]);

  useEffect(() => {
    if (memoryOpen) memoryDialogRef.current?.showModal();
    else memoryDialogRef.current?.close();
  }, [memoryOpen]);

  useEffect(() => {
    if (rulesOpen) rulesDialogRef.current?.showModal();
    else rulesDialogRef.current?.close();
  }, [rulesOpen]);

  useEffect(() => {
    if (backupOpen) backupDialogRef.current?.showModal();
    else backupDialogRef.current?.close();
  }, [backupOpen]);

  useEffect(() => {
    if (!root) return undefined;
    void loadTodos();
    const timer = setInterval(() => void loadTodos(), 60_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    if (drawerOpen) void loadJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerOpen]);

  useEffect(() => {
    if (settingsOpen) settingsDialogRef.current?.showModal();
    else settingsDialogRef.current?.close();
  }, [settingsOpen]);

  useEffect(() => {
    if (paletteOpen) {
      setTimeout(() => paletteInputRef.current?.focus(), 0);
    } else {
      setPaletteQuery('');
      setPaletteContent([]);
    }
  }, [paletteOpen]);

  useEffect(() => {
    if (!paletteOpen || !root || paletteQuery.trim().length < 2) {
      setPaletteContent([]);
      return undefined;
    }
    const query = paletteQuery.trim();
    const timer = setTimeout(async () => {
      try {
        const data = await api<{ results: Evidence[] }>(
          `/api/search?root=${encodeURIComponent(root)}&q=${encodeURIComponent(query)}&limit=8`,
        );
        setPaletteContent(data.results || []);
      } catch {
        setPaletteContent([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [paletteOpen, paletteQuery, root]);

  useEffect(() => {
    if (!modelMenu.open) return undefined;
    const close = () => setModelMenu({ open: false, x: 0, y: 0 });
    const timer = setTimeout(() => document.addEventListener('click', close), 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('click', close);
    };
  }, [modelMenu.open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (mod && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (mod && event.shiftKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        setDrawerOpen((prev) => !prev);
      } else if (event.key === 'Escape') {
        setSelection(null);
        setModelMenu((prev) => ({ ...prev, open: false }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Preview highlight for Markdown blocks.
  useEffect(() => {
    const container = previewRef.current;
    if (!container) return;
    container.querySelectorAll('.md-hit').forEach((node) => node.classList.remove('md-hit'));
    const data = activeTab ? cache[activeTab] : null;
    const { start, end } = parseLocator(data?.locator);
    if (start) {
      container.querySelectorAll('[data-line][data-end]').forEach((block) => {
        const blockStart = Number(block.getAttribute('data-line'));
        const blockEnd = Number(block.getAttribute('data-end') || blockStart);
        if (blockEnd >= start && blockStart <= (end || start)) block.classList.add('md-hit');
      });
    }
    const hit = container.querySelector('.md-hit, .hit');
    hit?.scrollIntoView({ block: 'center' });
  }, [activeTab, cache]);

  const activeData = activeTab ? cache[activeTab] : null;
  const kind = activeTab ? kindOf(activeTab) : 'text';
  const activeEditor = activeTab ? editorStates[activeTab] : null;
  const editingActive = Boolean(activeTab && editorModes[activeTab] && activeEditor);
  const editorSelection = activeEditor?.selection ?? null;

  const tree = useMemo(() => buildTree(files), [files]);

  const commands = [
    { id: 'index', title: '更新索引', desc: '后台解析项目', icon: 'refresh', run: () => startIndex() },
    { id: 'project', title: '打开项目文件夹', desc: '切换当前项目', icon: 'folder-open', run: () => openRootDialog() },
    { id: 'new-chat', title: '新建会话', desc: '清空当前对话', icon: 'plus', run: newChat },
    { id: 'theme', title: '切换主题', desc: '深色 / 浅色', icon: theme === 'dark' ? 'moon' : 'sun', run: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
    { id: 'drawer', title: '任务队列', desc: '索引任务与最近会话', icon: 'tasks', run: () => setDrawerOpen(true) },
    { id: 'change-proposal', title: '变更提案…', desc: '生成文件级变更计划，不写项目文件', icon: 'file-text', run: () => openChangeProposalDialog() },
    { id: 'workbench', title: '工作台首页…', desc: '最近文档、最近任务与一键审阅', icon: 'layers', run: () => setActiveTab(null) },
    { id: 'task-plan', title: '任务规划…', desc: '生成可检查的任务计划，不执行、不写文件', icon: 'tasks', run: () => openTaskPlan() },
    { id: 'task-history', title: '任务历史…', desc: '查看历史任务、报告、Trace 并继续执行', icon: 'history', run: () => openTaskHistory() },
    { id: 'memory', title: '项目记忆…', desc: '查看、启用、归档跨会话结论', icon: 'book', run: () => openMemoryDialog() },
    { id: 'rules', title: '项目规则…', desc: '编辑 .startnight/rules.md', icon: 'lock', run: () => openRulesDialog() },
    { id: 'export', title: '导出项目资料…', desc: '规则、记忆、Run 与文档清单', icon: 'download', run: () => exportData() },
    { id: 'export-md', title: '导出 Markdown 报告…', desc: '可直接打开阅读的 .md 文件', icon: 'download', run: () => exportMarkdown() },
    { id: 'import', title: '导入项目资料…', desc: '恢复规则与记忆', icon: 'download', run: () => importFileRef.current?.click() },
    { id: 'backup', title: '数据库备份 / 恢复…', desc: '一致快照、校验、恢复到新目录', icon: 'download', run: () => openBackupDialog() },
    { id: 'settings', title: '设置', desc: '模型、存储与工具边界', icon: 'settings', run: () => openSettings() },
  ];

  const paletteItems = useMemo(() => {
    const query = paletteQuery.trim().toLowerCase();
    const commandItems = commands
      .filter((command) => !query || command.title.toLowerCase().includes(query) || command.desc.includes(query))
      .map((command) => ({ type: 'command' as const, ...command }));
    const contentItems = paletteContent.map((item) => ({
      type: 'content' as const,
      ...item,
      title: item.quote,
      desc: `${item.file}:${item.locator}`,
    }));
    const fileItems = files
      .filter((file) => !query || file.rel_path.toLowerCase().includes(query))
      .slice(0, query ? 40 : 24)
      .map((file) => ({ type: 'file' as const, rel: file.rel_path, title: basename(file.rel_path), desc: file.rel_path }));
    return [...commandItems, ...contentItems, ...fileItems];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteQuery, paletteContent, files, theme]);

  function runPaletteItem(item: (typeof paletteItems)[number] | undefined) {
    if (!item) return;
    setPaletteOpen(false);
    if (item.type === 'command') item.run();
    else if (item.type === 'content') openFile(item.file, item.locator);
    else openFile(item.rel);
  }

  function renderTreeNodes(node: TreeNode, depth: number, prefix: string): ReactNode {
    const folders = [...node.folders.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    return (
      <>
        {folders.map(([name, child]) => {
          const path = prefix ? `${prefix}/${name}` : name;
          const open = !collapsed.has(path);
          return (
            <div className={`tree-node${open ? ' open' : ''}`} key={`dir-${path}`}>
              <div
                className="tree-row"
                data-folder={path}
                style={{ paddingLeft: `${6 + depth * 12}px` }}
                onClick={() => {
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(path)) next.delete(path);
                    else next.add(path);
                    return next;
                  });
                }}
              >
                <Icon name="chevron-right" className="tree-chev" />
                <Icon name="folder" className="tree-icon folder" />
                <span className="tree-name">{name}</span>
              </div>
              <div className="tree-children">{renderTreeNodes(child, depth + 1, path)}</div>
            </div>
          );
        })}
        {[...node.files].sort((a, b) => a.rel_path.localeCompare(b.rel_path)).map((file) => (
          <div
            className={`tree-row${activeTab === file.rel_path ? ' active' : ''}`}
            data-file={file.rel_path}
            key={file.rel_path}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            title={file.rel_path}
            onClick={() => openFile(file.rel_path)}
          >
            <span style={{ width: 12 }} />
            <Icon name={iconFor(file.rel_path)} className={`tree-icon ${iconClass(file.rel_path)}`} />
            <span className="tree-name">{basename(file.rel_path)}</span>
            {file.partial && <span className="sn-badge-warn" title={(file.indexWarnings || []).join('；')}>部分</span>}
            {file.index_status === 'skipped' && (
              <span className="sn-badge-warn" title={file.index_error || '当前索引器不支持该格式'}>未索引</span>
            )}
          </div>
        ))}
      </>
    );
  }

  const treeHtml = treeQuery.trim()
    ? files
      .filter((file) => file.rel_path.toLowerCase().includes(treeQuery.trim().toLowerCase()))
      .map((file) => (
        <div className="tree-row" data-file={file.rel_path} key={file.rel_path} title={file.rel_path} onClick={() => openFile(file.rel_path)}>
          <span style={{ width: 12 }} />
          <Icon name={iconFor(file.rel_path)} className={`tree-icon ${iconClass(file.rel_path)}`} />
          <span className="tree-name">
            {basename(file.rel_path)}
            <span className="tree-path">{file.rel_path}</span>
          </span>
          {file.partial && <span className="sn-badge-warn" title={(file.indexWarnings || []).join('；')}>部分</span>}
          {file.index_status === 'skipped' && (
            <span className="sn-badge-warn" title={file.index_error || '当前索引器不支持该格式'}>未索引</span>
          )}
        </div>
      ))
    : renderTreeNodes(tree, 0, '');

  function messageHtml(result: AskResult) {
    return linkifyCitations(renderMarkdown(result.answer));
  }

  function renderMessage(message: Message) {
    if (message.role === 'user') {
      return (
        <div className="msg user" key={message.id}>
          <div className="user-bubble">
            {message.quote && (
              <div className="quote-card">
                <div className="q-head">
                  <Icon name="file-text" />
                  <span>{message.quote.file}</span>
                  {message.quote.locator && <span>·</span>}
                  {message.quote.locator && <span>{message.quote.locator}</span>}
                </div>
                <div className="q-text">{message.quote.text}</div>
              </div>
            )}
            {message.text && <div className="user-text">{message.text}</div>}
          </div>
        </div>
      );
    }

    if (message.status === 'memory') {
      return (
        <div className="msg assistant" key={message.id} data-msg-id={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta">
              <strong>StarNight</strong><span className="dot">·</span><span>项目记忆</span>
              <span className="verify-badge verified">已写入</span>
            </div>
            <div className="msg-body"><p>已记住：</p><blockquote>{message.content}</blockquote></div>
            <div className="msg-actions">
              <button className="action-btn" type="button" data-msg-action="open-memory">
                <Icon name="book" />查看记忆
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (message.status === 'stopped') {
      return (
        <div className="msg assistant" key={message.id} data-msg-id={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta">
              <strong>StarNight</strong><span className="dot">·</span>
              <span className="verify-badge stopped">已停止</span>
            </div>
            <div className="msg-body">{message.streamText}</div>
            <p className="sn-note">已停止生成；本次 Run 标记为 cancelled。</p>
          </div>
        </div>
      );
    }

    if (message.status === 'error') {
      return (
        <div className="msg assistant" key={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta"><strong>StarNight</strong><span className="dot">·</span><span className="sn-bad">请求失败</span></div>
            <div className="msg-body"><p>{message.error}</p></div>
          </div>
        </div>
      );
    }

    if (message.status === 'loading' && !message.result) {
      return (
        <div className="msg assistant" key={message.id} data-msg-id={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta"><strong>StarNight</strong><span className="dot">·</span><span>{provider === 'mock' ? 'Mock（离线）' : model}</span></div>
            {message.streamText
              ? <div className="msg-body streaming">{message.streamText}</div>
              : <div className="msg-body"><div className="typing"><i /><i /><i /></div>{message.note && <p className="sn-note">{message.note}</p>}</div>}
          </div>
        </div>
      );
    }

    const result = message.result;
    if (!result) return null;
    if (result.clarify) {
      return (
        <div className="msg assistant" key={message.id} data-msg-id={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta">
              <strong>StarNight</strong><span className="dot">·</span>
              <span className="verify-badge partial">{result.clarify.kind === 'high-risk' ? '等待确认' : '需要澄清'}</span>
            </div>
            <div className="sn-clarify">
              <div className="sn-clarify-q">{result.clarify.question}</div>
              <div className="sn-clarify-options">
                {result.clarify.options.map((choice) => (
                  <button
                    className={`sn-clarify-option${choice.recommended ? ' recommended' : ''}`}
                    type="button"
                    key={choice.id}
                    data-clarify-option={choice.id}
                    onClick={() => answerClarification(result.clarify!, choice)}
                  >
                    {choice.label}{choice.recommended ? ' · 推荐' : ''}
                  </button>
                ))}
              </div>
              {result.clarify.preview?.status === 'ready' && (
                <p className="sn-note">
                  已先完成可逆检索：找到 {result.clarify.preview.evidenceCount} 条证据
                  {result.clarify.preview.files.length
                    ? `（${result.clarify.preview.files.join('、')}）`
                    : ''}。等待确认后继续。
                </p>
              )}
              {result.clarify.kind === 'ambiguous' && (
                <p className="sn-note">不回答也行：会按推荐项继续，并在结果里标注假设。</p>
              )}
            </div>
          </div>
        </div>
      );
    }
    if (result.chat) {
      return (
        <div className="msg assistant chat-message" key={message.id} data-msg-id={message.id}>
          <div className="avatar"><Icon name="logo" /></div>
          <div className="msg-main">
            <div className="msg-meta">
              <strong>StarNight</strong><span className="dot">·</span>
              <span>{result.model || provider}</span><span className="dot">·</span>
              <span>{message.time}</span>
              {message.durationMs ? <><span className="dot">·</span><span>{(message.durationMs / 1000).toFixed(1)}s</span></> : null}
            </div>
            <div className="msg-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(result.answer) }} />
            <div className="msg-actions">
              <button className="action-btn" type="button" data-msg-action="copy" data-action="copy" data-msg-id={message.id}>
                <Icon name="copy" />复制
              </button>
              <span className="msg-time">{message.time}</span>
            </div>
          </div>
        </div>
      );
    }
    const status = result.verification?.status || 'failed';
    const dimensions = result.verification?.dimensions;
    const cited = (result.citations || [])
      .map((citation) => result.evidence.find((item) => item.evidenceId === citation.evidenceId))
      .filter(Boolean) as Evidence[];
    return (
      <div className="msg assistant" key={message.id} data-msg-id={message.id}>
        <div className="avatar"><Icon name="logo" /></div>
        <div className="msg-main">
          <div className="msg-meta">
            <strong>StarNight</strong><span className="dot">·</span>
            <span>{result.model || provider}</span><span className="dot">·</span>
            <span>{message.time}</span>
            {message.durationMs ? (
              <>
                <span className="dot">·</span>
                <span>{(message.durationMs / 1000).toFixed(1)}s</span>
              </>
            ) : null}
            <span className={`verify-badge ${status}`}>{VERIFY_LABELS[status] || status}</span>
            {dimensions && (
              <span
                className="verify-detail"
                title={`目标：${dimensions.targetBinding?.status ?? 'unknown'}；来源：${dimensions.sourceValidity?.status ?? 'unknown'}；引用：${dimensions.citationIntegrity?.status ?? 'unknown'}；支持：${dimensions.answerSupport?.status ?? 'unknown'}`}
              >
                目标 {dimensions.targetBinding?.status ?? 'unknown'}
                {' · '}来源 {dimensions.sourceValidity?.status ?? 'unknown'}
                {' · '}引用 {dimensions.citationIntegrity?.status ?? 'unknown'}
                {' · '}支持 {dimensions.answerSupport?.status ?? 'unknown'}
              </span>
            )}
          </div>
          {result.scope && (
            <div className="sn-scope-line">
              范围：{result.scope.root}
              {(() => {
                const names = [
                  ...(result.scope.excludeNames || []),
                  ...(result.scope.includeDefaultExcludes === false ? [] : (result.scope.defaultExcludeNames || [])),
                ];
                const all = [...(result.scope.excludes || []), ...names.map((name) => `${name}/`)];
                return all.length ? ` · 排除：${all.join('、')}` : '';
              })()}
            </div>
          )}
          <div className="msg-body" dangerouslySetInnerHTML={{ __html: messageHtml(result) }} />
          {result.assumption && <p className="sn-assumption">假设：{result.assumption}</p>}
          {(result.claims || []).length > 0 && (
            <details className="sn-claims">
              <summary>
                结论三态 · 已确认 {result.claimSummary?.confirmed ?? 0}
                {' · '}推断 {result.claimSummary?.inferred ?? 0}
                {' · '}未知 {result.claimSummary?.unknown ?? 0}
              </summary>
              <div className="sn-claims-list">
                {result.claims!.map((claim, index) => (
                  <div className={`sn-claim ${claim.status}`} key={`${message.id}-claim-${index}`}>
                    <span className={`sn-claim-badge ${claim.status}`}>
                      {claim.status === 'confirmed' ? '已确认' : claim.status === 'inferred' ? '推断' : '未知'}
                    </span>
                    <span className="sn-claim-text">{claim.text}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
          {status === 'not_found' && (
            <div className="sn-suggestions">
              <button
                className="sn-suggestion"
                type="button"
                data-suggestion="keywords"
                data-msg-id={message.id}
              >
                换个关键词
              </button>
              <button className="sn-suggestion" type="button" data-suggestion="project-scope">改为项目范围重试</button>
              <button className="sn-suggestion" type="button" data-suggestion="reindex">更新索引</button>
            </div>
          )}
          {result.impact && (
            <details className="sn-evidence sn-impact" open>
              <summary>
                变更影响分析 · 直接 {result.impact.counts.directProduction} · 间接 {result.impact.counts.indirectProduction}
                {' '}· 用户入口 {result.impact.counts.features}
              </summary>
              <div className="sn-impact-target">
                目标：{result.impact.target.file}
                <span className="sn-collection-badge">
                  {result.impact.target.sourceKind === 'test' ? '测试代码' : result.impact.target.sourceKind === 'design' ? '设计文档' : '生产代码'}
                </span>
                <button className="mini-btn" type="button"
                  onClick={() => openChangeProposalDialog({ targetFile: result.impact!.target.file })}>
                  生成变更提案
                </button>
              </div>
              <div className="sn-impact-section">
                <strong>直接影响（生产代码）</strong>
                {result.impact.direct.filter((item) => item.sourceKind === 'production').length === 0
                  ? <div className="sn-impact-empty">未找到直接调用或直接导入。</div>
                  : result.impact.direct.filter((item) => item.sourceKind === 'production').slice(0, 8).map((item) => (
                    <div className="sn-impact-row" key={`d-${item.file}-${item.line}-${item.callee}`}>
                      <button className="cite" type="button" data-file={item.file} data-locator={String(item.line)}>
                        <Icon name="file-text" /><span>{item.file}:{item.line}</span>
                      </button>
                      <span>{item.caller} → {item.callee}</span>
                      <span className={item.certainty === 'confirmed' ? 'sn-ok' : 'sn-bad'}>
                        {item.certainty === 'confirmed' ? '已确认' : '可能'}
                      </span>
                    </div>
                  ))}
              </div>
              {result.impact.direct.some((item) => item.sourceKind === 'test') && (
                <div className="sn-impact-section">
                  <strong>测试代码（不计入生产影响）</strong>
                  {result.impact.direct.filter((item) => item.sourceKind === 'test').slice(0, 4).map((item) => (
                    <div className="sn-impact-row" key={`t-${item.file}-${item.line}-${item.callee}`}>
                      <span>{item.file}:{item.line} {item.caller} → {item.callee}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="sn-impact-section">
                <strong>间接影响（静态可达）</strong>
                {result.impact.indirect.filter((item) => item.sourceKind === 'production').length === 0
                  ? <div className="sn-impact-empty">未找到可静态追踪的间接调用者。</div>
                  : result.impact.indirect.filter((item) => item.sourceKind === 'production').slice(0, 8).map((item) => (
                    <div className="sn-impact-row" key={`i-${item.file}-${item.line}-${item.caller}`}>
                      <button className="cite" type="button" data-file={item.file} data-locator={String(item.line)}>
                        <Icon name="file-text" /><span>{item.file}:{item.line}</span>
                      </button>
                      <span>{item.caller} 经 {item.via}（深度 {item.depth}）</span>
                      <span className="sn-bad">可能</span>
                    </div>
                  ))}
              </div>
              <div className="sn-impact-section">
                <strong>用户入口</strong>
                {result.impact.features.length === 0
                  ? <div className="sn-impact-empty">未找到 handler/route 形态的入口。</div>
                  : result.impact.features.slice(0, 6).map((feature) => (
                    <div className="sn-impact-row" key={`f-${feature.file}-${feature.name}`}>
                      <span>{feature.name}</span>
                      <span>{feature.routes.map((route) => route.path).join(' / ') || '未找到相邻路由'}</span>
                      <span className={feature.certainty === 'confirmed' ? 'sn-ok' : 'sn-bad'}>
                        {feature.certainty === 'confirmed' ? '已确认' : '可能'}
                      </span>
                    </div>
                  ))}
              </div>
              {(result.impact.designReferences ?? []).length > 0 && (
                <div className="sn-impact-section">
                  <strong>设计文档提及（不代表生产依赖）</strong>
                  {result.impact.designReferences!.slice(0, 5).map((ref) => (
                    <div className="sn-impact-row" key={`dr-${ref.file}-${ref.line}`}>
                      <span>{ref.file}:{ref.line}</span>
                      <span>{ref.marker}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="sn-impact-section">
                <strong>风险判断</strong>
                {result.impact.risks.map((risk) => (
                  <div className="sn-impact-row" key={`r-${risk.kind}`}>
                    <span className={risk.level === 'high' ? 'sn-bad' : 'sn-note'}>{risk.level}</span>
                    <span>{risk.title}：{risk.detail}</span>
                  </div>
                ))}
              </div>
              <div className="sn-impact-section">
                <strong>盲区</strong>
                {result.impact.blindSpots.map((spot, index) => (
                  <div className="sn-impact-empty" key={`b-${index}`}>· {spot}</div>
                ))}
              </div>
            </details>
          )}
          {cited.length > 0 && (
            <div className="citations">
              {cited.map((item) => (
                <button
                  className="cite"
                  type="button"
                  key={item.evidenceId}
                  data-file={item.file}
                  data-locator={item.locator}
                  title="点击打开原文"
                >
                  <Icon name="file-text" />
                  <span>{item.file}:{item.locator}</span>
                </button>
              ))}
            </div>
          )}
          {result.evidence.length > 0 && (
            <details className="sn-evidence">
              <summary>证据包 · {result.evidence.length} 条（逐字核验）</summary>
              {result.evidence.map((item) => {
                const citation = result.citations.find((entry) => entry.evidenceId === item.evidenceId);
                return (
                  <div className="sn-evidence-item" key={item.evidenceId}>
                    <div className="sn-evidence-head">
                      <strong>[{item.evidenceId}]</strong>
                      <button className="cite" type="button" data-file={item.file} data-locator={item.locator}>
                        <Icon name="file-text" />
                        <span>{item.file}:{item.locator}</span>
                      </button>
                      <span className={citation?.supported ? 'sn-ok' : 'sn-bad'}>
                        {citation?.supported ? '✓ 已核验' : '未引用'}
                      </span>
                      {item.injection?.suspicious && <span className="sn-injection">⚠ 疑似注入</span>}
                      {(item as any).impact && <span className="sn-code-badge">影响分析</span>}
                      {(item as any).relationSummary && <span className="sn-code-badge">代码关系</span>}
                      {(item as any).sourceKind === 'test' && <span className="sn-collection-badge">测试代码</span>}
                      {(item as any).sourceKind === 'design' && <span className="sn-collection-badge">设计文档</span>}
                      {(item as any).collectionName && <span className="sn-collection-badge">{(item as any).collectionName}</span>}
                      {(item.dedupedCount ?? 0) > 0 && (
                        <span className="sn-ok">副本已折叠 ×{item.dedupedCount}</span>
                      )}
                      {item.staleVersion && <span className="sn-bad">旧版本</span>}
                      {(item.conflictsWith ?? []).length > 0 && <span className="sn-bad">⚠ 与其他来源冲突</span>}
                    </div>
                    {(item as any).relationSummary && (
                      <div className="sn-evidence-relation">{(item as any).relationSummary}</div>
                    )}
                    <div className="sn-evidence-quote">{item.quote}</div>
                    {(item.sources ?? []).length > 1 && (
                      <div className="sn-evidence-sources">
                        来源：{(item.sources ?? []).map((source) => `${source.file}:${source.locator}`).join(' · ')}
                      </div>
                    )}
                  </div>
                );
              })}
            </details>
          )}
          <p className="sn-note">
            记忆 · {result.memories?.length ? `本次注入 ${result.memories.length} 条` : '本次未注入'}
          </p>
          {(result.memories || []).length > 0 && (
            <details className="sn-evidence sn-memory-used">
              <summary>本次注入记忆 · {result.memories!.length} 条（结论，不是原文）</summary>
              {result.memories!.map((memory) => (
                <div className="sn-evidence-item" key={memory.id}>
                  <div className="sn-evidence-head"><span className="sn-memory-type">{memory.type}</span></div>
                  <div className="sn-evidence-quote">{memory.content}</div>
                </div>
              ))}
            </details>
          )}
          <div className="msg-actions">
            <button className="action-btn" type="button" data-msg-action="trace" data-action="trace" data-run={result.runId}>
              <Icon name="history" />Trace
            </button>
            <button
              className="action-btn"
              type="button"
              data-msg-action="remember"
              data-msg-id={message.id}
            >
              <Icon name="book" />记住
            </button>
            <button
              className="action-btn"
              type="button"
              data-msg-action="copy"
              data-action="copy"
              data-msg-id={message.id}
            >
              <Icon name="copy" />复制
            </button>
            <span className="msg-time">{message.time}</span>
          </div>
        </div>
      </div>
    );
  }

  function submitComposer() {
    if (busy) {
      abortRef.current?.abort();
      return;
    }
    if (!composer.trim() && !pendingQuote && !(editorSelection && activeTab && activeEditor)) return;
    if (!pendingQuote && editorSelection && activeTab && activeEditor) {
      const question = [
        `当前文件：${activeTab}`,
        activeEditor.version ? `版本：v${activeEditor.version.versionNumber}` : '',
        `选区（${editorSelection.locator}）：`,
        editorSelection.text,
        '',
        composer,
      ].filter(Boolean).join('\n');
      void send(question, null);
      return;
    }
    void send(composer, pendingQuote);
  }

  return (
    <>
      <a className="skip-link" href="#snMain">跳到主内容</a>
      <div className="app sn-v1">
        <header className="titlebar">
          <div className="brand">
            <span className="brand-mark"><Icon name="logo" /></span>
            <span className="brand-name">StarNight</span>
            <span className="brand-badge">{desktop ? 'DESKTOP · M4' : 'REACT · M4'}</span>
          </div>
          <div className="titlebar-divider" />
          <button className="titlebar-project" id="projectSwitchBtn" type="button" onClick={() => openRootDialog()}>
            {project?.name || '未打开项目'}
          </button>
          <button className="command-trigger" id="commandTrigger" type="button" onClick={() => setPaletteOpen(true)}>
            <Icon name="search" />
            <span>搜索文件或向 AI 提问…</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="titlebar-right">
            <button className="icon-btn titlebar-btn" type="button" onClick={() => setDrawerOpen(true)} title="任务队列">
              <Icon name="tasks" />
              {indexJob?.state === 'running' && <span className="badge">1</span>}
            </button>
            <button className="icon-btn titlebar-btn" id="themeBtn" type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="切换主题">
              <Icon name={theme === 'dark' ? 'moon' : 'sun'} />
            </button>
            <div className="titlebar-divider" />
            <div className="win-controls" title="桌面端生效">
              <button type="button" onClick={() => window.startnight?.minimize()} disabled={!desktop}>—</button>
              <button type="button" onClick={() => window.startnight?.toggleMaximize()} disabled={!desktop}>▢</button>
              <button type="button" className="win-close" onClick={() => window.startnight?.close()} disabled={!desktop}>×</button>
            </div>
          </div>
        </header>

        <div className="workspace">
          <nav className="rail">
            <div className="rail-group">
              <button
                className="rail-btn active"
                id="workbenchBtn"
                type="button"
                aria-label="工作台"
                title="工作台首页"
                onClick={() => setActiveTab(null)}
              >
                <Icon name="layers" />
              </button>
              <button className="rail-btn" type="button" aria-label="打开项目" title="打开项目" onClick={() => openRootDialog()}><Icon name="folder" /></button>
              <button className="rail-btn" type="button" aria-label="任务队列" title="任务队列" onClick={() => setDrawerOpen(true)}><Icon name="tasks" /></button>
              <button className="rail-btn" type="button" aria-label="待办与提醒" title="待办与提醒" onClick={() => setTodoOpen(true)}><Icon name="todo" />{dueReminders.length > 0 && <span className="badge">{dueReminders.length}</span>}</button>
              <button className="rail-btn" type="button" aria-label="工作对象" title="工作对象" onClick={() => setWorldOpen(true)}><Icon name="layers" /></button>
              <button className="rail-btn" type="button" aria-label="页面感知" title="页面感知" onClick={() => setEnvOpen(true)}><Icon name="globe" /></button>
              <button className="rail-btn" type="button" aria-label="知识库（M1）" title="知识库（M1）" onClick={() => pushToast('尚未开放', '知识库集合将在 M1 开放', 'warn')}><Icon name="book" /></button>
            </div>
            <div className="rail-group rail-bottom">
              <button className="rail-btn" id="changeProposalBtn" type="button" aria-label="变更提案" title="变更提案" onClick={() => openChangeProposalDialog()}><Icon name="file-text" /></button>
              <button className="rail-btn" id="dockBtn" type="button" aria-label="对接中心" title="对接中心" onClick={() => setDockOpen(true)}><Icon name="layers" /></button>
              <button className="rail-btn" id="evolutionBtn" type="button" aria-label="受控自进化" title="受控自进化" onClick={() => { setEvolutionOpen(true); void loadEvolution(); }}><Icon name="wand" /></button>
              <button className="rail-btn" id="settingsBtn" type="button" aria-label="设置" title="设置" onClick={openSettings}><Icon name="settings" /></button>
              <div className="rail-avatar" title="本地索引">SN</div>
            </div>
          </nav>

          <aside className="sidebar">
            <div className="sidebar-head">
              <button className="project-switcher" type="button" onClick={() => openRootDialog()}>
                <span className="project-avatar">{projectInitial(project?.name)}</span>
                <span className="project-switcher-text">
                  <strong>{project?.name || '未打开项目'}</strong>
                  <small>{project?.root || '选择本地文件夹开始'}</small>
                </span>
                <Icon name="chevron-down" className="chev" />
              </button>
              <button className="icon-btn" type="button" onClick={() => openRootDialog()}><Icon name="plus" /></button>
            </div>
            <div className="sidebar-search">
              <Icon name="search" />
              <input
                id="fileSearch"
                value={treeQuery}
                onChange={(event) => setTreeQuery(event.target.value)}
                placeholder="搜索项目文件"
                spellCheck={false}
              />
              <kbd>Ctrl P</kbd>
            </div>
            <div className="index-card">
              <div className="index-card-top">
                <span className={`status-dot ${indexJob?.state === 'running' ? 'busy' : counts.files ? 'ok' : ''}`} />
                <span id="indexLabel">
                  {indexJob?.state === 'running'
                    ? `索引中 ${indexJob.progress?.index || 0}/${indexJob.progress?.total || 0}`
                    : counts.files ? `已索引 ${counts.ready}/${counts.files} 个文件` : '尚未索引'}
                </span>
                <span className="index-pct" id="indexPct">
                  {counts.files && indexJob?.state !== 'running'
                    ? `${Math.round((counts.ready / counts.files) * 100)}%`
                    : ''}
                </span>
              </div>
              <div className="index-track">
                <span
                  id="indexBar"
                  style={{
                    width: `${indexJob?.state === 'running'
                      ? (indexJob.progress?.total ? Math.round(((indexJob.progress.index || 0) / indexJob.progress.total) * 100) : 0)
                      : counts.files ? Math.round((counts.ready / counts.files) * 100) : 0}%`,
                  }}
                />
              </div>
              <div className="index-sub" id="indexSub">
                {indexJob?.state === 'running'
                  ? (indexJob.progress?.file || '正在遍历项目文件…')
                  : counts.files ? `${counts.chunks} 个片段 · 本地 FTS5 · 文件改动自动更新` : '打开文件夹后建立本地索引'}
              </div>
              <div className="sn-index-actions">
                <button className="mini-btn" id="indexBtn" type="button" onClick={() => (indexJob?.state === 'running' ? cancelIndex() : startIndex())}>
                  {indexJob?.state === 'running' ? '取消索引' : '更新索引'}
                </button>
                <span className="sn-index-note">本地 FTS5</span>
              </div>
            </div>
            <div className="tree-head">
              <span>文件</span>
              <div className="tree-head-actions">
                <button className="mini-btn" type="button" onClick={() => setCollapsed(new Set())} title="展开全部">+</button>
                <button className="mini-btn" type="button" onClick={() => setPaletteOpen(true)} title="打开文件"><Icon name="folder-open" /></button>
              </div>
            </div>
            <div className="file-tree" id="fileTree">
              {files.length === 0
                ? <div className="empty-small sn-tree-empty">{root ? '还没有可索引的文本 / 代码 / PDF 文件。' : '还没有打开项目'}</div>
                : treeHtml}
              {personalFiles.length > 0 && (
                <div className="sn-personal-tree">
                  <div className="sn-personal-head">
                    <span>个人集合</span>
                    <span>{personalFiles.length} 个文件 · 默认不参与检索</span>
                  </div>
                  {personalFiles.map((file) => (
                    <div
                      className="tree-row personal"
                      data-file={file.rel_path}
                      data-collection={file.collection_id}
                      key={file.rel_path}
                      title={`${file.collection_name || '个人集合'} · 默认不参与检索`}
                      onClick={() => openFile(
                        file.rel_path,
                        '',
                        file.collection_id || '',
                        file.display_path || '',
                      )}
                    >
                      <span style={{ width: 12 }} />
                      <Icon name={iconFor(file.rel_path)} className="tree-icon" />
                      <span className="tree-name">
                        {basename(file.display_path || file.rel_path)}
                        <span className="tree-path">
                          {file.collection_name || '个人集合'} · {file.display_path || file.rel_path} · 默认不参与检索
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="sidebar-footer">
              <button className="sidebar-footer-btn" type="button" onClick={openRulesDialog}>
                <Icon name="lock" />
                <span>项目规则</span>
                <span className="footer-hint">.startnight/rules.md</span>
              </button>
              <div className="storage-line">
                <span>
                  {counts.files
                    ? `项目 · ${counts.files} 文件 · ${counts.chunks} 片段`
                    : '项目 · 未索引'}
                  {counts.personalFiles ? `；个人 · ${counts.personalFiles} 文件（默认不检索）` : ''}
                </span>
                <span className={`status-dot ${counts.files ? 'ok' : ''}`} />
              </div>
            </div>
          </aside>

          <main className="center sn-main-col" id="snMain" tabIndex={-1}>
            <div className="tabs" id="tabs">
              {openTabs.map((rel) => (
                <div className={`tab${activeTab === rel ? ' active' : ''}`} data-tab={rel} key={rel} title={rel} onClick={() => openFile(rel)}>
                  <Icon name={iconFor(rel)} className={iconClass(rel)} />
                  <span className="tab-name">{basename(rel)}</span>
                  <button
                    className="tab-close"
                    type="button"
                    data-tab-close={rel}
                    title="关闭"
                    onClick={(event) => {
                      event.stopPropagation();
                      closeTab(rel);
                    }}
                  >
                    <Icon name="x" />
                  </button>
                </div>
              ))}
              <button className="icon-btn tab-plus" type="button" title="打开文件" onClick={() => setPaletteOpen(true)}><Icon name="plus" /></button>
            </div>
            <section className="sn-canvas-card" aria-label="万能工作画布">
            <div className="preview-toolbar" id="previewToolbar">
              {activeTab && (
                <>
                  <div className="breadcrumb">
                    <Icon name="folder" />
                    {activeTab.split('/').slice(0, -1).map((part) => (
                      <span key={part}><span className="crumb">{part}</span><span className="sep">/</span></span>
                    ))}
                    <span className="crumb current">{basename(activeTab)}</span>
                  </div>
                  <div className="toolbar-actions">
                    {['md', 'code', 'text', 'table'].includes(kind) && (
                      <button
                        className={`btn-ghost sm ${editingActive ? 'active' : ''}`}
                        type="button"
                        onClick={() => setEditorModeFor(activeTab, !editingActive)}
                      >
                        {editingActive ? '预览' : '编辑'}
                      </button>
                    )}
                    <button className="icon-btn" type="button" title="重新读取" onClick={() => {
                      if (!activeTab) return;
                      void openFile(activeTab, '', '', '', true);
                    }}>
                      <Icon name="refresh" />
                    </button>
                    <button className="icon-btn" type="button" title="复制路径" onClick={() => navigator.clipboard.writeText(activeTab)}><Icon name="copy" /></button>
                  </div>
                </>
              )}
            </div>
            <div
              className="preview-viewport"
              id="previewViewport"
              ref={previewRef}
              onScroll={() => setSelection(null)}
              onClick={(event) => {
                const target = event.target as HTMLElement;
                const tab = target.closest('[data-xlsx-tab]') as HTMLElement | null;
                if (tab && activeTab) {
                  const index = Number(tab.dataset.xlsxTab);
                  if (Number.isInteger(index)) selectXlsxSheet(activeTab, index);
                }
                const slideTab = target.closest('[data-pptx-slide]') as HTMLElement | null;
                if (slideTab && activeTab) {
                  const index = Number(slideTab.dataset.pptxSlide);
                  if (Number.isInteger(index)) selectPptxSlide(activeTab, index);
                }
              }}
              onMouseUp={() => {
                setTimeout(() => {
                  if (editingActive) return;
                  const sel = window.getSelection();
                  const text = sel?.toString().trim();
                  if (!sel || !text || text.length < 2 || !sel.anchorNode || !previewRef.current?.contains(sel.anchorNode) || !activeTab) {
                    setSelection(null);
                    return;
                  }
                  const range = sel.getRangeAt(0);
                  const rect = range.getBoundingClientRect();
                  const node = range.startContainer.nodeType === 1
                    ? range.startContainer as HTMLElement
                    : range.startContainer.parentElement;
                  const line = node?.closest('[data-line]') as HTMLElement | null;
                  const page = node?.closest('[data-page]') as HTMLElement | null;
                  const locator = page ? `p${page.dataset.page}` : line?.dataset.line || '';
                  const cached = cache[activeTab];
                  setSelection({
                    text: text.slice(0, 2000),
                    file: activeTab,
                    locator,
                    hash: cached?.hash,
                    mtime: cached?.mtime,
                    size: cached?.size,
                    rect,
                  });
                }, 0);
              }}
            >
              {editingActive && activeEditor && (
                <WorkspaceEditor
                  file={activeTab || ''}
                  state={activeEditor}
                  onChange={(value) => updateEditorContent(activeTab!, value)}
                  onSelection={(selection) => updateEditorSelection(activeTab!, selection)}
                  onSave={() => void saveEditor(activeTab!)}
                  onUndo={() => void undoEditor(activeTab!)}
                  onRedo={() => void redoEditor(activeTab!)}
                  onPreview={() => setEditorModeFor(activeTab!, false)}
                  onReload={() => void loadEditor(activeTab!, true)}
                />
              )}
              {!editingActive && !activeTab && !root && (
                <div className="empty-state sn-empty-state">
                  <div className="empty-logo"><Icon name="logo" /></div>
                  <h2>打开一个文件，或直接在右侧提问</h2>
                  <p>StartNight 只索引你选择的本地项目；回答会带文件名与行号 / 页码，点击即可回到原文。</p>
                  <div className="empty-actions">
                    <button className="btn-primary" type="button" onClick={() => openRootDialog()}>
                      <Icon name="folder-open" />打开项目文件夹
                    </button>
                    <button className="btn-ghost" type="button" onClick={() => setPaletteOpen(true)}>
                      <Icon name="search" />搜索文件
                    </button>
                  </div>
                </div>
              )}
              {!editingActive && !activeTab && root && (
                <WorkbenchHome
                  key={root}
                  root={root}
                  files={files}
                  refreshKey={workbenchRefresh}
                  onOpenFile={(file) => { void openFile(file); }}
                  onReview={(question, file) => openTaskPlan(question, file || '')}
                  onOpenTask={(taskId) => openTaskHistory(taskId)}
                />
              )}
              {!editingActive && activeTab && activeData?.error && (
                <div className="empty-state"><h2>无法预览</h2><p>{activeData.error}</p></div>
              )}
              {!editingActive && activeTab && activeData && !activeData.error && (
                <>
                  <div className="doc-header">
                    <div className={`doc-icon ${iconClass(activeTab)}`}><Icon name={iconFor(activeTab)} /></div>
                    <div className="doc-heading">
                      <h1>{basename(activeTab)}</h1>
                      <div className="doc-meta">
                        <span>{activeTab}</span><span className="dot">·</span>
                        <span>{formatBytes(files.find((file) => file.rel_path === activeTab)?.size)}</span><span className="dot">·</span>
                        <span>{FILE_TYPE_LABEL[kind]}</span>
                      </div>
                    </div>
                    <div className="doc-actions">
                      <button className="btn-ghost" type="button" onClick={() => {
                        setMode('file');
                        composerRef.current?.focus();
                      }}>
                        <Icon name="sparkles" />问全文
                      </button>
                    </div>
                  </div>
                  {kind === 'md' && (
                    <article className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(activeData.content || '') }} />
                  )}
                  {kind === 'pdf' && (
                    <div dangerouslySetInnerHTML={{ __html: renderPdf(activeData.pages || [], activeData.locator) }} />
                  )}
                  {kind === 'doc' && (
                    <div className="sn-note">
                      旧版 Word：仅提取纯文本，版式、图片和分页不保留。
                    </div>
                  )}
                  {kind === 'docx' && (
                    <>
                      {activeData.status === 'partial' && (
                        <div className="sn-note sn-bad">
                          文档部分内容未索引：{(activeData.warnings || []).join('；') || '见解析警告'}
                        </div>
                      )}
                      <div className="docx-preview" dangerouslySetInnerHTML={{
                        __html: renderDocx((activeData.blocks || []) as DocxBlock[], activeData.locator),
                      }} />
                    </>
                  )}
                  {kind === 'pptx' && activeData.slides?.length ? (
                    <>
                      {activeData.status === 'partial' && (
                        <div className="sn-note sn-bad">
                          演示文稿部分内容未提取：{(activeData.warnings || []).join('；') || '见解析警告'}
                        </div>
                      )}
                      <div className="pptx-preview" dangerouslySetInnerHTML={{
                        __html: renderPptx(
                          activeData.slides as PptxSlide[],
                          activeData.locator,
                          activeTab ? (pptxSlideByFile[activeTab] ?? 0) : 0,
                        ),
                      }} />
                    </>
                  ) : kind === 'table' && activeData.worksheets?.length ? (
                    <>
                      {activeData.status === 'partial' && (
                        <div className="sn-note sn-bad">
                          工作簿部分内容未索引：{(activeData.warnings || []).join('；') || '见解析警告'}
                        </div>
                      )}
                      <div className="xlsx-preview" dangerouslySetInnerHTML={{
                        __html: renderXlsx(
                          activeData.worksheets as XlsxSheet[],
                          activeData.locator,
                          activeTab ? (xlsxSheetByFile[activeTab] ?? 0) : 0,
                        ),
                      }} />
                    </>
                  ) : kind === 'table' && (
                    <div dangerouslySetInnerHTML={{ __html: renderTable(activeData.content || '', activeTab.endsWith('.tsv') ? 'tsv' : 'csv') }} />
                  )}
                  {(kind === 'code' || kind === 'text' || kind === 'doc') && (
                    <div dangerouslySetInnerHTML={{ __html: renderLineRows(activeData.content || '', activeData.locator, kind) }} />
                  )}
                </>
              )}
            </div>
            </section>
            <div className={`sn-capsule-dock${assistantExpanded && !root && !activeTab ? ' is-chat-stage' : ''}${assistantExpanded && !root && !activeTab && messages.length === 0 && aiView === 'chat' ? ' is-home' : ''}${assistantExpanded ? ' assistant-expanded' : ' assistant-collapsed'}`}>
              {!assistantExpanded && (
                <div className="sn-assistant-launcher" aria-label="AI 能力入口">
                  <button className="sn-assistant-launch" type="button" onClick={() => setAssistantExpanded(true)} title="展开 AI 助手（Ctrl+J）">
                    <Icon name="sparkles" /><span>问星晚</span><kbd>Ctrl J</kbd>
                  </button>
                  <button className="sn-assistant-history" type="button" onClick={() => setDrawerOpen(true)} title="历史记录"><Icon name="history" /></button>
                </div>
              )}
              <aside className={`chat-panel sn-capsule${busy ? ' is-running' : ''}${(aiView === 'edit' || aiView === 'agent' || aiView === 'agent-task') && activeEditor ? ' edit-view' : ''}${aiView === 'agent-task' ? ' agent-task-view' : ''}`}>
                          <header className="chat-head">
                            <div className="chat-title">
                              <span className="ai-avatar"><Icon name="logo" /></span>
                              <div>
                                <strong>AI 助手</strong>
                                <small>
                                  {mode === 'chat' ? '普通对话' : mode === 'file' && activeTab
                                    ? `基于 ${basename(activeTab)}`
                                    : project ? `项目检索 · ${project.name}` : '选择项目范围检索'}
                                </small>
                              </div>
                            </div>
                            <div className="chat-head-actions">
                              <button className="model-pill" id="modelPill" type="button" onClick={openModelMenu}>
                                <Icon name="sparkles" />
                                <span>{provider === 'mock' ? 'Mock（离线）' : model}</span>
                                <Icon name="chevron-down" className="chev" />
                              </button>
                              {activeEditor && (
                                <>
                                  <button
                                    className={`btn-ghost sm ${aiView === 'edit' ? 'active' : ''}`}
                                    type="button"
                                    onClick={() => setAiView((prev) => (prev === 'edit' ? 'chat' : 'edit'))}
                                  >
                                    修改
                                  </button>
                                  <button
                                    className={`btn-ghost sm ${aiView === 'agent' ? 'active' : ''}`}
                                    type="button"
                                    title="通过 Agent 工具链 Apply / Verify / Save，两次独立授权"
                                    onClick={() => setAiView((prev) => (prev === 'agent' ? 'chat' : 'agent'))}
                                  >
                                    Agent 编辑
                                  </button>
                                </>
                              )}
                              <button
                                className={`btn-ghost sm ${aiView === 'agent-task' ? 'active' : ''}`}
                                type="button"
                                title="通过生产 AgentRuntime 执行项目任务，优先使用 Experience 与已授权工具"
                                onClick={() => setAiView((prev) => (prev === 'agent-task' ? 'chat' : 'agent-task'))}
                              >
                                Agent 任务
                              </button>
                              <button className="icon-btn" type="button" title="收起 AI 助手（Ctrl+J）" onClick={() => setAssistantExpanded(false)}><Icon name="chevron-down" /></button>
                              <button className="icon-btn" type="button" title="最近会话" onClick={() => setDrawerOpen(true)}><Icon name="history" /></button>
                              <button className="icon-btn" type="button" title="新会话" onClick={newChat}><Icon name="plus" /></button>
                            </div>
                          </header>
              
                          <div className="context-chips">
                            {project && <span className="chip project"><Icon name="layers" /><span>{project.name}</span></span>}
                            {mode === 'chat'
                              ? <span className="chip"><Icon name="message-circle" /><span>普通对话</span></span>
                              : mode === 'file' && activeTab
                                ? <span className="chip file"><Icon name={iconFor(activeTab)} className={iconClass(activeTab)} /><span>{basename(activeTab)}</span></span>
                                : <span className="chip"><Icon name="search" /><span>项目范围</span></span>}
                            {editorSelection && activeTab && (
                              <span className="chip selection"><Icon name="align" /><span>编辑器选区 {editorSelection.text.length} 字 · {editorSelection.locator}</span></span>
                            )}
                            {editorSelection && activeEditor?.version && (
                              <span className="chip">v{activeEditor.version.versionNumber}</span>
                            )}
                            {pendingQuote && (
                              <span className="chip selection"><Icon name="align" /><span>选中 {pendingQuote.text.length} 字</span></span>
                            )}
                          </div>
              
                          <div className="sn-action-bar">
                            <div className="sn-action-bar-left">
                              <span className="sn-action-dot" />
                              <span>{busy ? '正在生成回答' : indexJob?.state === 'running' ? '后台索引任务执行中' : '工作台就绪'}</span>
                            </div>
                            <div className="sn-action-bar-right">
                              <button className="sn-v1-pill" type="button" onClick={() => setDrawerOpen(true)}>任务详情</button>
                            </div>
                          </div>
              
                          {aiView === 'agent' && activeEditor && (
                            <AgentEditPanel
                              root={root}
                              file={activeTab!}
                              provider={provider}
                              profileId={profileId}
                              model={model}
                              onSaved={() => { if (activeTab) void loadEditor(activeTab, true); }}
                              onBack={() => setAiView('chat')}
                            />
                          )}
                          {aiView === 'agent-task' && (
                            <AgentTaskPanel
                              root={root}
                              fileContext={mode === 'file' ? activeTab : null}
                              provider={provider}
                              profileId={profileId}
                              model={model}
                              onBack={() => setAiView('chat')}
                            />
                          )}
                          {aiView === 'edit' && activeEditor && (
                            <EditReviewPanel
                              file={activeTab}
                              hasEditor={Boolean(activeEditor)}
                              editorDirty={Boolean(activeEditor.dirty)}
                              version={activeEditor.version}
                              selection={editorSelection}
                              instruction={editInstruction}
                              setInstruction={setEditInstruction}
                              proposal={editProposal}
                              transaction={editTransaction}
                              busy={editBusy}
                              error={editError}
                              cloudConfirm={editCloudConfirm}
                              onGenerate={() => void generateEditProposal()}
                              onGenerateConfirmed={() => void generateEditProposal(true)}
                              onCancelCloudConfirm={() => setEditCloudConfirm(false)}
                              onReview={(decisions) => void reviewEditProposal(decisions)}
                              onApply={() => void applyEditProposal()}
                              onVerify={() => void verifyEditTransaction()}
                              onSave={() => void saveEditTransaction()}
                              onClear={() => { setEditProposal(null); setEditTransaction(null); setEditError(''); setEditCloudConfirm(false); }}
                              onBack={() => setAiView('chat')}
                            />
                          )}
                          <div className="messages" id="messages" ref={messagesRef} onClick={(event) => {
                            const target = event.target as HTMLElement;
                            const cite = target.closest('.cite[data-file]') as HTMLElement | null;
                            if (cite) {
                              openFile(cite.dataset.file!, cite.dataset.locator || '');
                              return;
                            }
                            const suggestion = target.closest('[data-suggestion]') as HTMLElement | null;
                            if (suggestion) {
                              const message = messages.find((item) => item.id === suggestion.dataset.msgId);
                              const keywords = message?.result?.searched?.keywords || [];
                              if (suggestion.dataset.suggestion === 'keywords') {
                                setComposer(keywords.join(' '));
                                composerRef.current?.focus();
                              } else if (suggestion.dataset.suggestion === 'project-scope') {
                                setMode('auto');
                                composerRef.current?.focus();
                              } else if (suggestion.dataset.suggestion === 'reindex') {
                                void startIndex();
                              }
                              return;
                            }
                            const action = target.closest('[data-msg-action], [data-action]') as HTMLElement | null;
                            if (!action) return;
                            const kind = action.dataset.msgAction || action.dataset.action;
                            if (kind === 'trace') void openTrace(action.dataset.run!);
                            if (kind === 'remember') {
                              const message = messages.find((item) => item.id === action.dataset.msgId);
                              if (message?.result?.answer) {
                                openMemoryDialog(message.result.answer.slice(0, 1500), 'outcome', {
                                  runId: message.result.runId,
                                  chunkId: message.result.citations?.[0]?.chunkId,
                                  chunkIds: message.result.citations?.map((citation: any) => citation.chunkId).filter(Boolean).slice(0, 6),
                                });
                              }
                            }
                            if (kind === 'open-memory') openMemoryDialog();
                            if (kind === 'copy') {
                              const message = messages.find((item) => item.id === action.dataset.msgId);
                              if (message?.result?.answer) {
                                navigator.clipboard.writeText(message.result.answer).then(() => pushToast('回答已复制。'));
                              }
                            }
                          }}>
                            {messages.length === 0
                              ? <div className="empty-chat"><Icon name="logo" /><div>开始一段新对话</div></div>
                              : messages.map(renderMessage)}
                          </div>
              
                          <div className="composer-wrap">
                            <div className="composer">
                              <textarea
                                id="composerInput"
                                ref={composerRef}
                                rows={1}
                                value={composer}
                                placeholder={mode === 'chat' ? '像平常聊天一样提问…' : mode === 'file' && activeTab
                                  ? `针对 ${basename(activeTab)} 提问…` : '在当前项目资料中检索…'}
                                spellCheck={false}
                                onChange={(event) => setComposer(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' && !event.shiftKey) {
                                    event.preventDefault();
                                    submitComposer();
                                  }
                                }}
                              />
                              <div className="composer-bar">
                                <div className="composer-left">
                                  <button className="icon-btn sm" type="button" title="附件（M1）" onClick={() => pushToast('附件将在 M1 开放', '', 'warn')}><Icon name="paperclip" /></button>
                                  <button
                                    className="mode-pill"
                                    type="button"
                                    onClick={() => setMode((prev) => (
                                      prev === 'chat' ? 'auto' : prev === 'auto' ? (activeTab ? 'file' : 'chat') : 'chat'
                                    ))}
                                  >
                                    <span>{mode === 'chat' ? '聊天' : mode === 'file' ? '文件' : '项目'}</span>
                                    <Icon name="chevron-down" className="chev" />
                                  </button>
                                </div>
                                <div className="composer-right">
                                  <span className="token-hint">证据优先</span>
                                  <button className="send-btn" id="sendBtn" type="button" onClick={submitComposer} disabled={!busy && !composer.trim() && !pendingQuote && !(editorSelection && activeTab && activeEditor)} title={busy ? '停止生成' : '发送'}>
                                    <Icon name={busy ? 'x' : 'arrow-up'} />
                                  </button>
                                </div>
                              </div>
                            </div>
                            <div className="composer-hint">
                              <span>Enter 发送 · Shift+Enter 换行</span>
                              <span className="privacy-hint"><Icon name="lock" /> 本地优先</span>
                            </div>
                          </div>
                        </aside>
            </div>
          </main>

          
        </div>

        <footer className="statusbar">
          <div className="status-left">
            <button className="status-item" type="button" onClick={() => setDrawerOpen(true)}>
              <span className={`status-dot ${indexJob?.state === 'running' ? 'busy' : counts.files ? 'ok' : ''}`} />
              <span id="statusIndex">
                {indexJob?.state === 'running'
                  ? `索引中 · ${indexJob.progress?.index || 0}/${indexJob.progress?.total || 0}`
                  : counts.files ? `索引就绪 · ${counts.files} 文件 · ${counts.chunks} 片段` : '暂无项目'}
              </span>
            </button>
            <span className="status-sep" />
            <span className="status-item"><Icon name="tasks" /><span>{indexJob?.state === 'running' ? '1 个任务运行中' : '队列空闲'}</span></span>
            <span className="status-sep" />
            <span className="status-item muted"><Icon name="lock" /> 数据不出本机</span>
          </div>
          <div className="status-right">
            <button className="status-item" type="button" onClick={openModelMenu}>
              <Icon name="cpu" />
              <span id="statusModel">{provider === 'mock' ? 'Mock（离线）' : model}</span>
            </button>
            <span className="status-sep" />
            <span className="status-item muted">v0.1.0-react</span>
          </div>
        </footer>
      </div>

      {selection && (
        <div
          id="selectionToolbar"
          className="selection-toolbar show"
          style={{
            left: Math.max(8, selection.rect.left + selection.rect.width / 2 - 160),
            top: Math.max(8, selection.rect.top - 72),
          }}
        >
          <div className="st-selection"><span>已选 {selection.text.length} 字</span><span className="st-locator">{selection.locator ? `${selection.file}:${selection.locator}` : selection.file}</span></div>
          <div className="st-actions">
            <button className="st-primary" type="button" data-sel="ask" onClick={() => {
              setPendingQuote({
                text: selection.text,
                file: selection.file,
                locator: selection.locator,
                hash: selection.hash,
                mtime: selection.mtime,
                size: selection.size,
              });
              setSelection(null);
              setAssistantExpanded(true);
              window.setTimeout(() => composerRef.current?.focus(), 0);
            }}><Icon name="sparkles" />问 AI</button>
            <button type="button" data-sel="explain" onClick={() => {
              const quote = {
                text: selection.text,
                file: selection.file,
                locator: selection.locator,
                hash: selection.hash,
                mtime: selection.mtime,
                size: selection.size,
              };
              setSelection(null);
              setAssistantExpanded(true);
              void send('请解释这段内容。', quote);
            }}><Icon name="bulb" />解释</button>
            <button type="button" data-sel="translate" onClick={() => {
              const quote = {
                text: selection.text,
                file: selection.file,
                locator: selection.locator,
                hash: selection.hash,
                mtime: selection.mtime,
                size: selection.size,
              };
              setSelection(null);
              setAssistantExpanded(true);
              void send('请翻译这段内容。', quote);
            }}><Icon name="translate" />翻译</button>
            <button type="button" data-sel="summarize" onClick={() => {
              const quote = {
                text: selection.text,
                file: selection.file,
                locator: selection.locator,
                hash: selection.hash,
                mtime: selection.mtime,
                size: selection.size,
              };
              setSelection(null);
              setAssistantExpanded(true);
              void send('请总结这段内容的要点。', quote);
            }}><Icon name="align" />总结</button>
          </div>
        </div>
      )}

      <div className={`drawer${drawerOpen ? ' open' : ''}`} id="taskDrawer" aria-hidden={!drawerOpen}>
        <div className="drawer-grip" />
        <header className="drawer-head">
          <div className="drawer-title"><Icon name="tasks" /><strong>任务队列 · 最近会话</strong><span className="count-chip">{indexJob?.state === 'running' ? 1 : 0}</span></div>
          <div className="drawer-summary">
            <span className="summary-chip">{counts.files} 文件</span>
            <span className="summary-chip">{counts.chunks} 片段</span>
          </div>
          <div className="drawer-actions">
            <button className="btn-ghost" type="button" onClick={() => (indexJob?.state === 'running' ? cancelIndex() : startIndex())}>
              <Icon name="refresh" />{indexJob?.state === 'running' ? '取消索引' : '更新索引'}
            </button>
            <button className="icon-btn" type="button" onClick={() => setDrawerOpen(false)}><Icon name="chevron-down" /></button>
          </div>
        </header>
        <div className="job-list">
          <div className="sn-job-list">
            <div className="sn-drawer-section">索引任务</div>
            <div className="sn-queue-card">
              <div className="sn-queue-head">
                <span className={`status-dot ${indexJob?.state === 'running' ? 'busy' : indexJob?.state === 'error' ? 'warn' : 'ok'}`} />
                <strong>{indexJob?.state === 'running' ? '索引中' : indexJob?.state === 'done' ? '已完成' : indexJob?.state || '空闲'}</strong>
                {indexJob?.stats && <span className="sn-run-meta">{indexJob.stats.files} 文件 / {indexJob.stats.chunks} 片段</span>}
              </div>
              {indexJob?.verification && (
                <details className="sn-verification">
                  <summary>
                    验收 · {indexJob.verification.passed ? '通过' : '未通过'}
                    {indexJob.verification.kind ? ` · ${indexJob.verification.kind}` : ''}
                  </summary>
                  {(indexJob.verification.checks || []).map((check: NonNullable<JobVerification['checks']>[number]) => (
                    <div className={`sn-check ${check.passed ? 'ok' : 'bad'}`} key={check.name}>
                      <span>{check.passed ? '✓' : '✗'}</span>
                      <strong>{check.name}</strong>
                      {check.detail && <span>{check.detail}</span>}
                    </div>
                  ))}
                </details>
              )}
            </div>
            <div className="sn-drawer-section">后台任务</div>
            <div className="sn-job-rows">
              {jobs.length === 0 && <div className="empty-small">队列为空</div>}
              {jobs.slice(0, 12).map((job) => (
                <div className="sn-job-row" key={job.id}>
                  <div className="sn-job-main">
                    <strong>{job.kind}</strong>
                    <span>{job.lane} · {job.status} · 尝试 {job.attempts}</span>
                    {job.error && <em className="sn-bad">{job.error}</em>}
                  </div>
                  <div className="sn-job-actions">
                    {job.status === 'queued' && <button className="mini-btn" type="button" onClick={() => jobAction('pause', job.id)}>暂停</button>}
                    {job.status === 'paused' && <button className="mini-btn" type="button" onClick={() => jobAction('resume', job.id)}>继续</button>}
                    {['error', 'cancelled', 'interrupted'].includes(job.status) && <button className="mini-btn" type="button" onClick={() => jobAction('retry', job.id)}>重试</button>}
                    {!['done', 'cancelled'].includes(job.status) && <button className="mini-btn" type="button" onClick={() => jobAction('cancel', job.id)}>取消</button>}
                  </div>
                </div>
              ))}
            </div>
            <div className="sn-drawer-section">最近会话</div>
            {runs.length === 0
              ? <div className="empty-small">还没有提问记录</div>
              : runs.map((run: RunRow) => (
                <button className="sn-run-row" type="button" key={run.id} onClick={() => { setDrawerOpen(false); void openTrace(run.id); }}>
                  <span className="sn-run-q">{run.question}</span>
                  <span className="sn-run-meta">{formatTime(run.started_at)}</span>
                  <span className={`sn-run-state ${run.status}`}>{run.status}</span>
                </button>
              ))}
          </div>
        </div>
      </div>

      {pendingQuote && (
        <div id="pendingQuote">
          <div className="pending-quote">
            <div className="pq-main">
              <div className="pq-head">
                <Icon name="file-text" />
                <span>{pendingQuote.file}</span>
                {pendingQuote.locator && <span>·</span>}
                {pendingQuote.locator && <span>{pendingQuote.locator}</span>}
              </div>
              <div className="pq-text">{pendingQuote.text}</div>
            </div>
            <button className="icon-btn sm" type="button" onClick={() => setPendingQuote(null)} title="移除"><Icon name="x" /></button>
          </div>
        </div>
      )}

      {paletteOpen ? (
        <div className="palette-backdrop open" id="paletteBackdrop" onClick={(event) => { if (event.target === event.currentTarget) setPaletteOpen(false); }}>
          <div className="palette" role="dialog">
            <div className="palette-search">
              <Icon name="search" />
              <input
                id="paletteInput"
                ref={paletteInputRef}
                value={paletteQuery}
                placeholder="输入文件名、正文或命令…"
                spellCheck={false}
                onChange={(event) => { setPaletteQuery(event.target.value); setPaletteIndex(0); }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setPaletteIndex((prev) => Math.min(prev + 1, paletteItems.length - 1));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setPaletteIndex((prev) => Math.max(0, prev - 1));
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    runPaletteItem(paletteItems[paletteIndex]);
                  } else if (event.key === 'Escape') {
                    setPaletteOpen(false);
                  }
                }}
              />
              <kbd>Esc</kbd>
            </div>
            <div className="palette-results">
              {paletteItems.length === 0 && <div className="palette-empty">没有匹配项</div>}
              {(['command', 'content', 'file'] as const).map((type) => {
                const items = paletteItems.filter((item) => item.type === type);
                if (!items.length) return null;
                const label = type === 'command' ? '命令' : type === 'content' ? '内容' : '文件';
                return (
                  <div key={type}>
                    <div className="palette-group">{label}</div>
                    {items.map((item) => {
                      const index = paletteItems.indexOf(item);
                      const iconName = item.type === 'file'
                        ? iconFor(item.rel)
                        : item.type === 'content' ? 'search' : item.icon;
                      return (
                        <button
                          className={`palette-item${index === paletteIndex ? ' selected' : ''}`}
                          type="button"
                          key={`${type}-${index}`}
                          data-kind={item.type}
                          onMouseEnter={() => setPaletteIndex(index)}
                          onClick={() => runPaletteItem(item)}
                        >
                          <span className="pi-icon"><Icon name={iconName} /></span>
                          <span className="pi-main">
                            <span className="pi-title">{item.title}</span>
                            <span className="pi-desc">{item.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            <div className="palette-foot">
              <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
              <span><kbd>↵</kbd> 执行</span>
              <span><kbd>Esc</kbd> 关闭</span>
              <span className="palette-brand"><Icon name="logo" /> StarNight</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="palette-backdrop" id="paletteBackdrop" />
      )}

      <WorldDialog
        open={worldOpen}
        onClose={() => setWorldOpen(false)}
        root={root}
      />

      <EnvironmentDialog
        open={envOpen}
        onClose={() => setEnvOpen(false)}
        root={root}
      />

      <TodoDialog
        open={todoOpen}
        onClose={() => setTodoOpen(false)}
        todos={todos}
        reminders={reminders}
        due={dueReminders}
        hint={todoHint}
        onRefresh={() => loadTodos({ notify: false })}
        onAction={todoAction}
        onOpenTaskSource={(taskId) => {
          setTodoOpen(false);
          openTaskHistory(taskId);
        }}
      />

      <EvolutionDialog
        open={evolutionOpen}
        onClose={() => setEvolutionOpen(false)}
        proposals={proposals}
        hint={evolutionHint}
        onRefresh={loadEvolution}
        onAction={evolutionAction}
        onPropose={proposeEvolution}
      />

      <DockingDialog
        open={dockOpen}
        onClose={() => setDockOpen(false)}
        docks={docks}
        hint={dockHint}
        result={dockResult}
        onRefresh={loadDocks}
        onAction={dockAction}
        onRegister={registerDock}
        onInvoke={invokeDock}
      />

      <TaskPlanDialog
        open={taskPlanOpen}
        root={root}
        seed={taskPlanSeed}
        onClose={() => {
          setTaskPlanOpen(false);
          setWorkbenchRefresh((value) => value + 1);
        }}
        onOpenFile={(file, locator) => openFile(file, locator)}
        onOpenHistory={openTaskHistory}
      />

      <TaskHistoryDialog
        open={taskHistoryOpen}
        root={root}
        initialTaskId={taskHistoryTaskId}
        onClose={() => {
          setTaskHistoryOpen(false);
          setWorkbenchRefresh((value) => value + 1);
        }}
        onOpenFile={(file, locator) => openFile(file, locator)}
        onOpenTrace={(runId) => { setTaskHistoryOpen(false); void openTrace(runId); }}
        onCreateTodo={createTaskTodo}
        onProposeChange={(goal, targetFile) => {
          setTaskHistoryOpen(false);
          setWorkbenchRefresh((value) => value + 1);
          openChangeProposalDialog({ goal, targetFile });
        }}
      />

      <ChangeProposalDialog
        open={changeProposalOpen}
        root={root}
        initialGoal={changeProposalSeed.goal}
        initialTargetFile={changeProposalSeed.targetFile}
        onClose={() => setChangeProposalOpen(false)}
        pushToast={pushToast}
      />

      <dialog className="sn-dialog" id="settingsDialog" aria-label="设置" ref={settingsDialogRef} onClose={() => setSettingsOpen(false)}>
        <div className="sn-dialog-head">
          <strong>设置</strong>
          <button className="icon-btn" type="button" onClick={() => setSettingsOpen(false)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body">
          <label className="field">
            <span>模型来源</span>
            <select
              className="input"
              id="settingsProvider"
              value={settingsProfileId}
              onChange={(event) => {
                const next = event.target.value;
                setSettingsProfileId(next);
                const chosen = profiles.find((item) => item.id === next);
                if (chosen) {
                  setSettingsProvider(chosen.provider);
                  setSettingsModel(chosen.model);
                  if (chosen.provider === 'deepseek' && !chosen.configured) {
                    setProfileForm({
                      id: '',
                      name: 'DeepSeek',
                      provider: 'deepseek',
                      model: chosen.model || 'deepseek-chat',
                      baseUrl: chosen.baseUrl || 'https://api.deepseek.com',
                      apiKey: '',
                      authToken: '',
                    });
                    setSettingsModelHint('在下方填入 DeepSeek API Key 并保存，然后选择保存后的来源。');
                  }
                }
              }}
            >
              {profiles.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name} · {item.provider} · {item.model}
                  {item.configured ? '' : '（未配置）'}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>模型</span>
            <input
              className="input"
              id="settingsModel"
              value={settingsModel}
              disabled={settingsProvider === 'mock'}
              onChange={(event) => setSettingsModel(event.target.value)}
            />
          </label>
          <div className="sn-model-row">
            <button className="btn-ghost sm" type="button" onClick={async () => {
              setSettingsModelHint('检测中…');
              try {
                const data = await api<{ models: string[] }>('/api/models');
                setSettingsModelHint(data.models.length ? `找到 ${data.models.length} 个：${data.models.join('、')}` : '未连接 Ollama');
              } catch {
                setSettingsModelHint('未连接 Ollama');
              }
            }}>
              <Icon name="refresh" />检测本地模型
            </button>
            <span className="help-text">{settingsModelHint}</span>
          </div>
          <p className="help-text">
            云端密钥只从服务端环境变量读取（<code>ANTHROPIC_API_KEY</code> /
            <code>OPENAI_API_KEY</code> / <code>OPENAI_BASE_URL</code> /
            <code>DEEPSEEK_API_KEY</code>），不会写入浏览器或项目数据库。
          </p>
          <div className="sn-ownership-box">
            <div className="sn-provider-title">所有权与交接</div>
            {ownershipInfo?.lease ? (
              <>
                <div className="sn-ownership-row">
                  <span className={`sn-own-dot ${ownershipInfo.lease.status}`} />
                  <strong>{ownershipInfo.lease.ownerDeviceId}</strong>
                  <span>{ownershipInfo.lease.status}</span>
                  <span>fencing {ownershipInfo.lease.fencingToken}</span>
                </div>
                <p className="help-text">
                  {ownershipInfo.lease.status === 'frozen'
                    ? '源设备已冻结：交接完成前不能继续写入；目标设备凭 ticket 接受后才成为唯一所有者。'
                    : '同一时间只有一个活跃所有者。离线交接不是强一致；其他设备只能只读或等待交接。'}
                  {ownershipInfo.lease.expiresAt
                    ? ` 租约到期：${new Date(ownershipInfo.lease.expiresAt).toLocaleString()}。`
                    : ''}
                </p>
              </>
            ) : (
              <p className="help-text">
                当前项目尚未声明所有者；不会假装多设备强一致。需要交接时再建立 lease。
              </p>
            )}
          </div>
          <div className="sn-lan-box">
            <div className="sn-provider-title">局域网直连</div>
            {lanInfo?.enabled ? (
              <>
                <div className="help-text">只开放 <code>/api/sync/*</code>，必须带令牌；不开公网。</div>
                {lanInfo.urls?.length ? lanInfo.urls.map((url: string) => (
                  <code className="sn-lan-url" key={url}>{url}</code>
                )) : <div className="empty-small">未发现局域网 IPv4 地址。</div>}
                <div className="sn-lan-token">
                  <input className="input" readOnly type={lanVisible ? 'text' : 'password'}
                    value={lanInfo.token || ''} />
                  <button className="mini-btn" type="button" onClick={() => setLanVisible((prev) => !prev)}>
                    {lanVisible ? '隐藏' : '显示'}
                  </button>
                  <button className="mini-btn" type="button" onClick={() => {
                    void navigator.clipboard?.writeText(lanInfo.token || '');
                    pushToast('已复制局域网令牌', '只发给你信任的设备。', 'success');
                  }}>复制令牌</button>
                </div>
              </>
            ) : (
              <p className="help-text">
                {lanInfo?.hint || '未启用。用 STARTNIGHT_LAN=1 或 npm run start:lan 启动。'}
              </p>
            )}
          </div>
          <div className="sn-provider-manager">
            <div className="sn-provider-title">
              Provider 配置
              {!providersInitialized && <span className="sn-badge-warn">首次配置</span>}
            </div>
            <div className="sn-provider-list">
              {profiles.map((item) => (
                <div className={`sn-provider-row${item.id === settingsProfileId ? ' active' : ''}`} key={item.id}>
                  <button className="sn-provider-pick" type="button" onClick={() => {
                    setSettingsProfileId(item.id);
                    setSettingsProvider(item.provider);
                    setSettingsModel(item.model);
                  }}>
                    <strong>{item.name}</strong>
                    <span>{item.provider} · {item.model}{item.baseUrl ? ` · ${item.baseUrl}` : ''}</span>
                    {item.hasKey && <em>{item.keyMasked}</em>}
                    {item.keyError && <em className="sn-bad">密钥无法解密，请重新填写</em>}
                  </button>
                  {!item.builtin && (
                    <>
                      <button className="mini-btn" type="button" title="编辑" onClick={() => setProfileForm({
                        id: item.id,
                        name: item.name,
                        provider: item.provider,
                        model: item.model,
                        baseUrl: item.baseUrl || '',
                        apiKey: '',
                        authToken: '',
                      })}>编辑</button>
                      <button className="mini-btn" type="button" title="设为默认" onClick={() => makeDefaultProfile(item.id)}>
                        {item.id === defaultProfileId ? '默认' : '设默认'}
                      </button>
                      <button className="mini-btn" type="button" title="删除" onClick={() => removeProviderProfile(item.id)}>删除</button>
                    </>
                  )}
                  {item.builtin && <span className="sn-provider-builtin">内置</span>}
                </div>
              ))}
            </div>
            <div className="sn-provider-form">
              <input className="input" placeholder="名称，例如 DeepSeek 生产" value={profileForm.name}
                onChange={(event) => setProfileForm((prev) => ({ ...prev, name: event.target.value }))} />
              <select className="input" value={profileForm.provider}
                onChange={(event) => {
                  const next = event.target.value;
                  setProfileForm((prev) => ({
                    ...prev,
                    provider: next,
                    model: next === 'deepseek' ? 'deepseek-chat'
                      : next === 'anthropic' ? 'claude-opus-5-5'
                        : next === 'openai' ? 'gpt-4o-mini'
                          : next === 'mock' ? 'mock' : 'qwen3:30b-a3b',
                  }));
                }}>
                <option value="deepseek">DeepSeek（OpenAI 兼容）</option>
                <option value="anthropic">Anthropic / 兼容端点</option>
                <option value="openai">OpenAI 兼容</option>
                <option value="ollama">Ollama</option>
                <option value="mock">Mock</option>
              </select>
              <input className="input" placeholder="模型，例如 deepseek-chat" value={profileForm.model}
                onChange={(event) => setProfileForm((prev) => ({ ...prev, model: event.target.value }))} />
              <input className="input" placeholder="Base URL（可选）" value={profileForm.baseUrl}
                onChange={(event) => setProfileForm((prev) => ({ ...prev, baseUrl: event.target.value }))} />
              <input className="input" type="password" placeholder="API Key（只存本机）" value={profileForm.apiKey}
                onChange={(event) => setProfileForm((prev) => ({ ...prev, apiKey: event.target.value }))} />
              <input className="input" type="password" placeholder="Auth Token（兼容端点可选）" value={profileForm.authToken}
                onChange={(event) => setProfileForm((prev) => ({ ...prev, authToken: event.target.value }))} />
              <button className="btn-primary sm" type="button" onClick={saveProviderProfile}>
                <Icon name="plus" />保存 Provider
              </button>
              <span className="help-text">{profileHint}</span>
            </div>
            <p className="help-text">
              配置保存在本机 <code>~/.startnight/providers.json</code>（权限 0600），
              不进入项目数据库、导出包或同步；环境变量仍可作为兜底。
            </p>
          </div>
          <div className="sn-settings-facts">
            <div>项目：<code>{project?.root || '未打开'}</code></div>
            <div>索引：<code>{counts.files} 文件 / {counts.chunks} 片段</code></div>
            <div>数据库：<code>{project?.dbPath || '.startnight/startnight.db'}</code></div>
            <div>运行环境：<code>{settingsEnv}</code></div>
            <div>说明：索引与会话只写入项目下的 <code>.startnight/</code>；默认只读。</div>
          </div>
          <div className="sn-tools-facts">
            <div className="sn-tools-title">工具边界（ToolGateway · M0-A）</div>
            {settingsTools.map((tool) => (
              <div className="sn-tool-row" key={tool.name}>
                <code>{tool.name}</code>
                <span className={`sn-tool-policy ${tool.policy}`}>
                  {tool.policy === 'allow' ? '允许' : tool.policy === 'ask' ? '需审批' : '拒绝'}
                </span>
                <span className="sn-tool-desc">{tool.description}</span>
              </div>
            ))}
            {settingsTools.length === 0 && <div className="empty-small">打开项目后显示工具策略。</div>}
          </div>
        </div>
        <div className="sn-dialog-foot">
          <button className="btn-ghost" type="button" onClick={() => setSettingsOpen(false)}>取消</button>
          <button className="btn-primary" id="settingsSaveBtn" type="button" onClick={saveSettings}>保存</button>
        </div>
      </dialog>

      <input
        type="file"
        id="importFile"
        ref={importFileRef}
        accept=".json,application/json"
        hidden
        disabled={importBusy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void handleImportFile(file);
        }}
      />

      <dialog className="sn-dialog" id="memoryDialog" aria-label="项目记忆" ref={memoryDialogRef} onCancel={() => setMemoryOpen(false)} onClose={() => setMemoryOpen(false)}>
        <div className="sn-dialog-head">
          <strong>项目记忆</strong>
          <button className="icon-btn" type="button" onClick={() => setMemoryOpen(false)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body">
          <label className="field">
            <span>记住一条项目结论（用户显式写入）</span>
            <textarea
              className="input sn-memory-input"
              id="memoryContent"
              rows={3}
              value={memoryContent}
              onChange={(event) => setMemoryContent(event.target.value)}
              placeholder="例如：支付回调统一用 HMAC-SHA256，签名头是 X-Signature。"
            />
          </label>
          <div className="sn-model-row">
            <select className="input sn-memory-type" id="memoryType" value={memoryType} onChange={(event) => setMemoryType(event.target.value)}>
              <option value="decision">决策</option>
              <option value="fact">事实</option>
              <option value="preference">偏好</option>
              <option value="glossary">术语</option>
              <option value="outcome">任务结果</option>
            </select>
            <select className="input sn-memory-type" id="memoryEvidenceStatus" value={memoryEvidenceStatus} onChange={(event) => setMemoryEvidenceStatus(event.target.value)}>
              <option value="verified" disabled>已验证（需证据核验）</option>
              <option value="inferred">推断</option>
              <option value="uncertain">不确定</option>
            </select>
            <button className="btn-primary sm" id="memorySaveBtn" type="button" onClick={saveMemory}>保存并启用</button>
            <span className="help-text" id="memoryHint">{memoryHint}</span>
          </div>
          {memorySource && (
            <p className="help-text" id="memorySource">
              候选来源：Run {memorySource.runId || '未知'}
              {memorySource.chunkId ? ` · Chunk ${memorySource.chunkId}` : ''}
            </p>
          )}
          <div className="sn-memory-list" id="memoryList">
            {memories.length === 0
              ? <div className="empty-small">还没有记忆。保存一条后，下一次回答会优先参考它。</div>
              : memories.map((memory) => (
                <div className="sn-memory-row" key={memory.id}>
                  <div className="sn-memory-head">
                    <span className={`sn-memory-status ${memory.status}`}>{MEMORY_STATUS_LABELS[memory.status] || memory.status}</span>
                    <span className="sn-memory-type">{memory.type}</span>
                    <span className="sn-memory-type">{MEMORY_EVIDENCE_LABELS[memory.evidenceStatus] || memory.evidenceStatus || '不确定'}</span>
                    <span className="sn-run-meta">{formatTime(memory.updatedAt)}</span>
                  </div>
                  <div className="sn-memory-content">{memory.content}</div>
                  {memory.sources?.length > 0 && (
                    <div className="sn-run-meta">
                      来源：{memory.sources[0].sourceRunId || '无 Run'} · {memory.sources[0].sourceRef || memory.sources[0].sourceType}
                    </div>
                  )}
                  <div className="sn-memory-actions">
                    {memory.status === 'proposed' && (
                      <>
                        <button className="mini-btn" type="button" title="启用" onClick={() => memoryAction('activate', memory.id)}><Icon name="check" /></button>
                        <button className="mini-btn" type="button" title="忽略" onClick={() => memoryAction('reject', memory.id)}><Icon name="x" /></button>
                      </>
                    )}
                    {memory.status === 'active' && (
                      <button className="mini-btn" type="button" title="归档" onClick={() => memoryAction('forget', memory.id)}><Icon name="trash" /></button>
                    )}
                  </div>
                </div>
              ))}
          </div>
          <div className="sn-tools-note">记忆是结论，不是原文；与证据冲突时以证据为准。</div>
        </div>
        <div className="sn-dialog-foot">
          <button className="btn-ghost" type="button" onClick={() => setMemoryOpen(false)}>关闭</button>
        </div>
      </dialog>

      <dialog className="sn-dialog" id="rulesDialog" aria-label="项目规则" ref={rulesDialogRef} onCancel={() => setRulesOpen(false)} onClose={() => setRulesOpen(false)}>
        <div className="sn-dialog-head">
          <strong>项目规则 · <code>.startnight/rules.md</code></strong>
          <button className="icon-btn" type="button" onClick={() => setRulesOpen(false)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body">
          <label className="field">
            <span>给这个项目的长期约定（会注入每次问答的 System Prompt）</span>
            <textarea
              className="input sn-memory-input"
              rows={10}
              value={rulesContent}
              onChange={(event) => setRulesContent(event.target.value)}
              placeholder="例如：统一使用中文回答；支付相关结论必须引用 docs/payments.md。"
            />
          </label>
          <p className="help-text" id="rulesHint">{rulesHint}</p>
        </div>
        <div className="sn-dialog-foot">
          <button className="btn-ghost" type="button" onClick={() => setRulesOpen(false)}>取消</button>
          <button className="btn-primary" type="button" onClick={saveRules}>保存规则</button>
        </div>
      </dialog>

      <dialog className="sn-dialog" id="backupDialog" aria-label="数据库备份与恢复" ref={backupDialogRef} onCancel={() => setBackupOpen(false)} onClose={() => setBackupOpen(false)}>
        <div className="sn-dialog-head">
          <strong>数据库备份 / 恢复</strong>
          <button className="icon-btn" type="button" onClick={() => setBackupOpen(false)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body">
          <div className="sn-provider-title">创建一致快照</div>
          <label className="field">
            <span>备份目录（留空使用 ~/StartNight Backups）</span>
            <input className="input" value={backupOutput} onChange={(event) => setBackupOutput(event.target.value)}
              placeholder="例如 D:\Backups\project-2026-11-14" />
          </label>
          <div className="sn-dialog-actions">
            <button className="btn-primary" type="button" disabled={backupBusy} onClick={createBackup}>创建备份</button>
            <button className="btn-ghost" type="button" disabled={backupBusy || !backupOutput.trim()} onClick={verifyBackup}>校验此备份</button>
          </div>
          <p className="help-text">
            备份包含数据库、索引、记忆、任务、引用与规则；不包含源文件、Provider 密钥或外部个人集合源文件。
          </p>
          <div className="sn-provider-title">从备份恢复到新目录</div>
          <label className="field">
            <span>备份目录</span>
            <input className="input" value={restoreDir} onChange={(event) => setRestoreDir(event.target.value)}
              placeholder="包含 manifest.json 与 startnight.db 的目录" />
          </label>
          <label className="field">
            <span>目标项目目录（不能是当前打开的项目）</span>
            <input className="input" value={restoreTarget} onChange={(event) => setRestoreTarget(event.target.value)}
              placeholder="例如 D:\Projects\restored-project" />
          </label>
          <label className="field sn-check">
            <input type="checkbox" checked={restoreForce} onChange={(event) => setRestoreForce(event.target.checked)} />
            <span>目标已有 .startnight 时替换（旧状态保留为 .startnight.before-restore-*）</span>
          </label>
          <div className="sn-dialog-actions">
            <button className="btn-primary" type="button" disabled={restoreBusy} onClick={restoreBackup}>恢复到目标目录</button>
          </div>
          <p className="help-text" id="backupHint">{backupHint}</p>
        </div>
        <div className="sn-dialog-foot">
          <button className="btn-ghost" type="button" onClick={() => setBackupOpen(false)}>关闭</button>
        </div>
      </dialog>

      <dialog className="sn-dialog" id="rootDialog" aria-label="打开项目文件夹" ref={rootDialogRef} onCancel={() => setRootDialogOpen(false)} onClose={() => setRootDialogOpen(false)}>
        <div className="sn-dialog-head">
          <strong>打开本地项目文件夹</strong>
          <button className="icon-btn" type="button" onClick={() => setRootDialogOpen(false)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body">
          <label className="field">
            <span>文件夹绝对路径</span>
            <span className="sn-root-row">
              <input
                className="input"
                id="rootInput"
                ref={rootInputRef}
                defaultValue={root}
                placeholder="例如 D:\workspaces\my-project"
                spellCheck={false}
              />
              {desktop && (
                <button className="btn-ghost" type="button" onClick={async () => {
                  const result = await window.startnight?.chooseFolder();
                  if (result?.path) {
                    if (rootInputRef.current) rootInputRef.current.value = result.path;
                    await openRoot(result.path);
                  }
                }}>浏览…</button>
              )}
            </span>
          </label>
          <p className="help-text">
            StartNight 只读取该目录下的文本、代码与 PDF，并在 <code>.startnight/</code> 建立本地索引；
            不写项目文件、不访问外网。默认只读。
          </p>
          {recent.length > 0 && (
            <div className="sn-recent-projects" id="recentProjects">
              <div className="sn-recent-title">最近项目</div>
              {recent.map((item) => (
                <button className="sn-recent-project" type="button" key={item.root} onClick={() => openRoot(item.root)}>
                  <span className="project-avatar">{projectInitial(item.name)}</span>
                  <span className="sn-recent-main">
                    <span className="sn-recent-name">{item.name}</span>
                    <span className="sn-recent-path">{item.root}</span>
                  </span>
                  <span
                    className="sn-recent-remove"
                    title="从列表移除"
                    onClick={(event) => {
                      event.stopPropagation();
                      const next = recent.filter((entry) => entry.root !== item.root);
                      setRecent(next);
                      localStorage.setItem('startnight.recent', JSON.stringify(next));
                      void api('/api/projects/recent', {
                        method: 'POST',
                        body: JSON.stringify({ action: 'remove', root: item.root }),
                      }).catch(() => {});
                    }}
                  >
                    <Icon name="x" />
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="sn-dialog-foot">
          <button className="btn-ghost" type="button" onClick={() => setRootDialogOpen(false)}>取消</button>
          <button className="btn-primary" id="rootOpenBtn" type="button" onClick={() => openRoot(rootInputRef.current?.value || '')}>
            <Icon name="folder-open" />打开并后台索引
          </button>
        </div>
      </dialog>

      <dialog className="sn-dialog wide" id="traceDialog" aria-label="Run Trace" ref={traceDialogRef} onCancel={() => setTraceRunId(null)} onClose={() => setTraceRunId(null)}>
        <div className="sn-dialog-head">
          <strong>Run Trace</strong>
          <button className="icon-btn" type="button" onClick={() => setTraceRunId(null)}><Icon name="x" /></button>
        </div>
        <div className="sn-dialog-body" id="traceBody">
          {!trace && <div className="loading-line"><span className="spinner" />正在读取 Trace…</div>}
          {trace?.error && <div className="empty-small sn-bad">{trace.error}</div>}
          {trace && !trace.error && (
            <>
              <div className="sn-trace-summary">
                <span className="sn-trace-chip">{trace.run.status}</span>
                <span className="sn-trace-chip">{trace.run.model || ''}</span>
                {trace.executionView?.approval?.waiting && (
                  <span className="sn-trace-chip sn-bad">等待审批</span>
                )}
                {trace.agentRun && (
                  <span className="sn-trace-chip">agent {trace.agentRun.status}</span>
                )}
                {trace.agentRun?.used && (
                  <span className="sn-trace-chip">
                    steps {trace.agentRun.used.steps} · memories injected {trace.agentRun.used.memories}
                  </span>
                )}
                {trace.agentRun?.budget && (
                  <span className="sn-trace-chip">budget {trace.agentRun.budget.maxSteps}</span>
                )}
                {['error', 'interrupted'].includes(trace.run.status) && (
                  <button
                    className="btn-ghost sm"
                    type="button"
                    onClick={() => resumeTrace(trace.run.id)}
                  >
                    <Icon name="refresh" />从检查点恢复
                  </button>
                )}
              </div>
              <p className="sn-note">{trace.run.question}</p>
              {trace.steps.map((step: any) => (
                <details className="sn-trace-step" key={step.id}>
                  <summary><strong>{step.kind}</strong><span>#{step.ordinal}</span></summary>
                  <pre className="sn-trace-pre">{JSON.stringify({ input: step.input, output: step.output }, null, 2)}</pre>
                </details>
              ))}
              {trace.events?.length > 0 && (
                <details className="sn-trace-step">
                  <summary><strong>bus events</strong><span>{trace.events.length} 条</span></summary>
                  <pre className="sn-trace-pre">{JSON.stringify(trace.events, null, 2)}</pre>
                </details>
              )}
              {trace.memories?.length > 0 && (
                <details className="sn-trace-step">
                  <summary><strong>memories injected</strong><span>{trace.memories.length} 条</span></summary>
                  <pre className="sn-trace-pre">{JSON.stringify(trace.memories, null, 2)}</pre>
                </details>
              )}
            </>
          )}
        </div>
      </dialog>

      {modelMenu.open && (
        <div className="popover open" id="popover" style={{ left: modelMenu.x, top: modelMenu.y }} onClick={(event) => event.stopPropagation()}>
          <div className="pop-label">模型来源</div>
          <button className="pop-item" type="button" data-provider="ollama" onClick={() => {
            setProvider('ollama');
            setModel(PROVIDER_DEFAULTS.ollama);
            setProfileId('ollama');
            setSettingsProfileId('ollama');
            localStorage.setItem('startnight.provider', 'ollama');
            localStorage.setItem('startnight.profileId', 'ollama');
            setModelMenu({ open: false, x: 0, y: 0 });
          }}>
            <span className="pop-icon"><Icon name="cpu" /></span>
            <span className="pop-main"><span className="pop-title">Ollama · 本地</span></span>
          </button>
          <button className="pop-item" type="button" data-provider="mock" onClick={() => {
            setProvider('mock');
            setModel(PROVIDER_DEFAULTS.mock);
            setProfileId('mock');
            setSettingsProfileId('mock');
            localStorage.setItem('startnight.provider', 'mock');
            localStorage.setItem('startnight.profileId', 'mock');
            setModelMenu({ open: false, x: 0, y: 0 });
          }}>
            <span className="pop-icon"><Icon name="sparkles" /></span>
            <span className="pop-main"><span className="pop-title">Mock · 离线</span></span>
          </button>
          <div className="pop-sep" />
          <div className="pop-label">本地模型</div>
          {models.map((item) => (
            <button className="pop-item" type="button" key={item} data-model={item} onClick={() => {
              setProvider('ollama');
              setModel(item);
              localStorage.setItem('startnight.provider', 'ollama');
              localStorage.setItem('startnight.model', item);
              setModelMenu({ open: false, x: 0, y: 0 });
            }}>
              <span className="pop-icon"><Icon name="cpu" /></span>
              <span className="pop-main"><span className="pop-title">{item}</span></span>
            </button>
          ))}
        </div>
      )}

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div className="toast" key={toast.id}>
            <span className={`toast-icon ${toast.type || 'info'}`}><Icon name={toast.type === 'success' ? 'check-circle' : toast.type === 'warn' ? 'alert' : 'sparkles'} /></span>
            <div className="toast-main">
              <div className="toast-title">{toast.title}</div>
              {toast.desc && <div className="toast-desc">{toast.desc}</div>}
            </div>
            <button className="toast-close" type="button" onClick={() => setToasts((prev) => prev.filter((item) => item.id !== toast.id))}><Icon name="x" /></button>
          </div>
        ))}
      </div>
    </>
  );
}
