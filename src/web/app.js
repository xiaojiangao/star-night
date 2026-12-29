/* StartNight M0-A renderer: three-column workbench wired to the local API. */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const el = {
  projectSwitchBtn: $('#projectSwitchBtn'),
  projectSwitcher: $('#projectSwitcher'),
  projectAvatar: $('#projectAvatar'),
  projectName: $('#projectName'),
  projectPath: $('#projectPath'),
  queueBtn: $('#queueBtn'),
  queueBadge: $('#queueBadge'),
  railQueueBadge: $('#railQueueBadge'),
  themeBtn: $('#themeBtn'),
  railProjectBtn: $('#railProjectBtn'),
  railTasksBtn: $('#railTasksBtn'),
  settingsBtn: $('#settingsBtn'),
  newProjectBtn: $('#newProjectBtn'),
  projectCommandBtn: $('#projectCommandBtn'),
  developerModeBtn: $('#developerModeBtn'),
  fileSearch: $('#fileSearch'),
  indexDot: $('#indexDot'),
  indexLabel: $('#indexLabel'),
  indexPct: $('#indexPct'),
  indexBar: $('#indexBar'),
  indexSub: $('#indexSub'),
  indexNote: $('#indexNote'),
  indexBtn: $('#indexBtn'),
  indexCard: $('#indexCard'),
  collapseTreeBtn: $('#collapseTreeBtn'),
  treePaletteBtn: $('#treePaletteBtn'),
  fileTree: $('#fileTree'),
  rulesBtn: $('#rulesBtn'),
  storageLine: $('#storageLine'),
  storageDot: $('#storageDot'),
  tabs: $('#tabs'),
  previewToolbar: $('#previewToolbar'),
  previewViewport: $('#previewViewport'),
  chatSubtitle: $('#chatSubtitle'),
  modelPill: $('#modelPill'),
  modelName: $('#modelName'),
  chatHistoryBtn: $('#chatHistoryBtn'),
  newChatBtn: $('#newChatBtn'),
  contextChips: $('#contextChips'),
  messages: $('#messages'),
  pendingQuote: $('#pendingQuote'),
  composerInput: $('#composerInput'),
  sendBtn: $('#sendBtn'),
  attachBtn: $('#attachBtn'),
  modePill: $('#modePill'),
  modeLabel: $('#modeLabel'),
  tokenHint: $('#tokenHint'),
  statusIndexBtn: $('#statusIndexBtn'),
  statusDot: $('#statusDot'),
  statusIndex: $('#statusIndex'),
  statusQueueBtn: $('#statusQueueBtn'),
  statusQueue: $('#statusQueue'),
  statusModelBtn: $('#statusModelBtn'),
  statusModel: $('#statusModel'),
  selectionToolbar: $('#selectionToolbar'),
  stCount: $('#stCount'),
  stLocator: $('#stLocator'),
  taskDrawer: $('#taskDrawer'),
  drawerCount: $('#drawerCount'),
  drawerSummary: $('#drawerSummary'),
  drawerIndexBtn: $('#drawerIndexBtn'),
  drawerCloseBtn: $('#drawerCloseBtn'),
  jobList: $('#jobList'),
  paletteBackdrop: $('#paletteBackdrop'),
  paletteInput: $('#paletteInput'),
  paletteResults: $('#paletteResults'),
  rootDialog: $('#rootDialog'),
  rootInput: $('#rootInput'),
  rootOpenBtn: $('#rootOpenBtn'),
  rootBrowseBtn: $('#rootBrowseBtn'),
  gitRepoUrl: $('#gitRepoUrl'),
  gitParentRoot: $('#gitParentRoot'),
  gitParentBrowseBtn: $('#gitParentBrowseBtn'),
  gitFolderName: $('#gitFolderName'),
  gitCloneBtn: $('#gitCloneBtn'),
  gitImportStatus: $('#gitImportStatus'),
  commandDialog: $('#commandDialog'),
  projectCommandExecutable: $('#projectCommandExecutable'),
  projectCommandArgs: $('#projectCommandArgs'),
  projectCommandCwd: $('#projectCommandCwd'),
  projectCommandOutput: $('#projectCommandOutput'),
  projectCommandRunBtn: $('#projectCommandRunBtn'),
  projectCommandSendBtn: $('#projectCommandSendBtn'),
  traceDialog: $('#traceDialog'),
  traceBody: $('#traceBody'),
  settingsDialog: $('#settingsDialog'),
  settingsProvider: $('#settingsProvider'),
  settingsModel: $('#settingsModel'),
  detectModelsBtn: $('#detectModelsBtn'),
  modelDetectResult: $('#modelDetectResult'),
  settingsFacts: $('#settingsFacts'),
  toolsFacts: $('#toolsFacts'),
  memoryDialog: $('#memoryDialog'),
  memoryContent: $('#memoryContent'),
  memoryType: $('#memoryType'),
  memorySaveBtn: $('#memorySaveBtn'),
  memoryHint: $('#memoryHint'),
  memoryList: $('#memoryList'),
  rulesDialog: $('#rulesDialog'),
  rulesContent: $('#rulesContent'),
  rulesHint: $('#rulesHint'),
  rulesSaveBtn: $('#rulesSaveBtn'),
  importFile: $('#importFile'),
  recentProjects: $('#recentProjects'),
  settingsSaveBtn: $('#settingsSaveBtn'),
  popover: $('#popover'),
  toasts: $('#toasts'),
  emptyOpenBtn: $('#emptyOpenBtn'),
  emptyPaletteBtn: $('#emptyPaletteBtn'),
  commandTrigger: $('#commandTrigger'),
};

const MD_EXT = new Set(['md', 'markdown', 'mdx']);
const TEXT_EXT = new Set(['txt', 'log', 'rst', 'adoc', 'org', 'tex']);
const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'svelte', 'astro',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'conf', 'css', 'scss', 'less',
  'html', 'htm', 'xml', 'svg', 'sql', 'py', 'go', 'rs', 'java', 'kt', 'kts',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'swift', 'sh', 'bash',
  'zsh', 'ps1', 'lua', 'gradle', 'proto',
]);
const TABLE_EXT = new Set(['csv', 'tsv']);
const PDF_EXT = new Set(['pdf']);

const state = {
  root: localStorage.getItem('startnight.root') || '',
  project: null,
  files: [],
  runs: [],
  openTabs: [],
  activeTab: null,
  cache: new Map(),
  messages: [],
  provider: localStorage.getItem('startnight.provider') || 'ollama',
  model: localStorage.getItem('startnight.model') || 'qwen3:30b-a3b',
  mode: 'auto',
  developerMode: false,
  activeAgentToolRunId: null,
  pendingQuote: null,
  askBusy: false,
  askAbort: null,
  indexJob: null,
  indexPoll: null,
  idlePoll: null,
  projectSignature: '',
  indexPolls: 0,
  models: [],
  collapsed: new Set(),
  paletteItems: [],
  paletteIndex: 0,
  paletteContent: [],
  paletteSearchTimer: null,
  recent: [],
};

/* ---------- helpers ---------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function icon(name, className = '') {
  return `<svg${className ? ` class="${className}"` : ''}><use href="#i-${name}"/></svg>`;
}

function basename(rel) {
  return rel.split('/').pop();
}

function extOf(rel) {
  const name = basename(rel);
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

function kindOf(rel) {
  const ext = extOf(rel);
  if (MD_EXT.has(ext)) return 'md';
  if (TABLE_EXT.has(ext)) return 'table';
  if (PDF_EXT.has(ext)) return 'pdf';
  if (CODE_EXT.has(ext)) return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'text';
}

function iconFor(rel) {
  return {
    md: 'file-text', table: 'table', pdf: 'pdf', code: 'code', text: 'file-text',
  }[kindOf(rel)] || 'file';
}

function iconClass(rel) {
  return {
    md: 'ft-md', table: 'ft-table', pdf: 'ft-pdf', code: 'ft-code', text: '',
  }[kindOf(rel)] || '';
}

function timeNow() {
  const date = new Date();
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function parseLocator(locator) {
  if (!locator) return { page: null, start: null, end: null };
  const page = /^p(\d+)$/.exec(locator);
  if (page) return { page: Number(page[1]), start: null, end: null };
  const range = /^(\d+)-(\d+)$/.exec(locator);
  if (range) return { page: null, start: Number(range[1]), end: Number(range[2]) };
  const single = /^(\d+)$/.exec(locator);
  if (single) return { page: null, start: Number(single[1]), end: Number(single[1]) };
  return { page: null, start: null, end: null };
}

function formatLocator(locator) {
  if (!locator) return '';
  if (/^p\d+$/.test(locator)) return `第 ${locator.slice(1)} 页`;
  return `第 ${locator.replace('-', '–')} 行`;
}

function formatBytes(size) {
  if (!Number.isFinite(size)) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

async function api(pathname, options = {}) {
  const response = await fetch(pathname, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  if (!response.ok) {
    throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
  }
  return data;
}

let toastTimer = null;
function toast(title, desc = '', type = 'info') {
  const iconName = type === 'success' ? 'check-circle' : type === 'warn' ? 'alert' : 'sparkles';
  const node = document.createElement('div');
  node.className = 'toast';
  node.innerHTML = `
    <span class="toast-icon ${type}">${icon(iconName)}</span>
    <div class="toast-main">
      <div class="toast-title">${escapeHtml(title)}</div>
      ${desc ? `<div class="toast-desc">${escapeHtml(desc)}</div>` : ''}
    </div>
    <button class="toast-close" type="button">${icon('x')}</button>`;
  el.toasts.appendChild(node);
  const remove = () => {
    if (!node.parentNode) return;
    node.classList.add('removing');
    setTimeout(() => node.remove(), 200);
  };
  node.querySelector('.toast-close').addEventListener('click', remove);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(remove, 4200);
}

/* ---------- project / status ---------- */

function loadRecentProjects() {
  try {
    const raw = JSON.parse(localStorage.getItem('startnight.recent') || '[]');
    state.recent = Array.isArray(raw)
      ? raw.filter((item) => item && typeof item.root === 'string').slice(0, 8)
      : [];
  } catch {
    state.recent = [];
  }
}

function rememberRecentProject(project) {
  state.recent = [
    { root: project.root, name: project.name, at: Date.now() },
    ...state.recent.filter((item) => item.root !== project.root),
  ].slice(0, 8);
  localStorage.setItem('startnight.recent', JSON.stringify(state.recent));
  renderRecentProjects();
}

function renderRecentProjects() {
  if (!state.recent.length) {
    el.recentProjects.innerHTML = '';
    return;
  }
  el.recentProjects.innerHTML = `
    <div class="sn-recent-title">最近项目</div>
    ${state.recent.map((item) => `
      <button class="sn-recent-project" type="button" data-recent="${escapeHtml(item.root)}" title="${escapeHtml(item.root)}">
        <span class="project-avatar">${escapeHtml(projectInitial(item.name))}</span>
        <span class="sn-recent-main">
          <span class="sn-recent-name">${escapeHtml(item.name)}</span>
          <span class="sn-recent-path">${escapeHtml(item.root)}</span>
        </span>
        <span class="sn-recent-remove" data-remove-recent="${escapeHtml(item.root)}" title="从列表移除">${icon('x')}</span>
      </button>`).join('')}`;
}

function openRootDialog() {
  el.rootInput.value = state.root || '';
  renderRecentProjects();
  if (!el.rootDialog.open) el.rootDialog.showModal();
  el.rootInput.focus();
  el.rootInput.select();
}

function projectInitial(name) {
  return String(name || 'SN').slice(0, 2).toUpperCase();
}

async function openRoot(root, { quiet = false } = {}) {
  const value = String(root || '').trim();
  if (!value) {
    if (!quiet) toast('请填写项目文件夹路径', '', 'warn');
    return;
  }
  try {
    const project = await api(`/api/status?root=${encodeURIComponent(value)}`);
    const sameRoot = project.root === state.root;
    state.root = project.root;
    localStorage.setItem('startnight.root', state.root);
    if (!sameRoot) state.messages = [];
    state.sessionSince = Number(
      localStorage.getItem(`startnight.since:${state.root}`) || 0,
    );
    applyProject(project);
    rememberRecentProject(project);
    if (el.rootDialog.open) el.rootDialog.close();
    if (!quiet) toast('已打开项目', project.name, 'success');
    if (project.counts.files === 0 && project.indexJob?.state !== 'running') {
      startIndex({ auto: true });
    } else if (project.indexJob?.state === 'running') {
      state.indexJob = project.indexJob;
      pollIndex();
    }
    await loadSession();
  } catch (err) {
    toast('打开失败', err.message, 'warn');
  }
}

function applyProject(project) {
  const signature = JSON.stringify({
    root: project.root,
    counts: project.counts,
    runs: (project.runs || []).map((run) => `${run.id}:${run.status}`),
    latestJob: project.latestJob
      ? `${project.latestJob.id}:${project.latestJob.state}`
      : null,
  });
  const changed = signature !== state.projectSignature;
  state.projectSignature = signature;
  state.project = project;
  state.files = project.files || [];
  state.runs = project.runs || [];
  state.indexJob = project.indexJob || project.latestJob || null;

  if (!changed) {
    renderIndexCard();
    renderStatus();
    return;
  }
  renderProject();
  renderTree();
  renderTabs();
  renderIndexCard();
  renderDrawer();
  renderStatus();
}

function renderProject() {
  const project = state.project;
  const name = project?.name || '未打开项目';
  const root = project?.root || '选择本地文件夹开始';
  const initial = projectInitial(project?.name);
  el.projectName.textContent = name;
  el.projectPath.textContent = root;
  el.projectSwitchBtn.textContent = project ? name : '未打开项目';
  el.projectAvatar.textContent = initial;
  document.title = project ? `${name} · StartNight` : 'StartNight · 本地证据工作台';
}

async function refreshStatus({ quiet = false } = {}) {
  if (!state.root) return null;
  try {
    const project = await api(`/api/status?root=${encodeURIComponent(state.root)}`);
    const previousJob = state.indexJob;
    applyProject(project);
    if (previousJob?.state === 'running' && project.indexJob?.state !== 'running') {
      state.cache.clear();
    }
    if (project.indexJob?.state === 'running' && !state.indexPoll) {
      pollIndex();
    }
    return project;
  } catch (err) {
    if (!quiet) toast('读取项目失败', err.message, 'warn');
    return null;
  }
}

/* ---------- indexing ---------- */

function toggleIndex() {
  if (state.indexJob?.state === 'running') cancelIndex();
  else startIndex();
}

async function cancelIndex() {
  if (!state.root) return;
  try {
    const data = await api('/api/index/cancel', {
      method: 'POST',
      body: JSON.stringify({ root: state.root }),
    });
    state.indexJob = data.job;
    clearInterval(state.indexPoll);
    state.indexPoll = null;
    renderIndexCard();
    renderStatus();
    renderDrawer();
    await refreshStatus({ quiet: true });
    toast('索引已取消', '已提交的文件与片段会保留，下次索引会继续。', 'warn');
  } catch (err) {
    toast('取消失败', err.message, 'warn');
  }
}

async function startIndex({ auto = false } = {}) {
  if (!state.root) {
    openRootDialog();
    return;
  }
  try {
    const data = await api('/api/index', {
      method: 'POST',
      body: JSON.stringify({ root: state.root }),
    });
    state.indexJob = data.job;
    renderIndexCard();
    renderStatus();
    renderDrawer();
    if (data.job.state === 'running') pollIndex();
    if (!auto) toast('索引已开始', '解析与写入在后台进行，对话不受影响。');
  } catch (err) {
    toast('索引启动失败', err.message, 'warn');
  }
}

function pollIndex() {
  clearInterval(state.indexPoll);
  state.indexPolls = 0;
  state.indexPoll = setInterval(async () => {
    if (!state.root) return;
    try {
      const data = await api(`/api/index/status?root=${encodeURIComponent(state.root)}`);
      const job = data.job;
      state.indexJob = job && job.state !== 'idle' ? job : null;
      renderIndexCard();
      renderStatus();
      renderDrawer();
      state.indexPolls += 1;
      if (state.indexPolls % 3 === 0 && job?.state === 'running') {
        await refreshStatus({ quiet: true });
      }
      if (!job || job.state !== 'running') {
        clearInterval(state.indexPoll);
        state.indexPoll = null;
        await refreshStatus({ quiet: true });
        state.cache.clear();
        if (job?.state === 'done') {
          const stats = job.stats || {};
          toast(
            '索引完成',
            `${stats.files ?? 0} 个文件、${stats.chunks ?? 0} 个片段；错误 ${stats.errors ?? 0}。`,
            'success',
          );
        } else if (job?.state === 'error') {
          toast('索引失败', job.error || '未知错误', 'warn');
        }
        if (state.activeTab) openFile(state.activeTab);
      }
    } catch {
      clearInterval(state.indexPoll);
      state.indexPoll = null;
    }
  }, 550);
}

async function waitForIndex() {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const data = await api(`/api/index/status?root=${encodeURIComponent(state.root)}`);
    const job = data.job;
    state.indexJob = job && job.state !== 'idle' ? job : state.indexJob;
    renderIndexCard();
    if (!job || job.state === 'idle') return;
    if (job.state === 'done') {
      await refreshStatus({ quiet: true });
      return;
    }
    if (job.state === 'error') throw new Error(job.error || '索引失败');
    await new Promise((resolve) => setTimeout(resolve, 450));
  }
  throw new Error('索引耗时过长，请稍后在任务队列查看。');
}

function renderIndexCard() {
  const counts = state.project?.counts || { files: 0, chunks: 0, ready: 0 };
  const job = state.indexJob;
  const running = job?.state === 'running';
  const progress = job?.progress || {};
  const pct = running
    ? (progress.total ? Math.round((progress.index / progress.total) * 100) : 0)
    : (counts.files ? 100 : 0);

  el.indexDot.className = `status-dot ${running ? 'busy' : counts.files ? 'ok' : ''}`;
  if (running) {
    el.indexLabel.textContent = `索引中 ${progress.index || 0}/${progress.total || 0}`;
  } else if (counts.files) {
    el.indexLabel.textContent = `已索引 ${counts.ready ?? counts.files}/${counts.files} 个文件`;
  } else {
    el.indexLabel.textContent = '尚未索引';
  }
  el.indexPct.textContent = counts.files || running ? `${pct}%` : '';
  el.indexBar.style.width = `${pct}%`;
  el.indexSub.textContent = running
    ? (progress.file ? `正在解析 ${progress.file}` : '正在遍历项目文件…')
    : counts.files
      ? `${counts.chunks} 个片段 · 本地 FTS5 · 文件改动自动更新`
      : (state.root ? '点击「更新索引」开始' : '打开文件夹后建立本地索引');
  el.indexNote.textContent = running
    ? '后台索引中，可继续提问'
    : job?.state === 'error'
      ? '上次索引失败'
      : job?.state === 'interrupted'
        ? '上次索引中断，可重试'
        : '本地 FTS5';
  el.indexBtn.textContent = running ? '取消索引' : '更新索引';
  el.storageLine.textContent = counts.files
    ? `本地存储 · ${counts.files} 文件 · ${counts.chunks} 片段`
    : '本地存储 · 未索引';
  el.storageDot.className = `status-dot ${counts.files ? 'ok' : ''}`;
}

function renderStatus() {
  const counts = state.project?.counts;
  const job = state.indexJob;
  const running = job?.state === 'running';
  const queued = running ? 1 : 0;

  if (!state.root) {
    el.statusIndex.textContent = '暂无项目';
    el.statusDot.className = 'status-dot';
  } else if (running) {
    el.statusIndex.textContent = `索引中 · ${job.progress.index}/${job.progress.total}`;
    el.statusDot.className = 'status-dot busy';
  } else if (counts?.files) {
    el.statusIndex.textContent = `索引就绪 · ${counts.files} 文件 · ${counts.chunks} 片段`;
    el.statusDot.className = 'status-dot ok';
  } else {
    el.statusIndex.textContent = '尚未索引';
    el.statusDot.className = 'status-dot warn';
  }

  el.statusQueue.textContent = queued ? `${queued} 个任务运行中` : '队列空闲';
  el.queueBadge.textContent = queued;
  el.queueBadge.style.display = queued ? 'grid' : 'none';
  el.railQueueBadge.textContent = queued;
  el.railQueueBadge.style.display = queued ? 'grid' : 'none';
  el.statusModel.textContent = modelLabel();
  el.modelName.textContent = modelLabel();
  el.chatSubtitle.textContent = state.mode === 'file' && state.activeTab
    ? `基于 ${basename(state.activeTab)}`
    : state.project ? `项目 · ${state.project.name}` : '打开项目后基于本地资料回答';
}

function modelLabel() {
  return state.provider === 'mock' ? 'Mock（离线）' : state.model;
}

/* ---------- file tree ---------- */

function buildTree(files) {
  const root = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.rel_path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      if (!node.folders.has(name)) node.folders.set(name, { folders: new Map(), files: [] });
      node = node.folders.get(name);
    }
    node.files.push(file);
  }
  return root;
}

function renderTreeNodes(node, depth, prefix) {
  let html = '';
  const folders = [...node.folders.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [name, child] of folders) {
    const path = prefix ? `${prefix}/${name}` : name;
    const open = !state.collapsed.has(path);
    html += `
      <div class="tree-node${open ? ' open' : ''}">
        <div class="tree-row" data-folder="${escapeHtml(path)}" style="padding-left:${6 + depth * 12}px">
          ${icon('chevron-right', 'tree-chev')}
          ${icon('folder', 'tree-icon folder')}
          <span class="tree-name">${escapeHtml(name)}</span>
        </div>
        <div class="tree-children">${renderTreeNodes(child, depth + 1, path)}</div>
      </div>`;
  }
  const files = [...node.files].sort((a, b) => a.rel_path.localeCompare(b.rel_path));
  for (const file of files) {
    const active = state.activeTab === file.rel_path;
    html += `
      <div class="tree-row${active ? ' active' : ''}" data-file="${escapeHtml(file.rel_path)}"
        style="padding-left:${8 + depth * 12}px" title="${escapeHtml(file.rel_path)}">
        <span style="width:12px"></span>
        ${icon(iconFor(file.rel_path), `tree-icon ${iconClass(file.rel_path)}`)}
        <span class="tree-name">${escapeHtml(basename(file.rel_path))}</span>
        ${file.index_status === 'error'
          ? `<span class="tree-badge sn-bad" title="${escapeHtml(file.index_error || '解析失败')}">!</span>`
          : ''}
      </div>`;
  }
  return html;
}

function renderTree() {
  if (!state.files.length) {
    el.fileTree.innerHTML = state.root
      ? '<div class="empty-small sn-tree-empty">还没有可索引的文本 / 代码 / PDF 文件。</div>'
      : '<div class="empty-small sn-tree-empty">还没有打开项目</div>';
    return;
  }
  const query = el.fileSearch.value.trim().toLowerCase();
  if (query) {
    const matches = state.files.filter((file) => file.rel_path.toLowerCase().includes(query));
    el.fileTree.innerHTML = matches.length
      ? matches.map((file) => `
          <div class="tree-row" data-file="${escapeHtml(file.rel_path)}" title="${escapeHtml(file.rel_path)}">
            <span style="width:12px"></span>
            ${icon(iconFor(file.rel_path), `tree-icon ${iconClass(file.rel_path)}`)}
            <span class="tree-name">${escapeHtml(basename(file.rel_path))}<span class="tree-path">${escapeHtml(file.rel_path)}</span></span>
          </div>`).join('')
      : '<div class="empty-small sn-tree-empty">没有匹配的文件</div>';
    return;
  }
  el.fileTree.innerHTML = renderTreeNodes(buildTree(state.files), 0, '');
}

function allFolderPaths(node = buildTree(state.files), prefix = '', out = []) {
  for (const name of node.folders.keys()) {
    const path = prefix ? `${prefix}/${name}` : name;
    out.push(path);
    allFolderPaths(node.folders.get(name), path, out);
  }
  return out;
}

/* ---------- tabs / preview ---------- */

function activeFile() {
  return state.files.find((file) => file.rel_path === state.activeTab) || null;
}

function renderTabs() {
  const tabs = state.openTabs.map((rel) => `
    <div class="tab${state.activeTab === rel ? ' active' : ''}" data-tab="${escapeHtml(rel)}" title="${escapeHtml(rel)}">
      ${icon(iconFor(rel), iconClass(rel))}
      <span class="tab-name">${escapeHtml(basename(rel))}</span>
      <button class="tab-close" type="button" data-tab-close="${escapeHtml(rel)}" title="关闭">${icon('x')}</button>
    </div>`).join('');
  el.tabs.innerHTML = `${tabs}<button class="icon-btn tab-plus" id="tabPlusBtn" type="button" title="打开文件 (Ctrl P)">${icon('plus')}</button>`;
}

function renderToolbar() {
  const rel = state.activeTab;
  if (!rel) {
    el.previewToolbar.innerHTML = '';
    return;
  }
  const parts = rel.split('/');
  const file = activeFile();
  const crumb = parts.slice(0, -1)
    .map((part) => `<span class="crumb">${escapeHtml(part)}</span><span class="sep">/</span>`)
    .join('') + `<span class="crumb current">${escapeHtml(parts[parts.length - 1])}</span>`;

  el.previewToolbar.innerHTML = `
    <div class="breadcrumb">${icon('folder')}${crumb}</div>
    <div class="toolbar-actions">
      <span class="doc-meta">${file ? `${file.chunk_count || 0} 片段` : ''}</span>
      <button class="icon-btn" type="button" data-preview-action="reload" title="重新读取">${icon('refresh')}</button>
      <button class="icon-btn" type="button" data-preview-action="copy-path" title="复制路径">${icon('copy')}</button>
    </div>`;
}

function docHeader(rel) {
  const file = activeFile();
  const kind = kindOf(rel);
  const label = { md: 'Markdown', code: '代码', table: '表格', pdf: 'PDF', text: '文本' }[kind] || '文件';
  return `
    <div class="doc-header">
      <div class="doc-icon ${iconClass(rel)}">${icon(iconFor(rel))}</div>
      <div class="doc-heading">
        <h1>${escapeHtml(basename(rel))}</h1>
        <div class="doc-meta">
          <span>${escapeHtml(rel)}</span>
          <span class="dot">·</span>
          <span>${file ? formatBytes(file.size) : ''}</span>
          <span class="dot">·</span>
          <span>${label}</span>
          <span class="dot">·</span>
          <span>${file ? `${file.chunk_count || 0} 个索引片段` : '未索引'}</span>
        </div>
      </div>
      <div class="doc-actions">
        <button class="btn-ghost" type="button" data-preview-action="ask-file">${icon('sparkles')}问全文</button>
      </div>
    </div>`;
}

function emptyPreview() {
  return `
    <div class="empty-state sn-empty-state">
      <div class="empty-logo">${icon('logo')}</div>
      <h2>打开一个文件，或直接在右侧提问</h2>
      <p>StartNight 只索引你选择的本地项目；回答会带文件名与行号 / 页码，点击即可回到原文。</p>
      <div class="empty-actions">
        <button class="btn-primary" type="button" data-preview-action="open-project">${icon('folder-open')}打开项目文件夹</button>
        <button class="btn-ghost" type="button" data-preview-action="open-palette">${icon('search')}搜索文件</button>
      </div>
    </div>`;
}

const CODE_PATTERN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|default|const|let|var|function|return|if|else|for|of|in|while|new|throw|try|catch|class|extends|implements|interface|type|public|private|readonly|async|await|yield|switch|case|break|continue|typeof|instanceof|this|super|static|get|set|delete|void|enum|namespace|declare|require|module|package)\b|\b(\d+(?:\.\d+)?)\b/g;

function highlightCodeLine(line) {
  CODE_PATTERN.lastIndex = 0;
  let html = '';
  let last = 0;
  let match;
  while ((match = CODE_PATTERN.exec(line))) {
    html += escapeHtml(line.slice(last, match.index));
    const className = match[1]
      ? 'tok-com'
      : match[2] ? 'tok-str' : match[3] ? 'tok-key' : 'tok-num';
    html += `<span class="${className}">${escapeHtml(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  html += escapeHtml(line.slice(last));
  return html || ' ';
}

function renderLineView(content, locator, kind = 'text') {
  const lines = content.split('\n');
  const { start, end } = parseLocator(locator);
  const LIMIT = 3000;
  let from = 0;
  let to = lines.length;
  if (lines.length > LIMIT) {
    if (start) {
      from = Math.max(0, start - 150);
      to = Math.min(lines.length, (end || start) + 150);
    } else {
      to = LIMIT;
    }
  }
  const rows = [];
  for (let i = from; i < to; i += 1) {
    const lineNo = i + 1;
    const hit = start && lineNo >= start && lineNo <= (end || start);
    rows.push(`
      <div class="sn-line${hit ? ' hit' : ''}" data-line="${lineNo}">
        <span class="sn-no">${lineNo}</span>
        <span class="sn-text">${kind === 'code' ? highlightCodeLine(lines[i]) : (escapeHtml(lines[i]) || ' ')}</span>
      </div>`);
  }
  let head = '';
  let tail = '';
  if (from > 0) head = `<div class="sn-truncated">上文还有 ${from} 行未显示。</div>`;
  if (to < lines.length) tail = `<div class="sn-truncated">下文还有 ${lines.length - to} 行未显示。</div>`;
  return `<div class="sn-code">${head}${rows.join('')}${tail}</div>`;
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
}

function renderPdfView(pages, locator) {
  const { page } = parseLocator(locator);
  return pages.map((item) => `
    <section class="sn-pdf-page${page === item.page ? ' hit' : ''}" data-page="${item.page}">
      <div class="sn-page-no">第 ${item.page} 页</div>
      <div class="sn-pdf-text">${escapeHtml(item.text.trim())}</div>
    </section>`).join('');
}

function renderInlineMarkdown(text) {
  let html = escapeHtml(text);
  const codes = [];
  html = html.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) => (
    `<a href="${href}" target="_blank" rel="noreferrer">${label}</a>`
  ));
  html = html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${escapeHtml(codes[Number(index)])}</code>`);
  return html;
}

/** Minimal line-aware Markdown renderer: enough for README/PRD/notes. */
function renderMarkdown(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const lineNo = i + 1;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const marker = fence[1];
      const start = lineNo;
      i += 1;
      const buffer = [];
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        buffer.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(`<pre data-line="${start}" data-end="${start + buffer.length + 1}"><code>${escapeHtml(buffer.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level} data-line="${lineNo}" data-end="${lineNo}">${renderInlineMarkdown(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(`<hr data-line="${lineNo}" data-end="${lineNo}">`);
      i += 1;
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const start = lineNo;
      const header = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      out.push(`<table data-line="${start}" data-end="${start + rows.length + 1}">
        <thead><tr>${header.map((cell) => `<th>${renderInlineMarkdown(cell.trim())}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell.trim())}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const start = lineNo;
      const buffer = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buffer.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote data-line="${start}" data-end="${start + buffer.length - 1}"><p>${buffer.map(renderInlineMarkdown).join('<br>')}</p></blockquote>`);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+/.test(line);
      const start = lineNo;
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag} data-line="${start}" data-end="${start + items.length - 1}">${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</${tag}>`);
      continue;
    }

    const start = lineNo;
    const buffer = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !/^\s*(#{1,6}\s|```|~~~|\||>\s?|([-*+]|\d+[.)])\s+)/.test(lines[i])
      && !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])
    ) {
      buffer.push(lines[i]);
      i += 1;
    }
    if (!buffer.length) {
      buffer.push(lines[i]);
      i += 1;
    }
    out.push(`<p data-line="${start}" data-end="${start + buffer.length - 1}">${buffer.map(renderInlineMarkdown).join('<br>')}</p>`);
  }

  return out.join('\n');
}

function scrollToHit(container) {
  const hit = container.querySelector('.hit, .md-hit');
  if (hit) hit.scrollIntoView({ block: 'center' });
}

function highlightMarkdownBlocks(container, locator) {
  const { start, end } = parseLocator(locator);
  if (!start) return;
  for (const block of $$('[data-line][data-end]', container)) {
    const blockStart = Number(block.dataset.line);
    const blockEnd = Number(block.dataset.end || block.dataset.line);
    if (blockEnd >= start && blockStart <= (end || start)) {
      block.classList.add('md-hit');
    }
  }
}

function renderPreview({ keepScroll = false } = {}) {
  const rel = state.activeTab;
  const scroll = keepScroll ? el.previewViewport.scrollTop : 0;
  if (!rel) {
    el.previewToolbar.innerHTML = '';
    el.previewViewport.innerHTML = emptyPreview();
    return;
  }
  renderToolbar();
  const cached = state.cache.get(rel);
  if (!cached) {
    el.previewViewport.innerHTML = '<div class="loading-line" style="padding:28px 24px"><span class="spinner"></span>正在读取原文…</div>';
    return;
  }
  if (cached.error) {
    el.previewViewport.innerHTML = `${docHeader(rel)}<div class="empty-state"><h2>无法预览</h2><p>${escapeHtml(cached.error)}</p></div>`;
    return;
  }

  const kind = kindOf(rel);
  let body = '';
  if (kind === 'md') {
    body = `<article class="md">${renderMarkdown(cached.content || '')}</article>`;
  } else if (kind === 'pdf') {
    body = renderPdfView(cached.pages || [], cached.locator);
  } else if (kind === 'table') {
    const rows = String(cached.content || '').split('\n').filter(Boolean).slice(0, 400)
      .map((line) => line.split(extOf(rel) === 'tsv' ? '\t' : ',').map((cell) => cell.trim()));
    body = `<div class="table-shell"><div class="table-scroll"><table class="data-table"><tbody>${rows
      .map((row, rowIndex) => `<tr>${row.map((cell) => `<${rowIndex === 0 ? 'th' : 'td'}>${escapeHtml(cell)}</${rowIndex === 0 ? 'th' : 'td'}>`).join('')}</tr>`)
      .join('')}</tbody></table></div></div>`;
  } else {
    body = renderLineView(cached.content || '', cached.locator, kind);
  }

  el.previewViewport.innerHTML = docHeader(rel) + body;
  if (kind === 'md') highlightMarkdownBlocks(el.previewViewport, cached.locator);
  el.previewViewport.scrollTop = scroll;
  if (cached.locator) scrollToHit(el.previewViewport);
}

async function openFile(rel, locator = '') {
  if (!rel) return;
  if (!state.openTabs.includes(rel)) state.openTabs.push(rel);
  state.activeTab = rel;
  renderTabs();
  renderTree();
  renderContextChips();
  renderStatus();

  const cached = state.cache.get(rel);
  if (cached && (!locator || cached.locator === locator)) {
    renderPreview();
  } else {
    if (cached) {
      state.cache.set(rel, { ...cached, locator });
      renderPreview();
    } else {
      renderPreview();
    }
  }
  if (!state.cache.has(rel)) {
    try {
      const data = await api(`/api/file?root=${encodeURIComponent(state.root)}&file=${encodeURIComponent(rel)}`);
      state.cache.set(rel, {
        type: data.type,
        content: data.content,
        pages: data.pages,
        locator,
      });
      if (state.activeTab === rel) renderPreview();
    } catch (err) {
      state.cache.set(rel, { error: err.message, locator });
      if (state.activeTab === rel) renderPreview();
    }
  }
}

function closeTab(rel) {
  state.openTabs = state.openTabs.filter((item) => item !== rel);
  if (state.activeTab === rel) {
    state.activeTab = state.openTabs[state.openTabs.length - 1] || null;
    renderPreview();
  }
  renderTabs();
  renderTree();
  renderContextChips();
}

/* ---------- chat ---------- */

function scrollChat() {
  el.messages.scrollTop = el.messages.scrollHeight;
}

function quoteCard(quote) {
  if (!quote) return '';
  return `
    <div class="quote-card">
      <div class="q-head">${icon('file-text')}<span>${escapeHtml(quote.file || '选中内容')}</span>
        ${quote.locator ? `<span>·</span><span>${escapeHtml(quote.locator)}</span>` : ''}</div>
      <div class="q-text">${escapeHtml(quote.text)}</div>
    </div>`;
}

function linkifyCitations(html) {
  return html.replace(/\[([^[\]<>]+?):(p\d+|\d+(?:-\d+)?)\]/g, (match, file, locator) => {
    if (/^E\d+$/.test(file)) return match;
    return `<button class="cite" type="button" data-file="${file}" data-locator="${locator}" title="打开原文">${icon('file-text')}<span>${file}:${locator}</span></button>`;
  });
}

function answerHtml(text) {
  return linkifyCitations(renderMarkdown(text || ''));
}

function verifyLabels(status) {
  return {
    verified: '已验证',
    partial: '部分验证',
    failed: '未通过验证',
    not_found: '证据不足',
    blocked: '待审批',
  }[status] || status;
}

function renderAssistantMessage(message) {
  if (message.status === 'loading') {
    return `
      <div class="msg assistant" data-msg-id="${escapeHtml(message.id)}">
        <div class="avatar">${icon('logo')}</div>
        <div class="msg-main">
          <div class="msg-meta"><strong>StartNight</strong><span class="dot">·</span><span>${escapeHtml(message.model || modelLabel())}</span></div>
          <div class="msg-body"><div class="typing"><i></i><i></i><i></i></div>${message.note ? `<p class="sn-note">${escapeHtml(message.note)}</p>` : ''}</div>
        </div>
      </div>`;
  }
  if (message.status === 'memory') {
    return `
      <div class="msg assistant" data-msg-id="${escapeHtml(message.id)}">
        <div class="avatar">${icon('logo')}</div>
        <div class="msg-main">
          <div class="msg-meta">
            <strong>StartNight</strong><span class="dot">·</span>
            <span>项目记忆</span>
            <span class="verify-badge verified">已写入</span>
          </div>
          <div class="msg-body"><p>已记住：</p><blockquote>${escapeHtml(message.content || '')}</blockquote></div>
          <div class="msg-actions">
            <button class="action-btn" type="button" data-msg-action="open-memory">${icon('book')}查看记忆</button>
          </div>
        </div>
      </div>`;
  }

  if (message.status === 'stopped') {
    return `
      <div class="msg assistant" data-msg-id="${escapeHtml(message.id)}">
        <div class="avatar">${icon('logo')}</div>
        <div class="msg-main">
          <div class="msg-meta">
            <strong>StartNight</strong><span class="dot">·</span>
            <span>${escapeHtml(message.model || modelLabel())}</span>
            <span class="verify-badge stopped">已停止</span>
          </div>
          <div class="msg-body">${escapeHtml(message.streamText || '')}</div>
          <p class="sn-note">已停止生成；本次 Run 标记为 cancelled，可在任务队列查看。</p>
        </div>
      </div>`;
  }

  if (message.status === 'error') {
    return `
      <div class="msg assistant">
        <div class="avatar">${icon('logo')}</div>
        <div class="msg-main">
          <div class="msg-meta"><strong>StartNight</strong><span class="dot">·</span><span class="sn-bad">请求失败</span></div>
          <div class="msg-body"><p>${escapeHtml(message.error)}</p></div>
        </div>
      </div>`;
  }

  const result = message.result;
  const status = result.verification?.status || 'failed';
  const evidence = result.evidence || [];
  const cited = (result.citations || [])
    .map((citation) => evidence.find((item) => item.evidenceId === citation.evidenceId))
    .filter(Boolean);
  const citations = cited.length ? `
    <div class="citations">${cited.map((item) => (
      `<button class="cite" type="button" data-file="${escapeHtml(item.file)}" data-locator="${escapeHtml(item.locator)}"
        title="点击打开原文">${icon('file-text')}<span>${escapeHtml(item.file)}:${escapeHtml(item.locator)}</span></button>`
    )).join('')}</div>` : '';

  const evidenceHtml = evidence.length ? `
    <details class="sn-evidence">
      <summary>证据包 · ${evidence.length} 条（逐字核验）</summary>
      ${evidence.map((item) => {
        const citation = (result.citations || []).find((entry) => entry.evidenceId === item.evidenceId);
        return `
          <div class="sn-evidence-item">
            <div class="sn-evidence-head">
              <strong>[${escapeHtml(item.evidenceId)}]</strong>
              <button class="cite" type="button" data-file="${escapeHtml(item.file)}" data-locator="${escapeHtml(item.locator)}">
                ${icon('file-text')}<span>${escapeHtml(item.file)}:${escapeHtml(item.locator)}</span>
              </button>
              <span class="${citation?.supported ? 'sn-ok' : 'sn-bad'}">${citation?.supported ? '✓ 已核验' : '未引用'}</span>
              ${item.injection?.suspicious ? '<span class="sn-injection" title="包含疑似指令性文本，已降权；只作资料引用，不会执行">⚠ 疑似注入</span>' : ''}
            </div>
            <div class="sn-evidence-quote">${escapeHtml(item.quote)}</div>
          </div>`;
      }).join('')}
    </details>` : '';

  const agentWaitHtml = renderAgentWaitCard(result);

  const reasons = result.verification?.reasons?.length
    ? `<p class="sn-note">${escapeHtml(result.verification.reasons.join('；'))}</p>`
    : '';

  const suggestions = status === 'not_found' ? `
    <div class="sn-suggestions">
      <button class="sn-suggestion" type="button" data-suggestion="keywords">换个关键词</button>
      <button class="sn-suggestion" type="button" data-suggestion="project-scope">改为项目范围重试</button>
      <button class="sn-suggestion" type="button" data-suggestion="reindex">更新索引</button>
    </div>` : '';

  const memoriesUsed = (result.memories || []).length ? `
    <details class="sn-evidence sn-memory-used">
      <summary>本次使用记忆 · ${result.memories.length} 条（结论，不是原文）</summary>
      ${result.memories.map((memory) => `
        <div class="sn-evidence-item">
          <div class="sn-evidence-head"><span class="sn-memory-type">${escapeHtml(memory.type)}</span></div>
          <div class="sn-evidence-quote">${escapeHtml(memory.content)}</div>
        </div>`).join('')}
    </details>` : '';

  return `
    <div class="msg assistant" data-msg-id="${escapeHtml(message.id)}">
      <div class="avatar">${icon('logo')}</div>
      <div class="msg-main">
        <div class="msg-meta">
          <strong>StartNight</strong><span class="dot">·</span>
          <span>${escapeHtml(result.model || message.model || modelLabel())}</span><span class="dot">·</span>
          <span>${escapeHtml(message.time || '')}</span>
          <span class="verify-badge ${status}" title="${escapeHtml((result.verification?.reasons || []).join('；'))}">${verifyLabels(status)}</span>
        </div>
        <div class="msg-body">${answerHtml(result.answer)}${reasons}${agentWaitHtml}</div>
        ${suggestions}
        ${citations}
        ${evidenceHtml}
        ${memoriesUsed}
        <div class="msg-actions">
          <button class="action-btn" type="button" data-msg-action="trace" data-run="${escapeHtml(result.runId)}">${icon('history')}Trace</button>
          <button class="action-btn" type="button" data-msg-action="remember" data-msg-id="${escapeHtml(message.id)}">${icon('book')}记住</button>
          <button class="action-btn" type="button" data-msg-action="copy" data-msg-id="${escapeHtml(message.id)}">${icon('copy')}复制</button>
          <span class="msg-time">${escapeHtml(message.time || '')}</span>
        </div>
      </div>
    </div>`;
}

function renderChat() {
  if (!state.messages.length) {
    el.messages.innerHTML = `<div class="empty-chat">${icon('logo')}<div>开始一段新对话</div></div>`;
    return;
  }
  el.messages.innerHTML = state.messages.map((message) => {
    if (message.role === 'user') {
      return `
        <div class="msg user">
          <div class="user-bubble">
            ${quoteCard(message.quote)}
            ${message.text ? `<div class="user-text">${escapeHtml(message.text)}</div>` : ''}
          </div>
        </div>`;
    }
    return renderAssistantMessage(message);
  }).join('');
  scrollChat();
}

function renderContextChips() {
  const chips = [];
  if (state.developerMode) chips.push(`<span class="chip project">${icon('code')}<span>开发 Agent</span></span>`);
  if (state.project) {
    chips.push(`<span class="chip project">${icon('layers')}<span>${escapeHtml(state.project.name)}</span></span>`);
  }
  if (state.mode === 'file' && state.activeTab) {
    chips.push(`<span class="chip file">${icon(iconFor(state.activeTab), iconClass(state.activeTab))}<span>${escapeHtml(basename(state.activeTab))}</span>
      <button class="chip-close" type="button" data-chip="remove-file" title="移除文件范围">${icon('x')}</button></span>`);
  } else {
    chips.push(`<span class="chip">${icon('search')}<span>项目范围</span></span>`);
  }
  if (state.pendingQuote) {
    chips.push(`<span class="chip selection">${icon('align')}<span>选中 ${state.pendingQuote.text.length} 字</span>
      <button class="chip-close" type="button" data-chip="clear-quote" title="移除选区">${icon('x')}</button></span>`);
  }
  el.contextChips.innerHTML = chips.join('');
  el.modeLabel.textContent = state.mode === 'file' ? '文件' : '项目';
  el.composerInput.placeholder = state.mode === 'file' && state.activeTab
    ? `针对 ${basename(state.activeTab)} 提问…`
    : '输入问题，或选中文件内容后提问…';
  el.chatSubtitle.textContent = state.mode === 'file' && state.activeTab
    ? `基于 ${basename(state.activeTab)}`
    : state.project ? `项目 · ${state.project.name}` : '打开项目后基于本地资料回答';
}

function renderPendingQuote() {
  if (!state.pendingQuote) {
    el.pendingQuote.innerHTML = '';
    return;
  }
  const quote = state.pendingQuote;
  el.pendingQuote.innerHTML = `
    <div class="pending-quote">
      <div class="pq-main">
        <div class="pq-head">${icon('file-text')}<span>${escapeHtml(quote.file || '选中内容')}</span>
          ${quote.locator ? `<span>·</span><span>${escapeHtml(quote.locator)}</span>` : ''}</div>
        <div class="pq-text">${escapeHtml(quote.text)}</div>
      </div>
      <button class="icon-btn sm" type="button" data-chip="clear-quote" title="移除">${icon('x')}</button>
    </div>`;
}

function updateSendState() {
  if (state.askBusy) {
    el.sendBtn.classList.remove('disabled');
    el.sendBtn.innerHTML = icon('x');
    el.sendBtn.title = '停止生成';
    return;
  }
  el.sendBtn.innerHTML = icon('arrow-up');
  el.sendBtn.title = '发送 (Enter)';
  const has = el.composerInput.value.trim().length > 0 || !!state.pendingQuote;
  el.sendBtn.classList.toggle('disabled', !has);
}

function stopGeneration() {
  const runId = state.activeAgentToolRunId;
  if (runId && state.root) {
    api('/api/agent-tools/run/cancel', {
      method: 'POST',
      body: JSON.stringify({ root: state.root, runId }),
    }).catch(() => {});
  }
  state.askAbort?.abort();
}

function buildQuestion(text, quote) {
  if (!quote) return text;
  return `我选中了这段内容：\n“${quote.text}”\n\n${text}`;
}

function paintStream(assistant) {
  const node = el.messages.querySelector(
    `[data-msg-id="${CSS.escape(assistant.id)}"] .msg-body`,
  );
  if (!node) return;
  node.classList.add('streaming');
  node.textContent = assistant.streamText || '';
  scrollChat();
}

async function requestAskStream(payload, onDelta, attempt = 0, signal = null) {
  const response = await fetch('/api/ask/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      // no body
    }
    throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
  }

  if (!contentType.includes('text/event-stream')) {
    const data = await response.json().catch(() => ({}));
    if (data.pending) {
      const loading = state.messages[state.messages.length - 1];
      if (loading) {
        loading.note = data.message || '正在建立索引…';
        renderChat();
      }
      await waitForIndex();
      if (attempt >= 1) throw new Error('索引完成后仍未取得可回答的证据。');
      return requestAskStream(payload, onDelta, attempt + 1, signal);
    }
    return data;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;
  let failure = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let separator = buffer.indexOf('\n\n');
    while (separator >= 0) {
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf('\n\n');

      let event = 'message';
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;

      let parsed;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        continue;
      }
      if (event === 'token') onDelta?.(parsed.delta || '');
      else if (event === 'done') result = parsed;
      else if (event === 'error') failure = parsed.error || '生成失败';
    }
  }

  if (failure) throw new Error(failure);
  if (!result) throw new Error('流式回答未正常结束。');
  return result;
}

function renderAgentWaitCard(result) {
  const wait = result.wait;
  if (!wait || result.agentStatus !== 'waiting_approval') return '';
  const kind = wait.approvalKind;
  const title = kind === 'exec' ? '请求执行项目命令'
    : kind === 'apply' ? '请求应用代码修改'
      : kind === 'save' ? '请求保存文件' : '请求执行受控操作';
  let detail = '';
  if (kind === 'exec') {
    detail = '<div class="sn-agent-command">' + escapeHtml(wait.commandSummary || wait.tool) + '</div>';
  } else if (kind === 'apply') {
    const operations = wait.proposal?.operations || [];
    detail = operations.length
      ? '<div class="sn-agent-diffs">' + operations.map((operation) =>
        '<div class="sn-agent-diff"><strong>' + escapeHtml(operation.locator || operation.id) + '</strong>'
        + '<div class="sn-agent-diff-grid"><div><span>修改前</span><pre>' + escapeHtml(operation.before) + '</pre></div>'
        + '<div><span>修改后</span><pre>' + escapeHtml(operation.after) + '</pre></div></div></div>'
      ).join('') + '</div>'
      : '<p class="sn-note">未能读取修改明细，暂不能批准。</p>';
  } else if (kind === 'save') {
    detail = '<div class="sn-agent-command">保存已验证的工作副本 · ' + escapeHtml(wait.transactionId || '') + '</div>';
  }
  const canApprove = kind !== 'apply' || Boolean(wait.proposal?.operations?.length);
  const approveLabel = kind === 'exec' ? '批准执行'
    : kind === 'apply' ? '批准全部修改'
      : kind === 'save' ? '批准保存' : '批准';
  return '<section class="sn-agent-wait">'
    + '<div class="sn-agent-wait-title"><strong>' + title + '</strong><span>需要你的确认</span></div>'
    + (wait.proposal?.rationale ? '<p class="sn-note">' + escapeHtml(wait.proposal.rationale) + '</p>' : '')
    + detail
    + '<div class="sn-agent-wait-actions">'
    + '<button class="btn-ghost" type="button" data-agent-wait-action="deny">拒绝</button>'
    + '<button class="btn-primary" type="button" data-agent-wait-action="approve"' + (canApprove ? '' : ' disabled') + '>' + approveLabel + '</button>'
    + '</div></section>';
}

async function runDeveloperTask(message, question, originRunId, signal) {
  const started = await api('/api/agent-tools/run', {
    method: 'POST',
    body: JSON.stringify({
      root: state.root,
      idempotencyKey: crypto.randomUUID(),
      question,
      role: 'operator',
      provider: state.provider,
      model: state.provider === 'mock' ? 'mock' : state.model,
      toolBudget: { maxSteps: 18, maxToolCalls: 36 },
      originRunId: originRunId || null,
      workflowType: 'agent_tool',
    }),
    signal,
  });
  const runId = started.runId;
  if (!runId) throw new Error('Agent 工具任务没有返回 runId。');
  state.activeAgentToolRunId = runId;
  message.status = 'loading';
  message.note = '正在分析项目、调用工具并执行开发任务…';
  renderChat();

  while (!signal?.aborted) {
    const run = await api('/api/agent-tools/run?root=' + encodeURIComponent(state.root)
      + '&runId=' + encodeURIComponent(runId), { signal });
    const result = run.execution?.result || {};
    if (run.status === 'waiting_approval') {
      message.status = 'done';
      message.note = '';
      message.result = {
        ...result,
        answer: result.answer || '任务已暂停，等待你批准下一项操作。',
        verification: result.verification || { status: 'blocked', checks: [] },
        runId: run.agentRunId || result.agentRunId || null,
        agentRunId: run.agentRunId || result.agentRunId || null,
        agentToolRunId: run.runId || runId,
        agentStatus: run.status,
        wait: run.wait,
        model: message.model,
      };
      state.activeAgentToolRunId = null;
      renderChat();
      return;
    }
    if (['done', 'partial', 'failed', 'canceled', 'cancelled', 'recovery_required', 'unknown'].includes(run.status)) {
      message.status = 'done';
      message.note = '';
      message.result = {
        ...result,
        answer: result.answer || run.execution?.error || (run.status === 'done' ? '开发任务已完成。' : '开发任务结束，状态：' + run.status),
        verification: result.verification || { status: run.status === 'done' ? 'verified' : 'partial', checks: [] },
        runId: run.agentRunId || result.agentRunId || null,
        agentRunId: run.agentRunId || result.agentRunId || null,
        agentToolRunId: run.runId || runId,
        agentStatus: run.status,
        wait: null,
        model: message.model,
      };
      state.activeAgentToolRunId = null;
      renderChat();
      return;
    }
    message.note = '正在执行开发任务…（' + String(run.status || 'running') + '）';
    renderChat();
    await new Promise((resolve, reject) => {
      const finish = () => {
        signal?.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(new DOMException('已停止', 'AbortError'));
      };
      const timer = setTimeout(finish, 900);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  throw new DOMException('已停止', 'AbortError');
}

async function handleAgentWaitAction(button) {
  if (state.askBusy) return;
  const messageElement = button.closest('.msg');
  const message = state.messages.find((item) => item.id === messageElement?.dataset.msgId);
  const wait = message?.result?.wait;
  if (!message || !wait) return;
  const action = button.dataset.agentWaitAction;
  const runId = message.result.agentToolRunId || wait.runId;
  button.disabled = true;
  state.askBusy = true;
  const controller = new AbortController();
  state.askAbort = controller;
  updateSendState();
  try {
    if (action === 'deny') {
      await api('/api/agent-tools/wait/deny', {
        method: 'POST',
        body: JSON.stringify({
          root: state.root,
          idempotencyKey: crypto.randomUUID(),
          runId,
          waitId: wait.waitId,
          reason: '用户在工作台拒绝了该操作。',
        }),
        signal: controller.signal,
      });
      message.result.wait = null;
      message.result.agentStatus = 'denied';
      message.result.answer += '\n\n已按你的选择拒绝该操作，Agent 不会继续执行。';
      message.result.verification = { status: 'blocked', checks: [] };
      message.status = 'done';
      renderChat();
      return;
    }

    const decisions = wait.approvalKind === 'apply'
      ? (wait.proposal?.operations || []).map((operation) => ({
        operationId: operation.id,
        decision: 'accept',
      }))
      : undefined;
    const approved = await api('/api/agent-tools/wait/approve', {
      method: 'POST',
      body: JSON.stringify({
        root: state.root,
        idempotencyKey: crypto.randomUUID(),
        runId,
        waitId: wait.waitId,
        ...(decisions ? { decisions } : {}),
      }),
      signal: controller.signal,
    });
    const toolResult = approved.toolResult ?? approved;
    message.result.wait = null;
    message.result.agentStatus = 'running';
    message.status = 'loading';
    message.note = '操作已批准，正在根据执行结果继续完成任务…';
    renderChat();
    message.devIterations = (message.devIterations || 0) + 1;
    if (message.devIterations > 6) {
      message.status = 'done';
      message.result.agentStatus = 'partial';
      message.result.answer += '\n\n已达到自动续作轮数上限。你可以继续发送“继续”，让 StarNight 根据当前结果接着处理。';
      message.result.toolResult = toolResult;
      return;
    }
    const continuation = '继续完成原始开发任务：\n' + (message.originalQuestion || '')
      + '\n\n上一轮已由用户批准并执行操作（' + wait.approvalKind + '，' + (wait.commandSummary || wait.tool) + '）。'
      + '\n工具执行结果：\n' + JSON.stringify(toolResult).slice(0, 18000)
      + '\n\n请基于该结果继续完成任务，不要重复已经成功完成的操作；必要时继续读取、修改、构建和测试。';
    await runDeveloperTask(message, continuation, runId, controller.signal);
  } catch (error) {
    if (error.name === 'AbortError') {
      message.status = 'stopped';
      message.error = '已停止等待或继续开发任务。';
    } else {
      message.status = 'error';
      message.error = error.message;
    }
  } finally {
    state.askAbort = null;
    state.askBusy = false;
    updateSendState();
    renderChat();
    refreshStatus({ quiet: true });
  }
}

function parseRememberIntent(text) {
  const patterns = [
    /^(?:请)?记住[:：,，\s]+([\s\S]+)$/,
    /^remember(?: that)?[:,]?\s+([\s\S]+)$/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match && match[1].trim()) return match[1].trim();
  }
  return null;
}

async function rememberFromChat(original, content) {
  try {
    const data = await api('/api/memory', {
      method: 'POST',
      body: JSON.stringify({
        root: state.root,
        action: 'remember',
        content,
        type: 'fact',
        supersedeExisting: true,
      }),
    });
    state.messages.push({
      id: `u${Date.now()}`,
      role: 'user',
      text: original,
      quote: null,
      time: timeNow(),
    });
    state.messages.push({
      id: `m${Date.now()}`,
      role: 'assistant',
      status: 'memory',
      content: data.memory.content,
      conflict: Boolean(data.conflict),
      time: timeNow(),
    });
    renderChat();
    toast(
      data.conflict ? '已记住并替换同主题旧结论' : '已写入项目记忆',
      '下一次提问会作为记忆注入。',
      'success',
    );
  } catch (err) {
    toast('记忆写入失败', err.message, 'warn');
  }
}

async function sendMessage(rawText, { quote = null } = {}) {
  const text = String(rawText ?? '').trim();
  if ((!text && !quote) || state.askBusy) return;
  if (!state.root) {
    toast('先打开一个项目', '', 'warn');
    openRootDialog();
    return;
  }

  const remembered = parseRememberIntent(text);
  if (remembered && !quote) {
    el.composerInput.value = '';
    el.composerInput.style.height = 'auto';
    updateSendState();
    await rememberFromChat(text, remembered);
    return;
  }

  const history = state.messages
    .filter((message) => (
      message.role === 'user'
      || (message.role === 'assistant' && message.result?.answer)
    ))
    .slice(-6)
    .map((message) => ({
      role: message.role,
      content: message.role === 'user' ? message.text : message.result.answer,
    }));

  const userMessage = { id: `u${Date.now()}`, role: 'user', text, quote, time: timeNow() };
  state.messages.push(userMessage);
  const assistant = {
    id: `a${Date.now()}`,
    role: 'assistant',
    status: 'loading',
    model: modelLabel(),
    time: timeNow(),
  };
  state.messages.push(assistant);

  state.pendingQuote = null;
  el.pendingQuote.innerHTML = '';
  el.composerInput.value = '';
  el.composerInput.style.height = 'auto';
  state.askBusy = true;
  updateSendState();
  renderPendingQuote();
  renderContextChips();
  renderChat();

  const payload = {
    root: state.root,
    question: buildQuestion(text, quote),
    provider: state.provider,
    model: state.provider === 'mock' ? 'mock' : state.model,
    history,
  };
  if (state.mode === 'file' && state.activeTab) payload.file = state.activeTab;

  const controller = new AbortController();
  state.askAbort = controller;
  try {
    assistant.streamText = '';
    if (state.developerMode) {
      const transcript = history.map((item) => (item.role === 'user' ? '用户：' : 'StarNight：') + item.content).join('\n\n');
      assistant.originalQuestion = payload.question;
      assistant.devIterations = 0;
      const developerQuestion = transcript
        ? '以下是当前对话上下文：\n' + transcript + '\n\n当前开发任务：\n' + payload.question
        : payload.question;
      await runDeveloperTask(assistant, developerQuestion, null, controller.signal);
    } else {
      const data = await requestAskStream(payload, (delta) => {
        assistant.streamText += delta;
        paintStream(assistant);
      }, 0, controller.signal);
      assistant.status = 'done';
      assistant.result = data;
      assistant.time = timeNow();
      if (data.indexed) {
        toast('已自动索引', `${data.indexed.indexed} 个文件 / ${data.indexed.chunks} 个片段。`);
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      assistant.status = 'stopped';
      assistant.error = '已停止生成';
    } else {
      assistant.status = 'error';
      assistant.error = err.message;
    }
  } finally {
    state.askAbort = null;
    state.askBusy = false;
    updateSendState();
    renderChat();
    refreshStatus({ quiet: true });
  }
}

const MEMORY_STATUS_LABELS = {
  active: '已启用',
  proposed: '待确认',
  rejected: '已忽略',
  archived: '已归档',
  superseded: '已替代',
  needs_review: '待复核',
};

function renderMemories(memories) {
  if (!memories.length) {
    el.memoryList.innerHTML = '<div class="empty-small">还没有记忆。保存一条后，下一次回答会优先参考它。</div>';
    return;
  }
  el.memoryList.innerHTML = memories.map((memory) => `
    <div class="sn-memory-row">
      <div class="sn-memory-head">
        <span class="sn-memory-status ${escapeHtml(memory.status)}">${MEMORY_STATUS_LABELS[memory.status] || memory.status}</span>
        <span class="sn-memory-type">${escapeHtml(memory.type)}</span>
        <span class="sn-run-meta">${formatTime(memory.updatedAt)}</span>
      </div>
      <div class="sn-memory-content">${escapeHtml(memory.content)}</div>
      <div class="sn-memory-actions">
        ${memory.status === 'proposed' ? `<button class="mini-btn" type="button" data-memory-action="activate" data-id="${escapeHtml(memory.id)}" title="启用">${icon('check')}</button>` : ''}
        ${memory.status === 'proposed' ? `<button class="mini-btn" type="button" data-memory-action="reject" data-id="${escapeHtml(memory.id)}" title="忽略">${icon('x')}</button>` : ''}
        ${memory.status === 'active' ? `<button class="mini-btn" type="button" data-memory-action="forget" data-id="${escapeHtml(memory.id)}" title="归档">${icon('trash')}</button>` : ''}
      </div>
    </div>`).join('');
}

async function loadMemories() {
  if (!state.root) {
    renderMemories([]);
    return;
  }
  try {
    const data = await api(`/api/memory?root=${encodeURIComponent(state.root)}&status=all`);
    renderMemories(data.memories || []);
  } catch (err) {
    el.memoryHint.textContent = err.message;
  }
}

function openMemoryDialog(prefill = '', type = 'decision') {
  if (!state.root) {
    toast('先打开一个项目', '', 'warn');
    return;
  }
  el.memoryHint.textContent = prefill
    ? '已把这条回答填入记忆，请确认或编辑后保存；记忆不是原文引用。'
    : '';
  el.memoryContent.value = prefill;
  el.memoryType.value = ['decision', 'fact', 'preference', 'glossary', 'outcome'].includes(type)
    ? type
    : 'decision';
  loadMemories();
  if (!el.memoryDialog.open) el.memoryDialog.showModal();
  el.memoryContent.focus();
}

async function saveMemory() {
  const content = el.memoryContent.value.trim();
  if (!state.root || !content) {
    el.memoryHint.textContent = '内容不能为空。';
    return;
  }
  el.memorySaveBtn.disabled = true;
  try {
    const data = await api('/api/memory', {
      method: 'POST',
      body: JSON.stringify({
        root: state.root,
        action: 'remember',
        content,
        type: el.memoryType.value,
        supersedeExisting: true,
      }),
    });
    el.memoryContent.value = '';
    el.memoryHint.textContent = data.conflict
      ? '已保存并替换同主题的旧记忆。'
      : '已保存并启用。';
    await loadMemories();
    toast('记忆已保存', '下一次提问会作为「记忆」注入，不会伪装成文件引用。', 'success');
  } catch (err) {
    el.memoryHint.textContent = err.message;
  } finally {
    el.memorySaveBtn.disabled = false;
  }
}

async function memoryAction(action, id) {
  try {
    await api('/api/memory', {
      method: 'POST',
      body: JSON.stringify({ root: state.root, action, id }),
    });
    await loadMemories();
    toast(action === 'forget' ? '记忆已归档' : '记忆已更新');
  } catch (err) {
    toast('操作失败', err.message, 'warn');
  }
}

async function exportProjectData() {
  if (!state.root) {
    toast('先打开一个项目', '', 'warn');
    return;
  }
  try {
    const data = await api(`/api/export?root=${encodeURIComponent(state.root)}`);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `startnight-${state.project?.name || 'project'}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(
      '导出完成',
      `${data.memories.length} 条记忆 · ${data.runs.length} 条 Run · ${data.documents.length} 个文档清单`,
      'success',
    );
  } catch (err) {
    toast('导出失败', err.message, 'warn');
  }
}

function importProjectData() {
  if (!state.root) {
    toast('先打开一个项目', '', 'warn');
    return;
  }
  el.importFile.value = '';
  el.importFile.click();
}

el.importFile.addEventListener('change', async () => {
  const file = el.importFile.files?.[0];
  if (!file) return;
  try {
    const packageData = JSON.parse(await file.text());
    const result = await api('/api/import', {
      method: 'POST',
      body: JSON.stringify({ root: state.root, package: packageData }),
    });
    toast(
      '导入完成',
      `记忆 ${result.memoriesImported} 条（重复 ${result.memoriesDuplicate}，冲突 ${result.memoriesConflict}）· 规则 ${result.rulesWritten ? '已写入' : '未变'}`,
      'success',
    );
    await refreshStatus({ quiet: true });
    if (el.memoryDialog.open) await loadMemories();
  } catch (err) {
    toast('导入失败', err.message, 'warn');
  }
});

async function loadSession() {
  if (!state.root || state.messages.length) return;
  try {
    const data = await api(
      `/api/session?root=${encodeURIComponent(state.root)}&since=${state.sessionSince || 0}&limit=10`,
    );
    if (!data.runs?.length) return;
    state.messages = data.runs.flatMap((run) => {
      const messages = [{
        id: `u-${run.id}`,
        role: 'user',
        text: run.question,
        quote: null,
        time: formatTime(run.startedAt),
      }];
      if (run.answer) {
        messages.push({
          id: `a-${run.id}`,
          role: 'assistant',
          status: 'done',
          model: run.model,
          time: formatTime(run.finishedAt || run.startedAt),
          result: {
            runId: run.id,
            answer: run.answer,
            verification: run.verification || { status: 'failed', reasons: [] },
            citations: [],
            evidence: [],
            model: run.model,
          },
        });
      }
      return messages;
    });
    renderChat();
  } catch {
    // Session restore is best-effort; the project itself still works.
  }
}

function newChat() {
  state.messages = [];
  state.pendingQuote = null;
  state.sessionSince = Date.now();
  localStorage.setItem(`startnight.since:${state.root}`, String(state.sessionSince));
  el.pendingQuote.innerHTML = '';
  renderChat();
  renderContextChips();
  updateSendState();
}

/* ---------- drawer ---------- */

function toggleDrawer(open = !el.taskDrawer.classList.contains('open')) {
  el.taskDrawer.classList.toggle('open', open);
  el.taskDrawer.setAttribute('aria-hidden', open ? 'false' : 'true');
  if (open) renderDrawer();
}

function formatTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function renderJobCard(job) {
  if (!job) return '<div class="empty-small">还没有索引任务</div>';
  const running = job.state === 'running';
  const total = job.progress?.total || 0;
  const done = job.progress?.index || 0;
  const pct = running ? (total ? Math.round((done / total) * 100) : 0) : 100;
  const stateText = {
    running: '索引中',
    done: '已完成',
    error: '失败',
    interrupted: '中断',
    cancelled: '已取消',
    idle: '空闲',
  }[job.state] || job.state;
  const dotClass = running
    ? 'busy'
    : ['error', 'interrupted'].includes(job.state) ? 'warn' : job.state === 'cancelled' ? '' : 'ok';
  return `
    <div class="sn-queue-card">
      <div class="sn-queue-head">
        <span class="status-dot ${dotClass}"></span>
        <strong>${stateText}</strong>
        <span class="sn-run-meta">${done}/${total}</span>
        <span class="sn-run-meta" style="margin-left:auto">${formatTime(job.startedAt)}</span>
        ${running ? `<button class="mini-btn sn-cancel-index" type="button" data-cancel-index title="取消索引">${icon('x')}</button>` : ''}
      </div>
      <div class="sn-queue-track"><span style="width:${pct}%"></span></div>
      <div class="sn-queue-sub">${escapeHtml(job.progress?.file || (job.stats ? `${job.stats.files} 文件 / ${job.stats.chunks} 片段 / 错误 ${job.stats.errors}` : (job.error || '等待开始')))}</div>
    </div>`;
}

function runRow(run) {
  return `
    <button class="sn-run-row" type="button" data-run="${escapeHtml(run.id)}" title="${escapeHtml(run.question)}">
      <span class="sn-run-q">${escapeHtml(run.question)}</span>
      <span class="sn-run-meta">${formatTime(run.started_at)}</span>
      <span class="sn-run-state ${escapeHtml(run.status)}">${escapeHtml(run.status)}</span>
    </button>`;
}

function renderDrawer() {
  const running = state.indexJob?.state === 'running' ? 1 : 0;
  const counts = state.project?.counts;
  el.drawerCount.textContent = String(running);
  el.drawerSummary.innerHTML = counts
    ? `<span class="summary-chip">${counts.files} 文件</span><span class="summary-chip">${counts.chunks} 片段</span>`
    : '<span class="summary-chip">未索引</span>';
  el.jobList.innerHTML = `
    <div class="sn-job-list">
      <div class="sn-drawer-section">索引任务</div>
      ${renderJobCard(state.indexJob)}
      <div class="sn-drawer-section">最近会话</div>
      ${state.runs.length
        ? state.runs.map(runRow).join('')
        : '<div class="empty-small">还没有提问记录</div>'}
    </div>`;
}

/* ---------- trace ---------- */

async function openTrace(runId) {
  if (!state.root || !runId) return;
  el.traceBody.innerHTML = '<div class="loading-line"><span class="spinner"></span>正在读取 Trace…</div>';
  if (!el.traceDialog.open) el.traceDialog.showModal();
  try {
    const trace = await api(`/api/trace?root=${encodeURIComponent(state.root)}&runId=${encodeURIComponent(runId)}`);
    const run = trace.run;
    const duration = run.finished_at && run.started_at ? run.finished_at - run.started_at : null;
    const steps = trace.steps.map((step) => {
      const stepDuration = step.finished_at && step.started_at ? step.finished_at - step.started_at : null;
      return `
        <details class="sn-trace-step">
          <summary><strong>${escapeHtml(step.kind)}</strong><span>#${step.ordinal}${stepDuration != null ? ` · ${stepDuration}ms` : ''}</span></summary>
          <pre class="sn-trace-pre">${escapeHtml(JSON.stringify({ input: step.input, output: step.output }, null, 2))}</pre>
        </details>`;
    }).join('');
    const citations = trace.citations.length ? `
      <details class="sn-trace-step">
        <summary><strong>citations</strong><span>${trace.citations.length} 条</span></summary>
        <pre class="sn-trace-pre">${escapeHtml(JSON.stringify(trace.citations, null, 2))}</pre>
      </details>` : '';
    el.traceBody.innerHTML = `
      <div class="sn-trace-summary">
        <span class="sn-trace-chip">${escapeHtml(run.status)}</span>
        <span class="sn-trace-chip">${escapeHtml(run.model || '')}</span>
        ${duration != null ? `<span class="sn-trace-chip">${duration}ms</span>` : ''}
      </div>
      <p class="sn-note">${escapeHtml(run.question)}</p>
      ${steps}
      ${citations}`;
  } catch (err) {
    el.traceBody.innerHTML = `<div class="empty-small sn-bad">${escapeHtml(err.message)}</div>`;
  }
}

/* ---------- palette ---------- */

const COMMANDS = [
  { id: 'index', title: '更新索引', desc: '后台解析项目并写入本地索引', icon: 'refresh', run: () => startIndex() },
  { id: 'project', title: '打开项目文件夹', desc: '切换当前项目', icon: 'folder-open', run: () => openRootDialog() },
  { id: 'new-chat', title: '新建会话', desc: '清空当前对话', icon: 'plus', run: () => newChat() },
  { id: 'theme', title: '切换主题', desc: '深色 / 浅色', icon: 'moon', run: () => toggleTheme() },
  { id: 'settings', title: '打开设置', desc: '模型与存储', icon: 'settings', run: () => openSettings() },
  { id: 'drawer', title: '任务队列', desc: '索引任务与最近会话', icon: 'tasks', run: () => toggleDrawer(true) },
  { id: 'memory', title: '项目记忆…', desc: '查看、启用、归档跨会话结论', icon: 'book', run: () => openMemoryDialog() },
  { id: 'export', title: '导出项目资料…', desc: '规则、记忆、Run 与文档清单（不含源文件）', icon: 'download', run: () => exportProjectData() },
  { id: 'import', title: '导入项目资料…', desc: '恢复规则与记忆；索引按需重建', icon: 'download', run: () => importProjectData() },
];

function paletteItems(query) {
  const q = query.trim().toLowerCase();
  const commands = COMMANDS
    .filter((command) => !q || command.title.toLowerCase().includes(q) || command.desc.includes(q))
    .map((command) => ({ type: 'command', ...command }));
  const content = (state.paletteContent || []).map((item) => ({
    type: 'content',
    ...item,
    title: item.quote,
    desc: `${item.file}:${item.locator}`,
  }));
  const files = state.files
    .filter((file) => !q || file.rel_path.toLowerCase().includes(q))
    .slice(0, q ? 40 : 24)
    .map((file) => ({ type: 'file', rel: file.rel_path, title: basename(file.rel_path), desc: file.rel_path }));
  return [...commands, ...content, ...files];
}

function renderPalette() {
  state.paletteItems = paletteItems(el.paletteInput.value);
  if (!state.paletteItems.length) {
    el.paletteResults.innerHTML = '<div class="palette-empty">没有匹配项</div>';
    return;
  }
  state.paletteIndex = Math.min(state.paletteIndex, state.paletteItems.length - 1);
  const commandItems = state.paletteItems.filter((item) => item.type === 'command');
  const contentItems = state.paletteItems.filter((item) => item.type === 'content');
  const fileItems = state.paletteItems.filter((item) => item.type === 'file');
  const renderItem = (item) => {
    const index = state.paletteItems.indexOf(item);
    const itemIcon = item.type === 'file'
      ? iconFor(item.rel)
      : item.type === 'content' ? 'search' : item.icon;
    return `
      <button class="palette-item${index === state.paletteIndex ? ' selected' : ''}" type="button"
        data-palette-index="${index}" data-kind="${item.type}">
        <span class="pi-icon">${icon(itemIcon)}</span>
        <span class="pi-main">
          <span class="pi-title">${escapeHtml(item.title)}</span>
          <span class="pi-desc">${escapeHtml(item.desc)}</span>
        </span>
        ${item.type === 'command' ? '<kbd>↵</kbd>' : ''}
      </button>`;
  };
  el.paletteResults.innerHTML = [
    commandItems.length ? `<div class="palette-group">命令</div>${commandItems.map(renderItem).join('')}` : '',
    contentItems.length ? `<div class="palette-group">内容</div>${contentItems.map(renderItem).join('')}` : '',
    fileItems.length ? `<div class="palette-group">文件</div>${fileItems.map(renderItem).join('')}` : '',
  ].join('');
  const selected = el.paletteResults.querySelector('.palette-item.selected');
  if (selected) selected.scrollIntoView({ block: 'nearest' });
}

function openPalette(prefill = '') {
  el.paletteBackdrop.classList.add('open');
  el.paletteInput.value = prefill;
  state.paletteIndex = 0;
  state.paletteContent = [];
  clearTimeout(state.paletteSearchTimer);
  renderPalette();
  el.paletteInput.focus();
  if (prefill.trim().length >= 2) scheduleContentSearch(prefill);
}

function closePalette() {
  el.paletteBackdrop.classList.remove('open');
  clearTimeout(state.paletteSearchTimer);
  state.paletteSearchTimer = null;
}

function scheduleContentSearch(value) {
  clearTimeout(state.paletteSearchTimer);
  const query = value.trim();
  if (!state.root || query.length < 2) {
    state.paletteContent = [];
    renderPalette();
    return;
  }
  state.paletteSearchTimer = setTimeout(async () => {
    try {
      const data = await api(
        `/api/search?root=${encodeURIComponent(state.root)}&q=${encodeURIComponent(query)}&limit=8`,
      );
      if (el.paletteInput.value.trim() !== query) return;
      state.paletteContent = data.results || [];
      state.paletteIndex = 0;
      renderPalette();
    } catch {
      // A failed search must not break file/command results.
    }
  }, 250);
}

function runPaletteItem(item) {
  if (!item) return;
  closePalette();
  if (item.type === 'command') item.run();
  else if (item.type === 'content') openFile(item.file, item.locator || '');
  else openFile(item.rel);
}

/* ---------- popover ---------- */

function closePopover() {
  el.popover.classList.remove('open');
  el.popover.innerHTML = '';
}

function showPopover(anchor, html, onPick) {
  el.popover.innerHTML = html;
  el.popover.classList.add('open');
  const rect = anchor.getBoundingClientRect();
  const width = el.popover.offsetWidth;
  const height = el.popover.offsetHeight;
  let left = rect.right - width;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  el.popover.style.left = `${left}px`;
  el.popover.style.top = `${top}px`;
  el.popover.onclick = (event) => {
    const target = event.target.closest('[data-pop]');
    if (!target) return;
    onPick?.(target, event);
  };
}

function openModelPopover(anchor) {
  const modelButton = (name) => `
    <button class="pop-item${state.provider !== 'mock' && state.model === name ? ' active' : ''}" type="button" data-pop="model" data-model="${escapeHtml(name)}">
      <span class="pop-icon">${icon('cpu')}</span>
      <span class="pop-main"><span class="pop-title">${escapeHtml(name)}</span></span>
      ${state.provider !== 'mock' && state.model === name ? `<span class="pop-check">${icon('check')}</span>` : ''}
    </button>`;

  const html = `
    <div class="pop-label">模型来源</div>
    <button class="pop-item${state.provider === 'ollama' ? ' active' : ''}" type="button" data-pop="provider" data-provider="ollama">
      <span class="pop-icon">${icon('cpu')}</span>
      <span class="pop-main"><span class="pop-title">Ollama · 本地</span><span class="pop-desc">数据不出本机</span></span>
      ${state.provider === 'ollama' ? `<span class="pop-check">${icon('check')}</span>` : ''}
    </button>
    <button class="pop-item${state.provider === 'mock' ? ' active' : ''}" type="button" data-pop="provider" data-provider="mock">
      <span class="pop-icon">${icon('sparkles')}</span>
      <span class="pop-main"><span class="pop-title">Mock · 离线演示</span><span class="pop-desc">只验证引用链路，不生成归纳</span></span>
      ${state.provider === 'mock' ? `<span class="pop-check">${icon('check')}</span>` : ''}
    </button>
    <div class="pop-sep"></div>
    <div class="pop-label">本地模型</div>
    ${state.models.length
      ? state.models.map(modelButton).join('')
      : '<div class="empty-small">未检测到 Ollama 模型</div>'}
    <button class="pop-item" type="button" data-pop="settings">
      <span class="pop-icon">${icon('settings')}</span>
      <span class="pop-main"><span class="pop-title">更多设置…</span></span>
    </button>`;

  showPopover(anchor, html, async (target) => {
    if (target.dataset.pop === 'provider') {
      state.provider = target.dataset.provider;
      if (state.provider === 'mock') {
        saveModelSettings();
        closePopover();
        renderStatus();
        return;
      }
      saveModelSettings();
      await loadModels();
      openModelPopover(anchor);
      return;
    }
    if (target.dataset.pop === 'model') {
      state.provider = 'ollama';
      state.model = target.dataset.model;
      saveModelSettings();
      closePopover();
      renderStatus();
      return;
    }
    if (target.dataset.pop === 'settings') {
      closePopover();
      openSettings();
    }
  });
}

function saveModelSettings() {
  localStorage.setItem('startnight.provider', state.provider);
  localStorage.setItem('startnight.model', state.model);
  renderStatus();
}

async function loadModels() {
  try {
    const data = await api('/api/models');
    state.models = data.models || [];
  } catch {
    state.models = [];
  }
  return state.models;
}

/* ---------- settings ---------- */

const POLICY_LABELS = { allow: '允许', ask: '需审批', deny: '拒绝' };

async function fillSettings() {
  el.settingsProvider.value = state.provider;
  el.settingsModel.value = state.model;
  el.settingsModel.disabled = state.provider === 'mock';
  const counts = state.project?.counts;
  el.settingsFacts.innerHTML = `
    <div>项目：<code>${escapeHtml(state.project?.root || '未打开')}</code></div>
    <div>索引：<code>${counts ? `${counts.files} 文件 / ${counts.chunks} 片段` : '未索引'}</code></div>
    <div>数据库：<code>${escapeHtml(state.project?.dbPath || '.startnight/startnight.db')}</code></div>
    <div>说明：索引与会话只写入项目下的 <code>.startnight/</code>；不写项目源文件、不访问外网。</div>`;

  if (window.startnight?.isDesktop) {
    try {
      const info = await window.startnight.getInfo();
      el.settingsFacts.insertAdjacentHTML(
        'beforeend',
        `<div>运行环境：<code>Electron ${escapeHtml(info.electronVersion)} · Chrome ${escapeHtml(info.chromeVersion)}</code></div>`,
      );
    } catch {
      el.settingsFacts.insertAdjacentHTML('beforeend', '<div>运行环境：<code>Electron（信息不可用）</code></div>');
    }
  } else {
    el.settingsFacts.insertAdjacentHTML('beforeend', '<div>运行环境：<code>浏览器工作台</code></div>');
  }

  if (!state.root) {
    el.toolsFacts.innerHTML = '<div class="sn-tools-title">工具边界（ToolGateway）</div><div>打开项目后显示。</div>';
    return;
  }
  try {
    const data = await api(`/api/tools?root=${encodeURIComponent(state.root)}`);
    el.toolsFacts.innerHTML = `
      <div class="sn-tools-title">工具边界（ToolGateway · M0-A）</div>
      ${data.tools.map((tool) => `
        <div class="sn-tool-row">
          <code>${escapeHtml(tool.name)}</code>
          <span class="sn-tool-policy ${escapeHtml(tool.policy)}">${POLICY_LABELS[tool.policy] || tool.policy}</span>
          <span class="sn-tool-desc">${escapeHtml(tool.description)}</span>
        </div>`).join('')}
      <div class="sn-tools-note">文件读取经过工作区路径校验与审计；外部网络默认关闭，写入需要审批。最近调用 ${data.calls.length} 条。</div>`;
  } catch (err) {
    el.toolsFacts.innerHTML = `<div class="sn-tools-title">工具边界</div><div>${escapeHtml(err.message)}</div>`;
  }
}

function openSettings() {
  fillSettings();
  if (!el.settingsDialog.open) el.settingsDialog.showModal();
}

function saveSettings() {
  state.provider = el.settingsProvider.value === 'mock' ? 'mock' : 'ollama';
  state.model = el.settingsModel.value.trim() || 'qwen3:30b-a3b';
  saveModelSettings();
  el.settingsDialog.close();
  toast('设置已保存', state.provider === 'mock' ? '使用离线 Mock' : `使用 ${state.model}`, 'success');
}

/* ---------- theme ---------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('startnight.theme', theme);
  el.themeBtn.innerHTML = icon(theme === 'dark' ? 'moon' : 'sun');
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
}

/* ---------- selection ---------- */

function hideSelection() {
  state.selection = null;
  el.selectionToolbar.classList.remove('show');
}

function captureSelection() {
  if (!state.activeTab) return;
  const selection = window.getSelection();
  const text = String(selection ?? '').trim();
  if (!text || text.length < 2) {
    hideSelection();
    return;
  }
  if (!selection.anchorNode || !el.previewViewport.contains(selection.anchorNode)) {
    hideSelection();
    return;
  }
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  const node = range.startContainer.nodeType === 1
    ? range.startContainer
    : range.startContainer.parentElement;
  const lineEl = node?.closest?.('[data-line]');
  const pageEl = node?.closest?.('[data-page]');
  const locator = pageEl ? `p${pageEl.dataset.page}` : lineEl ? lineEl.dataset.line : '';

  state.selection = { text: text.slice(0, 2000), file: state.activeTab, locator };
  el.stCount.textContent = `已选 ${text.length} 字`;
  el.stLocator.textContent = locator ? `${state.activeTab}:${locator}` : state.activeTab;
  el.selectionToolbar.classList.add('show');

  const width = el.selectionToolbar.offsetWidth || 320;
  const height = el.selectionToolbar.offsetHeight || 64;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  let top = rect.top - height - 8;
  if (top < 8) top = rect.bottom + 8;
  el.selectionToolbar.style.left = `${left}px`;
  el.selectionToolbar.style.top = `${top}px`;
}

function applySelectionAction(action) {
  const selection = state.selection;
  if (!selection) return;
  const quote = {
    text: selection.text,
    file: selection.file,
    locator: selection.locator ? formatLocator(selection.locator) : '',
  };
  state.pendingQuote = quote;
  renderPendingQuote();
  renderContextChips();
  updateSendState();
  hideSelection();
  window.getSelection()?.removeAllRanges();

  if (action === 'ask') {
    el.composerInput.focus();
    return;
  }
  const prompts = {
    explain: '请解释这段内容。',
    translate: '请把这段内容翻译成中文（若原文是中文则翻译成英文）。',
    summarize: '请总结这段内容的要点。',
  };
  sendMessage(prompts[action] || '请解释这段内容。', { quote });
}

function openProjectCommandDialog() {
  if (!state.root) {
    toast('请先打开项目', '运行命令需要一个已授权的项目目录。', 'warn');
    openRootDialog();
    return;
  }
  el.projectCommandOutput.textContent = '尚未执行命令。';
  el.projectCommandSendBtn.disabled = true;
  el.projectCommandExecutable.value = 'npm';
  el.projectCommandArgs.value = 'run\nbuild';
  el.projectCommandCwd.value = '.';
  if (!el.commandDialog.open) el.commandDialog.showModal();
  el.projectCommandExecutable.focus();
}

async function runProjectCommandFromWorkbench() {
  if (!state.root) return toast('请先打开项目', '', 'warn');
  const command = el.projectCommandExecutable.value.trim();
  if (!command) return toast('请填写可执行程序', '', 'warn');
  const args = el.projectCommandArgs.value.split(/\r?\n/).filter((value) => value.length > 0);
  el.projectCommandRunBtn.disabled = true;
  el.projectCommandSendBtn.disabled = true;
  el.projectCommandOutput.textContent = '正在执行……';
  try {
    const response = await api('/api/project/command', {
      method: 'POST',
      body: JSON.stringify({
        root: state.root,
        confirm: true,
        command,
        args,
        cwd: el.projectCommandCwd.value.trim() || '.',
        timeoutMs: 600000,
        maxOutputBytes: 512 * 1024,
      }),
    });
    const resultContent = response.result?.data?.content;
    if (!resultContent) throw new Error(response.result?.error?.message || '命令没有返回执行结果。');
    const status = resultContent.success ? '成功' : '失败';
    const output = [
      '[StarNight] ' + status + ' · exit=' + resultContent.exitCode + ' · ' + resultContent.durationMs + ' ms',
      '',
      '--- stdout ---',
      resultContent.stdout || '(空)',
      '',
      '--- stderr ---',
      resultContent.stderr || '(空)',
      resultContent.stdoutTruncated || resultContent.stderrTruncated ? '\n[输出已截断]' : '',
    ].filter(Boolean).join('\n');
    el.projectCommandOutput.textContent = output;
    el.projectCommandSendBtn.disabled = false;
    el.projectCommandSendBtn.dataset.result = output.slice(0, 24000);
    toast(resultContent.success ? '命令执行完成' : '命令执行失败', '退出码 ' + resultContent.exitCode, resultContent.success ? 'success' : 'warn');
  } catch (error) {
    el.projectCommandOutput.textContent = error.message;
    toast('命令执行失败', error.message, 'warn');
  } finally {
    el.projectCommandRunBtn.disabled = false;
  }
}

/* ---------- events ---------- */

el.projectSwitchBtn.addEventListener('click', openRootDialog);
el.projectSwitcher.addEventListener('click', openRootDialog);
el.newProjectBtn.addEventListener('click', openRootDialog);
el.projectCommandBtn?.addEventListener('click', openProjectCommandDialog);
el.projectCommandRunBtn?.addEventListener('click', runProjectCommandFromWorkbench);
el.projectCommandSendBtn?.addEventListener('click', () => {
  const result = el.projectCommandSendBtn.dataset.result || '';
  if (!result) return;
  el.composerInput.value = '请根据以下项目构建/测试结果分析问题，并提出或实施修复：\n\n' + result;
  updateSendState();
  el.commandDialog.close();
  el.composerInput.focus();
});
el.railProjectBtn.addEventListener('click', openRootDialog);
el.emptyOpenBtn?.addEventListener('click', openRootDialog);
el.emptyPaletteBtn?.addEventListener('click', () => openPalette());

el.rootOpenBtn.addEventListener('click', () => openRoot(el.rootInput.value));
el.recentProjects.addEventListener('click', (event) => {
  const remove = event.target.closest('[data-remove-recent]');
  if (remove) {
    event.stopPropagation();
    state.recent = state.recent.filter((item) => item.root !== remove.dataset.removeRecent);
    localStorage.setItem('startnight.recent', JSON.stringify(state.recent));
    renderRecentProjects();
    return;
  }
  const item = event.target.closest('[data-recent]');
  if (item) openRoot(item.dataset.recent);
});
el.gitParentBrowseBtn?.addEventListener('click', async () => {
  try {
    const result = await window.startnight?.chooseFolder();
    if (result?.folderPath) el.gitParentRoot.value = result.folderPath;
  } catch (error) {
    toast('选择目录失败', error.message);
  }
});

el.gitCloneBtn?.addEventListener('click', async () => {
  const parentRoot = el.gitParentRoot.value.trim();
  const repositoryUrl = el.gitRepoUrl.value.trim();
  const folderName = el.gitFolderName.value.trim();
  if (!parentRoot) {
    toast('请选择导入父目录', '需要先指定仓库克隆到哪个本地目录。');
    return;
  }
  if (!repositoryUrl) {
    toast('请填写 HTTPS 仓库地址');
    return;
  }
  el.gitCloneBtn.disabled = true;
  el.gitImportStatus.textContent = '正在克隆仓库，请稍候…';
  try {
    const response = await api('/api/project/import/git', {
      method: 'POST',
      body: JSON.stringify({ parentRoot, repositoryUrl, folderName, confirm: true }),
    });
    if (response.result?.status !== 'succeeded' || response.result?.data?.content?.success !== true) {
      const content = response.result?.data?.content;
      throw new Error(content?.stderr || response.result?.error?.message || 'Git 克隆未成功。');
    }
    el.gitImportStatus.textContent = '克隆完成，正在打开项目…';
    el.rootInput.value = response.targetRoot;
    await openRoot(response.targetRoot);
    toast('项目导入成功', response.targetRoot);
    el.gitRepoUrl.value = '';
    el.gitFolderName.value = '';
    el.gitParentRoot.value = '';
    el.gitImportStatus.textContent = '';
  } catch (error) {
    el.gitImportStatus.textContent = error.message;
    toast('项目导入失败', error.message);
  } finally {
    el.gitCloneBtn.disabled = false;
  }
});

el.rootBrowseBtn?.addEventListener('click', async () => {
  try {
    const result = await window.startnight?.chooseFolder();
    if (result?.path) {
      el.rootInput.value = result.path;
      await openRoot(result.path);
    }
  } catch (err) {
    toast('选择文件夹失败', err.message, 'warn');
  }
});
el.rootInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    openRoot(el.rootInput.value);
  }
});

el.indexBtn.addEventListener('click', toggleIndex);
el.drawerIndexBtn.addEventListener('click', toggleIndex);
el.queueBtn.addEventListener('click', () => toggleDrawer());
el.railTasksBtn.addEventListener('click', () => toggleDrawer());
el.statusIndexBtn.addEventListener('click', () => toggleDrawer(true));
el.statusQueueBtn.addEventListener('click', () => toggleDrawer(true));
el.drawerCloseBtn.addEventListener('click', () => toggleDrawer(false));
el.chatHistoryBtn.addEventListener('click', () => toggleDrawer(true));

el.themeBtn.addEventListener('click', toggleTheme);
el.settingsBtn.addEventListener('click', openSettings);
el.statusModelBtn.addEventListener('click', () => openModelPopover(el.statusModelBtn));
el.modelPill.addEventListener('click', () => openModelPopover(el.modelPill));

el.fileSearch.addEventListener('input', renderTree);
el.collapseTreeBtn.addEventListener('click', () => {
  const folders = allFolderPaths();
  if (!folders.length) return;
  if (folders.some((path) => !state.collapsed.has(path))) {
    folders.forEach((path) => state.collapsed.add(path));
  } else {
    state.collapsed.clear();
  }
  renderTree();
});
el.treePaletteBtn.addEventListener('click', () => openPalette());
el.commandTrigger.addEventListener('click', () => openPalette());

async function openRulesDialog() {
  if (!state.root) {
    toast('先打开一个项目', '', 'warn');
    return;
  }
  el.rulesHint.textContent = '加载中…';
  el.rulesContent.value = '';
  if (!el.rulesDialog.open) el.rulesDialog.showModal();
  try {
    const data = await api(`/api/rules?root=${encodeURIComponent(state.root)}`);
    el.rulesContent.value = data.content || '';
    el.rulesHint.textContent = data.exists
      ? '规则会注入每次问答的 System Prompt；保存后立即生效。'
      : '还没有规则。保存后会创建 .startnight/rules.md。';
  } catch (err) {
    el.rulesHint.textContent = err.message;
  }
  el.rulesContent.focus();
}

async function saveRules() {
  el.rulesSaveBtn.disabled = true;
  try {
    const data = await api('/api/rules', {
      method: 'POST',
      body: JSON.stringify({ root: state.root, content: el.rulesContent.value }),
    });
    el.rulesHint.textContent = `已保存 ${data.bytes} 字节。下一次提问生效。`;
    toast('项目规则已保存', '.startnight/rules.md', 'success');
  } catch (err) {
    el.rulesHint.textContent = err.message;
  } finally {
    el.rulesSaveBtn.disabled = false;
  }
}

el.rulesBtn.addEventListener('click', openRulesDialog);
el.rulesSaveBtn.addEventListener('click', saveRules);

el.fileTree.addEventListener('click', (event) => {
  const folder = event.target.closest('[data-folder]');
  if (folder) {
    const path = folder.dataset.folder;
    if (state.collapsed.has(path)) state.collapsed.delete(path);
    else state.collapsed.add(path);
    renderTree();
    return;
  }
  const file = event.target.closest('[data-file]');
  if (file) openFile(file.dataset.file);
});

el.tabs.addEventListener('click', (event) => {
  const close = event.target.closest('[data-tab-close]');
  if (close) {
    event.stopPropagation();
    closeTab(close.dataset.tabClose);
    return;
  }
  if (event.target.closest('#tabPlusBtn')) {
    openPalette();
    return;
  }
  const tab = event.target.closest('[data-tab]');
  if (tab) openFile(tab.dataset.tab);
});

function handlePreviewAction(action) {
  if (action === 'reload') {
    state.cache.delete(state.activeTab);
    openFile(state.activeTab);
  } else if (action === 'copy-path') {
    navigator.clipboard.writeText(state.activeTab || '').then(() => toast('路径已复制。'));
  } else if (action === 'ask-file') {
    state.mode = 'file';
    renderContextChips();
    el.composerInput.focus();
  } else if (action === 'open-project') {
    openRootDialog();
  } else if (action === 'open-palette') {
    openPalette();
  }
}

el.previewToolbar.addEventListener('click', (event) => {
  const target = event.target.closest('[data-preview-action]');
  if (target) handlePreviewAction(target.dataset.previewAction);
});

el.previewViewport.addEventListener('click', (event) => {
  const target = event.target.closest('[data-preview-action]');
  if (target) {
    event.preventDefault();
    handlePreviewAction(target.dataset.previewAction);
  }
});

el.previewViewport.addEventListener('scroll', hideSelection);

el.messages.addEventListener('click', (event) => {
  const agentWaitAction = event.target.closest('[data-agent-wait-action]');
  if (agentWaitAction) {
    handleAgentWaitAction(agentWaitAction);
    return;
  }
  const cite = event.target.closest('.cite[data-file]');
  if (cite) {
    openFile(cite.dataset.file, cite.dataset.locator || '');
    return;
  }
  const suggestion = event.target.closest('[data-suggestion]');
  if (suggestion) {
    const messageId = suggestion.closest('.msg')?.dataset.msgId;
    const message = state.messages.find((item) => item.id === messageId);
    const keywords = message?.result?.searched?.keywords || [];
    if (suggestion.dataset.suggestion === 'keywords') {
      el.composerInput.value = keywords.join(' ');
      el.composerInput.focus();
      return;
    }
    if (suggestion.dataset.suggestion === 'project-scope') {
      state.mode = 'auto';
      renderContextChips();
      el.composerInput.focus();
      toast('已改为项目范围', '再问一次会检索整个项目。');
      return;
    }
    if (suggestion.dataset.suggestion === 'reindex') {
      startIndex();
    }
    return;
  }
  const action = event.target.closest('[data-msg-action]');
  if (!action) return;
  if (action.dataset.msgAction === 'trace') {
    openTrace(action.dataset.run);
    return;
  }
  if (action.dataset.msgAction === 'open-memory') {
    openMemoryDialog();
    return;
  }
  if (action.dataset.msgAction === 'remember') {
    const message = state.messages.find((item) => item.id === action.dataset.msgId);
    const answer = message?.result?.answer;
    if (answer) openMemoryDialog(answer.slice(0, 1500), 'outcome');
    return;
  }
  if (action.dataset.msgAction === 'copy') {
    const message = state.messages.find((item) => item.id === action.dataset.msgId);
    const text = message?.result?.answer;
    if (text) navigator.clipboard.writeText(text).then(() => toast('回答已复制。'));
  }
});

el.sendBtn.addEventListener('click', () => {
  if (state.askBusy) {
    stopGeneration();
    return;
  }
  sendMessage(el.composerInput.value);
});
el.composerInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage(el.composerInput.value);
  }
});
el.composerInput.addEventListener('input', () => {
  el.composerInput.style.height = 'auto';
  el.composerInput.style.height = `${Math.min(170, el.composerInput.scrollHeight)}px`;
  updateSendState();
});

el.developerModeBtn?.addEventListener('click', () => {
  state.developerMode = !state.developerMode;
  el.developerModeBtn.classList.toggle('active', state.developerMode);
  el.developerModeBtn.setAttribute('aria-pressed', String(state.developerMode));
  toast(state.developerMode ? '开发 Agent 已启用' : '已切回普通问答', state.developerMode ? '可读取、修改项目并在批准后运行构建和测试。' : '当前只进行普通问答。');
  renderContextChips();
});

el.modePill.addEventListener('click', () => {
  if (state.mode === 'auto') {
    if (!state.activeTab) {
      toast('先打开一个文件', '文件范围需要先选中左侧文件。', 'warn');
      return;
    }
    state.mode = 'file';
  } else {
    state.mode = 'auto';
  }
  renderContextChips();
});

el.contextChips.addEventListener('click', (event) => {
  const target = event.target.closest('[data-chip]');
  if (!target) return;
  if (target.dataset.chip === 'clear-quote') {
    state.pendingQuote = null;
    renderPendingQuote();
    renderContextChips();
    updateSendState();
  }
  if (target.dataset.chip === 'remove-file') {
    state.mode = 'auto';
    renderContextChips();
  }
});

el.pendingQuote.addEventListener('click', (event) => {
  if (event.target.closest('[data-chip="clear-quote"]')) {
    state.pendingQuote = null;
    renderPendingQuote();
    renderContextChips();
    updateSendState();
  }
});

el.attachBtn.addEventListener('click', () => {
  toast('附件将在 M1 开放', 'M0-A 只索引当前项目文件夹内的资料。', 'warn');
});

el.newChatBtn.addEventListener('click', newChat);
el.drawerCloseBtn.addEventListener('click', () => toggleDrawer(false));

for (const button of $$('[data-soon]')) {
  button.addEventListener('click', () => toast('尚未开放', button.dataset.soon, 'warn'));
}

el.jobList.addEventListener('click', (event) => {
  if (event.target.closest('[data-cancel-index]')) {
    cancelIndex();
    return;
  }
  const run = event.target.closest('[data-run]');
  if (run) openTrace(run.dataset.run);
});

/* palette */
el.paletteInput.addEventListener('input', () => {
  state.paletteIndex = 0;
  renderPalette();
  scheduleContentSearch(el.paletteInput.value);
});
el.paletteInput.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    state.paletteIndex = Math.min(state.paletteIndex + 1, state.paletteItems.length - 1);
    renderPalette();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    state.paletteIndex = Math.max(0, state.paletteIndex - 1);
    renderPalette();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runPaletteItem(state.paletteItems[state.paletteIndex]);
  } else if (event.key === 'Escape') {
    closePalette();
  }
});
el.paletteBackdrop.addEventListener('click', (event) => {
  if (event.target === el.paletteBackdrop) closePalette();
});
el.paletteResults.addEventListener('click', (event) => {
  const item = event.target.closest('[data-palette-index]');
  if (item) runPaletteItem(state.paletteItems[Number(item.dataset.paletteIndex)]);
});

/* dialogs */
for (const button of $$('[data-close-dialog]')) {
  button.addEventListener('click', () => document.getElementById(button.dataset.closeDialog)?.close());
}
for (const dialog of $$('dialog.sn-dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

/* settings */
el.settingsProvider.addEventListener('change', () => {
  el.settingsModel.disabled = el.settingsProvider.value === 'mock';
});
el.detectModelsBtn.addEventListener('click', async () => {
  el.modelDetectResult.textContent = '检测中…';
  const models = await loadModels();
  el.modelDetectResult.textContent = models.length
    ? `找到 ${models.length} 个：${models.join('、')}`
    : '未连接 Ollama（请先运行 ollama serve）';
});
el.settingsSaveBtn.addEventListener('click', saveSettings);

/* memory */
el.memorySaveBtn.addEventListener('click', saveMemory);
el.memoryContent.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    saveMemory();
  }
});
el.memoryList.addEventListener('click', (event) => {
  const button = event.target.closest('[data-memory-action]');
  if (button) memoryAction(button.dataset.memoryAction, button.dataset.id);
});

/* selection */
el.selectionToolbar.addEventListener('click', (event) => {
  const button = event.target.closest('[data-sel]');
  if (button) applySelectionAction(button.dataset.sel);
});
document.addEventListener('mouseup', (event) => {
  if (el.selectionToolbar.contains(event.target)) return;
  if (!el.previewViewport.contains(event.target)) {
    hideSelection();
    return;
  }
  setTimeout(captureSelection, 0);
});

/* popover / shortcuts */
document.addEventListener('click', (event) => {
  if (!el.popover.classList.contains('open')) return;
  if (el.popover.contains(event.target)) return;
  if (event.target.closest('#modelPill, #statusModelBtn')) return;
  closePopover();
});
document.addEventListener('keydown', (event) => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openPalette();
  } else if (mod && event.key.toLowerCase() === 'p') {
    event.preventDefault();
    openPalette();
  } else if (mod && event.shiftKey && event.key.toLowerCase() === 't') {
    event.preventDefault();
    toggleDrawer();
  } else if (event.key === 'Escape') {
    hideSelection();
    closePopover();
  }
});

/* ---------- init ---------- */

applyTheme(localStorage.getItem('startnight.theme') || 'dark');
if (window.startnight?.isDesktop) {
  document.body.classList.add('desktop');
  el.rootBrowseBtn.hidden = false;
  if (el.gitParentBrowseBtn) el.gitParentBrowseBtn.hidden = false;
  const badge = $('.brand-badge');
  if (badge) badge.textContent = 'DESKTOP · M0-A';
  for (const id of ['winMin', 'winMax', 'winClose']) {
    const button = document.getElementById(id);
    if (button) button.disabled = false;
  }
  document.getElementById('winMin')?.addEventListener('click', () => window.startnight.minimize());
  document.getElementById('winMax')?.addEventListener('click', () => window.startnight.toggleMaximize());
  document.getElementById('winClose')?.addEventListener('click', () => window.startnight.close());
  window.startnight.onMenuAction?.((action) => {
    if (action === 'open-project') openRootDialog();
    else if (action === 'update-index') startIndex();
    else if (action === 'open-palette') openPalette();
    else if (action === 'new-chat') newChat();
    else if (action === 'toggle-theme') toggleTheme();
    else if (action === 'open-drawer') toggleDrawer(true);
  });
}
el.chatSubtitle.textContent = '打开项目后基于本地资料回答';
el.modelName.textContent = modelLabel();
el.statusModel.textContent = modelLabel();
renderTree();
renderChat();
renderContextChips();
renderIndexCard();
renderStatus();
renderDrawer();
renderTabs();
updateSendState();
loadModels();
loadRecentProjects();
state.idlePoll = setInterval(async () => {
  if (!state.root || state.askBusy || document.hidden || state.indexPoll) return;
  await refreshStatus({ quiet: true });
}, 8000);

if (state.root) {
  openRoot(state.root, { quiet: true });
} else if (window.startnight?.isDesktop) {
  openRootDialog();
}
