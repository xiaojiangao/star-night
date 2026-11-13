/* StartNight prototype — interaction layer (mock AI, no network) */
(() => {
  'use strict';

  const DATA = window.SN_DATA;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const icon = (name, cls = '') => `<svg${cls ? ` class="${cls}"` : ''}><use href="#i-${name}"/></svg>`;
  const uid = () => 'x' + Math.random().toString(36).slice(2, 9);
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const timeNow = () => {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  };

  const CITE_LABELS = {
    p1: '1. 产品定位', p2: '2. 目标用户', p3: '3. 核心闭环',
    p4: '4. 功能范围', p5: '5. 关键指标', p6: '6. 里程碑',
    c1: '能力对比', c2: '我们的空位',
    i1: '布局', i2: '色彩与层级', i3: '划词工具条', i4: '任务状态'
  };

  const TYPE_ICON = {
    md: 'file-text', code: 'code', image: 'image', csv: 'table',
    xlsx: 'table', pdf: 'pdf'
  };
  const TYPE_CLASS = {
    md: 'ft-md', code: 'ft-code', image: 'ft-image',
    csv: 'ft-table', xlsx: 'ft-table', pdf: 'ft-pdf'
  };
  const TYPE_LABEL = {
    md: 'Markdown', code: '代码', image: '图片', csv: 'CSV 表格',
    xlsx: 'Excel 表格', pdf: 'PDF 文档'
  };

  const welcomeP1 = {
    id: 'w-p1',
    role: 'assistant',
    time: '现在',
    html: '<p class="answer-head">晚上好，我是 StartNight。</p><p>当前项目已索引 <span class="inline-badge">42 个文件</span>。你可以：</p><ul><li>打开左侧文件，<strong>选中文字</strong>直接提问</li><li>切换对话范围为「项目」，问跨文件的实现问题</li><li>把耗时任务丢进队列，完成后我会通知你</li></ul><p>试试选中一段文字，或按 <code>Ctrl K</code> 打开命令面板。</p>',
    text: '晚上好，我是 StartNight。当前项目已索引 42 个文件。你可以打开左侧文件并选中文字提问、切换项目范围，或把耗时任务丢进队列。'
  };

  const welcomeP2 = {
    id: 'w-p2',
    role: 'assistant',
    time: '现在',
    html: '<p class="answer-head">已切换到 startnight-app。</p><p>这个项目包含 <span class="inline-badge">128 个文件</span>，已索引 126 个。可以让我：</p><ul><li>解释 <code>electron/main.ts</code> 的窗口与 IPC 初始化</li><li>梳理渲染层与主进程的边界</li><li>基于代码生成测试任务并放入队列</li></ul><p>也可以直接选中代码提问。</p>',
    text: '已切换到 startnight-app。这个项目包含 128 个文件，已索引 126 个。可以让我解释代码、梳理进程边界，或生成测试任务。'
  };

  const S = {
    projectId: 'p1',
    openTabs: ['prd'],
    activeTab: 'prd',
    fileQuery: '',
    mode: 'auto',
    model: 'Claude Sonnet 5.5',
    messages: null,
    chatSessions: {
      p1: [Object.assign({}, welcomeP1)],
      p2: [Object.assign({}, welcomeP2)]
    },
    pendingQuote: null,
    selection: null,
    chatBusy: false,
    jobs: DATA.jobs.map((j) => Object.assign({}, j)),
    todos: DATA.todos.map((t) => Object.assign({}, t)),
    reminders: DATA.reminders.map((r) => Object.assign({}, r)),
    todoTab: 'todos',
    settingsTab: 'models',
    settings: {
      theme: 'dark',
      reduceMotion: false,
      localIndex: true,
      providers: { claude: true, openai: false, ollama: true },
      routing: { chat: 'claude-sonnet', embed: 'local', batch: 'claude-sonnet' }
    },
    pdfPage: {},
    sheetIndex: {},
    imageScale: {},
    drawerOpen: false,
    paletteOpen: false,
    paletteQuery: '',
    paletteItems: [],
    paletteIndex: 0,
    lastReply: null
  };

  const projectById = (id) => DATA.projects.find((p) => p.id === id);
  const currentProject = () => projectById(S.projectId);
  const getFile = (id) => DATA.files[id] || null;
  const activeFile = () => getFile(S.activeTab);
  const filesOfProject = () => Object.values(DATA.files).filter((f) => f.projectId === S.projectId);

  const el = {};
  function cacheDom() {
    [
      'titlebarProject', 'projectName', 'projectPath', 'projectSwitcher', 'fileSearch',
      'indexDot', 'indexLabel', 'indexPct', 'indexBar', 'indexSub', 'fileTree',
      'tabs', 'previewToolbar', 'previewViewport', 'contextChips', 'messages',
      'composerInput', 'sendBtn', 'modePill', 'modeLabel', 'pendingQuote',
      'tokenHint', 'chatSubtitle', 'modelPill', 'modelName', 'statusModel',
      'statusIndex', 'statusDot', 'statusQueue', 'queueBadge', 'railQueueBadge',
      'taskDrawer', 'jobList', 'drawerSummary', 'drawerCount',
      'paletteBackdrop', 'paletteInput', 'paletteResults', 'selectionToolbar',
      'stCount', 'stLocator', 'globalAsk', 'modalRoot', 'popover', 'toasts',
      'themeBtn', 'queueBtn', 'commandTrigger'
    ].forEach((id) => { el[id] = document.getElementById(id); });
  }

  /* ================= Rendering: shell ================= */

  function renderProjectUI() {
    const p = currentProject();
    if (!p) return;
    el.projectName.textContent = p.name;
    el.projectPath.textContent = p.path;
    el.titlebarProject.textContent = p.name;
    const avatar = $('.project-avatar');
    if (avatar) avatar.textContent = p.short;
    el.indexDot.className = 'status-dot ' + (p.status === 'syncing' ? 'busy' : 'ok');
    el.indexLabel.textContent = p.status === 'syncing'
      ? '正在索引 ' + p.indexed + ' / ' + p.files
      : '已索引 ' + p.files + ' 个文件';
    const pct = Math.round((p.indexed / p.files) * 100);
    el.indexPct.textContent = pct + '%';
    el.indexBar.style.width = pct + '%';
    el.indexSub.textContent = (p.status === 'syncing' ? '后台增量索引 · ' : '本地向量索引 · ') + p.lastIndex;
    el.statusIndex.textContent = p.status === 'syncing'
      ? '正在索引 · ' + p.indexed + ' / ' + p.files
      : '索引就绪 · ' + p.files + ' 文件';
    el.statusDot.className = 'status-dot ' + (p.status === 'syncing' ? 'busy' : 'ok');
    const storage = $('.storage-line span');
    if (storage) storage.textContent = '本地存储 · ' + p.size;
  }

  function iconFor(file) {
    return TYPE_ICON[file.type] || 'file';
  }
  function classFor(file) {
    return TYPE_CLASS[file.type] || '';
  }

  function renderTree() {
    const tree = el.fileTree;
    if (!tree) return;
    const scroll = tree.scrollTop;
    if (S.fileQuery.trim()) {
      const q = S.fileQuery.trim().toLowerCase();
      const matches = filesOfProject().filter((f) =>
        f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
      );
      tree.innerHTML = matches.length
        ? matches.map((f) => `
            <div class="tree-row" data-open-file="${f.id}" title="${esc(f.path)}">
              <span style="width:12px"></span>
              ${icon(iconFor(f), 'tree-icon ' + classFor(f))}
              <span class="tree-name">${esc(f.name)}<span class="tree-path">${esc(f.path)}</span></span>
            </div>`).join('')
        : '<div class="palette-empty" style="padding:24px 10px">没有匹配的文件</div>';
    } else {
      tree.innerHTML = renderNodes(DATA.trees[S.projectId] || [], 0);
    }
    tree.scrollTop = scroll;
  }

  function renderNodes(nodes, depth) {
    return nodes.map((node) => {
      if (node.type === 'folder') {
        return `
          <div class="tree-node ${node.open ? 'open' : ''}">
            <div class="tree-row" data-folder="1" style="padding-left:${6 + depth * 12}px">
              ${icon('chevron-right', 'tree-chev')}
              ${icon('folder', 'tree-icon folder')}
              <span class="tree-name">${esc(node.name)}</span>
            </div>
            <div class="tree-children">${renderNodes(node.children || [], depth + 1)}</div>
          </div>`;
      }
      const f = getFile(node.id);
      if (!f) return '';
      return `
        <div class="tree-row ${S.activeTab === f.id ? 'active' : ''}" data-open-file="${f.id}" style="padding-left:${8 + depth * 12}px" title="${esc(f.path)}">
          <span style="width:12px"></span>
          ${icon(iconFor(f), 'tree-icon ' + classFor(f))}
          <span class="tree-name">${esc(f.name)}</span>
        </div>`;
    }).join('');
  }

  function renderTabs() {
    const html = S.openTabs.map((id) => {
      const f = getFile(id);
      if (!f) return '';
      return `
        <div class="tab ${S.activeTab === id ? 'active' : ''}" data-tab="${id}" title="${esc(f.path)}">
          ${icon(iconFor(f), classFor(f))}
          <span class="tab-name">${esc(f.name)}</span>
          <button class="tab-close" data-tab-close="${id}" title="关闭">${icon('x')}</button>
        </div>`;
    }).join('');
    el.tabs.innerHTML = html + `<button class="icon-btn tab-plus" data-action="open-palette" title="打开文件 (Ctrl P)">${icon('plus')}</button>`;
  }

  function renderToolbar() {
    const f = activeFile();
    if (!f) { el.previewToolbar.innerHTML = ''; return; }
    const parts = f.path.split('/');
    const crumbs = parts.slice(0, -1).map((p) => `<span class="crumb">${esc(p)}</span><span class="sep">/</span>`).join('')
      + `<span class="crumb current">${esc(f.name)}</span>`;
    let actions = '';
    if (f.type === 'pdf') {
      const page = S.pdfPage[f.id] || 1;
      actions = `
        <button class="icon-btn" data-action="pdf-prev" title="上一页">${icon('chevron-right', 'rot180')}</button>
        <span class="page-indicator">${page} / ${f.pages.length}</span>
        <button class="icon-btn" data-action="pdf-next" title="下一页">${icon('chevron-right')}</button>
        <button class="icon-btn" data-action="zoom-out" title="缩小">${icon('zoom-out')}</button>
        <button class="icon-btn" data-action="zoom-in" title="放大">${icon('zoom-in')}</button>`;
    } else if (f.type === 'image') {
      const scale = S.imageScale[f.id] || 1;
      actions = `
        <span class="page-indicator">${Math.round(scale * 100)}%</span>
        <button class="icon-btn" data-action="zoom-out" title="缩小">${icon('zoom-out')}</button>
        <button class="icon-btn" data-action="zoom-in" title="放大">${icon('zoom-in')}</button>
        <button class="toolbar-btn" data-action="zoom-reset">适应窗口</button>`;
    } else if (f.type === 'md') {
      actions = `
        <button class="toolbar-btn" data-action="outline">${icon('align')}大纲</button>
        <button class="toolbar-btn" data-action="preview-search">${icon('search')}搜索</button>
        <button class="icon-btn" data-action="preview-more">${icon('more')}</button>`;
    } else if (f.type === 'code') {
      actions = `
        <span class="toolbar-btn">${esc(f.lang || f.ext.toUpperCase())}</span>
        <button class="toolbar-btn" data-action="code-copy">${icon('copy')}复制</button>
        <button class="icon-btn" data-action="preview-more">${icon('more')}</button>`;
    } else {
      actions = `
        <button class="toolbar-btn" data-action="preview-search">${icon('search')}搜索</button>
        <button class="icon-btn" data-action="preview-more">${icon('more')}</button>`;
    }
    el.previewToolbar.innerHTML = `
      <div class="breadcrumb">${icon('folder')}${crumbs}</div>
      <div class="toolbar-actions">${actions}</div>`;
  }

  function docHeader(f, extraActions) {
    return `
      <div class="doc-header">
        <div class="doc-icon ${classFor(f)}">${icon(iconFor(f))}</div>
        <div class="doc-heading">
          <h1>${esc(f.name)}</h1>
          <div class="doc-meta">
            <span>${esc(f.path)}</span><span class="dot">·</span>
            <span>${esc(f.size)}</span><span class="dot">·</span>
            <span>修改于 ${esc(f.modified)}</span><span class="dot">·</span>
            <span>${TYPE_LABEL[f.type] || '文件'}</span>
          </div>
        </div>
        <div class="doc-actions">
          <button class="btn-ghost" data-action="ask-file">${icon('sparkles')}问全文</button>
          <button class="btn-ghost" data-action="enqueue-file">${icon('tasks')}加入队列</button>
          ${extraActions || ''}
          <button class="icon-btn" data-action="preview-more" title="更多">${icon('more')}</button>
        </div>
      </div>`;
  }

  function renderPreview() {
    const f = activeFile();
    const vp = el.previewViewport;
    if (!f) {
      vp.className = 'preview-viewport';
      el.previewToolbar.innerHTML = '';
      vp.innerHTML = renderEmptyState();
      return;
    }
    vp.className = 'preview-viewport preview-' + f.type;
    el.previewToolbar.style.display = 'flex';
    renderToolbar();

    if (f.type === 'md') {
      vp.innerHTML = docHeader(f) + `<article class="md">${f.html}</article>`;
    } else if (f.type === 'code') {
      vp.innerHTML = docHeader(f) + renderCode(f);
    } else if (f.type === 'csv' || f.type === 'xlsx') {
      vp.innerHTML = docHeader(f) + renderTableFile(f);
    } else if (f.type === 'pdf') {
      vp.innerHTML = docHeader(f) + renderPdf(f);
    } else if (f.type === 'image') {
      vp.innerHTML = docHeader(f) + renderImage(f);
    } else {
      vp.innerHTML = docHeader(f) + `<div class="empty-state"><h2>暂不支持预览</h2><p>${esc(f.ext)} 文件将在桌面端用系统应用打开。</p></div>`;
    }
  }

  function renderEmptyState() {
    return `
      <div class="empty-state">
        <div class="empty-logo">${icon('logo')}</div>
        <h2>打开一个文件开始</h2>
        <p>预览、划词提问、引用跳转，都在一个窗口里完成</p>
        <div class="empty-actions">
          <button class="btn-primary" data-action="open-palette">${icon('folder-open')}打开文件</button>
          <button class="btn-ghost" data-action="new-task">${icon('tasks')}新建任务</button>
        </div>
        <div class="empty-recent">
          <h3>最近打开</h3>
          ${filesOfProject().slice(0, 4).map((f) => `
            <button class="recent-file" data-open-file="${f.id}">
              ${icon(iconFor(f), classFor(f))}
              <span>${esc(f.name)}</span>
              <span class="meta">${esc(f.modified)}</span>
            </button>`).join('')}
        </div>
      </div>`;
  }

  function highlightLine(line) {
    const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|\b(import|from|const|let|var|function|return|export|async|await|if|else|for|of|in|new|throw|try|catch|type|interface|class|extends|implements|public|private|readonly|default)\b|\b(\d+(?:\.\d+)?)\b/g;
    let out = '', last = 0, m;
    while ((m = re.exec(line))) {
      out += esc(line.slice(last, m.index));
      const cls = m[1] ? 'tok-com' : m[2] ? 'tok-str' : m[3] ? 'tok-key' : 'tok-num';
      out += `<span class="${cls}">${esc(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    out += esc(line.slice(last));
    return out || ' ';
  }

  function renderCode(f) {
    const lines = (f.code || '').split('\n');
    return `
      <div class="code-shell">
        <div class="code-card">
          <div class="code-card-head">
            <span class="lang">${esc(f.lang || f.ext.toUpperCase())}</span>
            <span>${lines.length} 行</span>
            <span class="spacer"></span>
            <span>只读 · 选中可提问</span>
          </div>
          <div class="code-body">
            ${lines.map((line, i) => `
              <div class="code-line" data-line="${i + 1}">
                <span class="ln">${i + 1}</span>
                <span class="lc">${highlightLine(line)}</span>
              </div>`).join('')}
          </div>
        </div>
      </div>`;
  }

  function renderTableFile(f) {
    let headers, rows, sheetTabs = '';
    if (f.type === 'xlsx') {
      const idx = S.sheetIndex[f.id] || 0;
      const sheet = f.sheets[clamp(idx, 0, f.sheets.length - 1)];
      headers = sheet.headers; rows = sheet.rows;
      sheetTabs = `
        <div class="sheet-tabs">
          ${f.sheets.map((s, i) => `<button class="sheet-tab ${i === idx ? 'active' : ''}" data-sheet="${f.id}" data-sheet-index="${i}">${esc(s.name)}</button>`).join('')}
          <span style="margin-left:auto;font-size:9px;color:var(--text-3)">${rows.length} 行</span>
        </div>`;
    } else {
      headers = f.headers; rows = f.rows;
    }
    return `
      <div class="table-shell">
        <div class="table-card">
          ${sheetTabs}
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr><th class="row-num">#</th>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
              </thead>
              <tbody>
                ${rows.map((row, i) => `
                  <tr>
                    <td class="row-num">${i + 1}</td>
                    ${row.map((cell, ci) => `<td class="${ci === 0 ? 'cell-strong' : ''} ${/^[\d,]+%?$/.test(cell) ? 'num' : ''}">${esc(cell)}</td>`).join('')}
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderPdf(f) {
    const page = S.pdfPage[f.id] || 1;
    return `
      <div class="pdf-shell">
        <div class="pdf-page">
          ${f.pages[page - 1] || ''}
        </div>
        <div class="pdf-toolbar-note">${icon('lock')} 文本层可选中 · 引用将记录页码</div>
      </div>`;
  }

  function renderImage(f) {
    const scale = S.imageScale[f.id] || 1;
    return `
      <div class="image-shell">
        <div class="image-canvas" style="transform:scale(${scale})">${f.svg}</div>
      </div>`;
  }

  function renderStatus() {
    const running = S.jobs.filter((j) => j.status === 'running').length;
    const queued = S.jobs.filter((j) => j.status === 'queued').length;
    const active = running + queued;
    el.statusQueue.textContent = running
      ? running + ' 个任务运行中'
      : queued ? queued + ' 个任务排队' : '队列空闲';
    el.queueBadge.textContent = active;
    el.queueBadge.style.display = active ? 'grid' : 'none';
    el.railQueueBadge.textContent = active;
    el.railQueueBadge.style.display = active ? 'grid' : 'none';
    el.statusModel.textContent = S.model;
    el.modelName.textContent = S.model;
  }

  /* ================= Chat ================= */

  function renderChat() {
    const list = S.messages;
    if (!list || !list.length) {
      el.messages.innerHTML = `<div class="empty-chat">${icon('logo')}<div>开始一段新对话</div></div>`;
      return;
    }
    el.messages.innerHTML = list.map((m) => {
      if (m.role === 'user') {
        return `
          <div class="msg user" data-msg-id="${m.id}"><div class="user-bubble">${m.quote ? renderQuoteCard(m.quote) : ''}${m.text ? `<div class="user-text">${esc(m.text)}</div>` : ''}</div></div>`;
      }
      return `
        <div class="msg assistant" data-msg-id="${m.id}">
          <div class="avatar">${icon('logo')}</div>
          <div class="msg-main">
            <div class="msg-meta"><strong>StartNight</strong><span class="dot">·</span><span>${esc(m.model || S.model)}</span><span class="dot">·</span><span>${esc(m.time || '')}</span></div>
            <div class="msg-body">${m.html || esc(m.text || '').replace(/\n/g, '<br>')}</div>
            <div class="citations">${citationsHtml(m.citations)}</div>
            <div class="msg-actions">${actionsHtml(m.id, m.time)}</div>
          </div>
        </div>`;
    }).join('');
    scrollChat();
  }

  function renderQuoteCard(q) {
    return `
      <div class="quote-card">
        <div class="q-head">${icon('file-text')}<span>${esc(q.fileLabel || '选中内容')}</span>${q.locator ? `<span>·</span><span>${esc(q.locator)}</span>` : ''}</div>
        <div class="q-text">${esc(q.text || '')}</div>
      </div>`;
  }

  function citationsHtml(citations) {
    if (!citations || !citations.length) return '';
    return citations.map((c) => `
      <button class="cite" data-cite-file="${c.fileId}" data-cite-key="${c.cite || ''}" data-cite-page="${c.page || ''}" data-cite-line="${c.line || ''}" title="点击定位原文">
        ${icon('file-text')}<span>${esc(c.label)}</span>
      </button>`).join('');
  }

  function actionsHtml(id, time) {
    return `
      <button class="action-btn" data-msg-action="copy" data-msg-id="${id}">${icon('copy')}复制</button>
      <button class="action-btn" data-msg-action="todo" data-msg-id="${id}">${icon('todo')}插入待办</button>
      <button class="action-btn" data-msg-action="job" data-msg-id="${id}">${icon('tasks')}生成任务</button>
      <button class="action-btn" data-msg-action="regen" data-msg-id="${id}">${icon('refresh')}重新生成</button>
      <span class="msg-time">${esc(time || '')}</span>`;
  }

  function renderContextChips() {
    const p = currentProject();
    const f = activeFile();
    const chips = [];
    chips.push(`<span class="chip project">${icon('layers')}<span>${esc(p.name)}</span></span>`);
    if (S.mode === 'global') {
      chips.push(`<span class="chip muted">${icon('globe')}<span>通用知识 · 不检索项目</span></span>`);
    } else if (f) {
      chips.push(`<span class="chip file">${icon(iconFor(f), classFor(f))}<span>${esc(f.name)}</span><button class="chip-close" data-action="remove-file-context" title="移除文件上下文">${icon('x')}</button></span>`);
    }
    if (S.mode === 'project') {
      chips.push(`<span class="chip">${icon('search')}<span>项目范围</span></span>`);
    }
    if (S.pendingQuote) {
      chips.push(`<span class="chip selection">${icon('align')}<span>选中 ${S.pendingQuote.text.length} 字</span><button class="chip-close" data-action="clear-quote" title="移除选区">${icon('x')}</button></span>`);
    }
    if (!S.pendingQuote && f && S.mode !== 'global') {
      chips.push(`<button class="chip-clear" data-action="clear-context">清空上下文</button>`);
    }
    el.contextChips.innerHTML = chips.join('');
    const subtitle = S.mode === 'global'
      ? '通用知识 · 未使用项目资料'
      : S.mode === 'project'
        ? '项目 · ' + p.name
        : f ? '基于 ' + f.name : '未选择文件';
    el.chatSubtitle.textContent = subtitle;
    updateComposerPlaceholder();
    updateTokenHint();
  }

  function renderPendingQuote() {
    if (!S.pendingQuote) { el.pendingQuote.innerHTML = ''; return; }
    const q = S.pendingQuote;
    el.pendingQuote.innerHTML = `
      <div class="pending-quote">
        <div class="pq-main">
          <div class="pq-head">${icon('file-text')}<span>${esc(q.fileLabel)}</span>${q.locator ? `<span>·</span><span>${esc(q.locator)}</span>` : ''}</div>
          <div class="pq-text">${esc(q.text)}</div>
        </div>
        <button class="icon-btn sm" data-action="clear-quote" title="移除">${icon('x')}</button>
      </div>`;
  }

  function updateComposerPlaceholder() {
    const map = {
      auto: '输入问题，或选中文件内容后提问…',
      file: '针对当前文件提问…',
      project: '在「' + currentProject().name + '」中搜索并提问…',
      global: '问一个通用问题…'
    };
    el.composerInput.placeholder = map[S.mode] || map.auto;
    el.modeLabel.textContent = { auto: '自动', file: '文件', project: '项目', global: '全局' }[S.mode] || '自动';
  }

  function updateTokenHint() {
    const len = el.composerInput.value.length;
    const base = S.mode === 'project' ? 8400 : S.mode === 'global' ? 0 : 2400;
    el.tokenHint.textContent = '上下文约 ' + ((base + len * 0.7) / 1000).toFixed(1) + 'k';
  }

  function updateSendState() {
    const has = el.composerInput.value.trim().length > 0 || !!S.pendingQuote;
    el.sendBtn.classList.toggle('disabled', !has || S.chatBusy);
    el.composerInput.disabled = false;
  }

  function scrollChat() {
    el.messages.scrollTop = el.messages.scrollHeight;
  }
  function scrollChatIfPinned() {
    const near = el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 120;
    if (near) el.messages.scrollTop = el.messages.scrollHeight;
  }

  /* ================= Reply generation ================= */

  function htmlToText(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    tmp.querySelectorAll('li').forEach((li) => li.prepend(document.createTextNode('• ')));
    tmp.querySelectorAll('p,li,h1,h2,h3,div').forEach((node) => node.append(document.createTextNode('\n')));
    return (tmp.textContent || '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
  }

  function cite(file, opts = {}) {
    if (!file) return null;
    const locator = opts.locator || '';
    return {
      fileId: file.id,
      cite: opts.cite || '',
      line: opts.line || '',
      page: opts.page || '',
      label: file.name + (locator ? ' · ' + locator : '')
    };
  }

  function quoteSnippet(quote, n = 46) {
    if (!quote) return '';
    const t = quote.text.replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  function citationForQuote(quote) {
    if (!quote) return [];
    const f = getFile(quote.fileId);
    if (!f) return [];
    return [cite(f, {
      locator: quote.locator || '',
      cite: quote.cite || '',
      line: quote.line || '',
      page: quote.page || ''
    })];
  }

  function buildReply({ kind, quote, text, file, mode }) {
    const f = file || getFile(quote && quote.fileId) || activeFile();
    const project = currentProject();
    const snippet = quoteSnippet(quote);

    if (kind === 'translate') {
      const html = `
        <p class="answer-head">译文</p>
        <p>This passage explains how StartNight connects file context, selection-based questions, and task execution into a single workflow. The emphasis is on keeping every answer traceable to its source, and ensuring that long-running work never blocks the interface.</p>
        <p><strong>术语处理</strong>：<code>引用溯源</code> → citation traceability；<code>任务队列</code> → task queue；<code>划词提问</code> → selection-based Q&amp;A。</p>
        <p>如果你要的是更贴近原文语气的直译，我可以再给一版逐句对照。</p>`;
      return { html, text: htmlToText(html), citations: citationForQuote(quote) };
    }

    if (kind === 'summarize' && quote) {
      const html = `
        <p class="answer-head">一句话概括</p>
        <p>这段内容在说明<strong>上下文如何进入回答，以及回答如何回到原文</strong>。</p>
        <ul>
          <li><strong>适用场景</strong>：阅读长文档、跨文件理解项目、需要可追溯结论时。</li>
          <li><strong>关键动作</strong>：选中即问 → 携带位置 → 回答附引用 → 点击回到原文。</li>
          <li><strong>需要注意</strong>：引用必须由检索结果生成，不能由模型自由编造。</li>
        </ul>
        <p>如果你把这段内容用于评审，建议把「引用可点击率 100%」写成硬性验收项。</p>`;
      return { html, text: htmlToText(html), citations: citationForQuote(quote) };
    }

    if (kind === 'explain' && quote) {
      if (f && f.type === 'code') {
        const html = `
          <p>你选中的是 <strong>${esc(f.name)}</strong> 中的一段实现（${esc(quote.locator || '代码片段')}）。它主要做了三件事：</p>
          <ol>
            <li><strong>先建立边界</strong>：检查取消信号与输入参数，避免任务在无意义的状态下继续执行。</li>
            <li><strong>再做转换</strong>：把原始内容转成可检索的块，并把嵌入写入同一事务，保证块与向量不会不一致。</li>
            <li><strong>最后落状态</strong>：将文件标记为 ready，队列和 UI 都能据此更新进度。</li>
          </ol>
          <p>值得注意的点：数据库写入被包在事务里；取消检查放在每个文件循环内，而不是只在入口。建议再补充失败日志与单文件隔离，避免一个坏文件中断整个索引。</p>`;
        return { html, text: htmlToText(html), citations: citationForQuote(quote) };
      }
      const html = `
        <p>你选中的这段内容（“${esc(snippet)}”）核心是在讲<strong>上下文与执行的闭环</strong>。可以拆成三层理解：</p>
        <ol>
          <li><strong>来源明确</strong>：回答必须知道自己在读哪个文件、哪一段，否则只是普通聊天。</li>
          <li><strong>执行闭环</strong>：结论要能落到待办、提醒或后台任务，而不是停在对话里。</li>
          <li><strong>可验证</strong>：引用由检索片段生成，点击能回到原文；没有依据就明确说“未找到”。</li>
        </ol>
        <p>放到当前项目里，建议把「引用可点击」设为硬性验收项，并优先验证跨页选区与 PDF 文本层的定位准确率。</p>`;
      return { html, text: htmlToText(html), citations: citationForQuote(quote) };
    }

    if (quote && kind === 'general') {
      const html = `
        <p>结合你选中的这段内容（“${esc(snippet)}”）和问题「${esc(text)}」，可以把它当作评审里的<strong>上下文证据</strong>来用：</p>
        <ol>
          <li><strong>先定位结论</strong>：这段话对应的是产品闭环，而不是某个孤立功能；评审时先确认它是否支撑当前范围。</li>
          <li><strong>再核对依据</strong>：要求结论附上文件、页码或行号，点击能回到原文，避免「听起来对」但没有出处。</li>
          <li><strong>最后转成行动</strong>：把需要跟进的点直接插入待办，或生成一个后台任务去补资料。</li>
        </ol>
        <p>具体到这次评审，建议把「引用可点击」「跨页选区定位」写成验收项，并抽检 10 条回答的引用一致率。</p>`;
      return { html, text: htmlToText(html), citations: citationForQuote(quote) };
    }

    if (kind === 'file-summary') {
      return fileSummary(f);
    }

    if (kind === 'project' || mode === 'project') {
      if (project.id === 'p2') {
        const html = `
          <p>从 <strong>startnight-app</strong> 仓库看，桌面端拆成三个清晰的层次：</p>
          <ul>
            <li><strong>主进程</strong>：窗口、IPC、项目与任务服务，所有敏感操作都在这里完成。</li>
            <li><strong>渲染层</strong>：预览、对话、任务与待办，只通过 preload 暴露的白名单通道访问能力。</li>
            <li><strong>执行层</strong>：索引与任务 worker，长任务不阻塞 UI，崩溃后可恢复。</li>
          </ul>
          <p>当前代码里，<code>main.ts</code> 已经启用了 <code>contextIsolation</code> 与 <code>sandbox</code>；建议下一步补上 IPC 参数的 zod 校验与工具权限表，再接入索引 worker。</p>`;
        return {
          html, text: htmlToText(html),
          citations: [cite(getFile('app-tsx'), { locator: '组件结构' }), cite(getFile('electron-main'), { locator: '窗口初始化' }), cite(getFile('chat-panel'), { locator: '对话与引用' })]
        };
      }
      const html = `
        <p>从当前项目的资料看，StartNight 的方案可以分成三层：</p>
        <ol>
          <li><strong>产品层</strong>：以「读、问、做、记」闭环为核心，待办与任务队列是差异化能力。</li>
          <li><strong>技术层</strong>：Electron + React + SQLite；解析与索引进 worker，主进程保持轻量。</li>
          <li><strong>交付层</strong>：先做 M0–M1 的划词与引用闭环，再补项目检索与执行层。</li>
        </ol>
        <p>最大的风险不在模型，而在<strong>索引成本</strong>与<strong>引用准确性</strong>。建议先用 1000 文件规模做压测，把引用一致率抽检加入发布门槛。</p>`;
      return {
        html, text: htmlToText(html),
        citations: [cite(getFile('prd'), { cite: 'p1', locator: '1. 产品定位' }), cite(getFile('competitor'), { cite: 'c2', locator: '我们的空位' }), cite(getFile('interaction'), { cite: 'i1', locator: '布局' })]
      };
    }

    if (mode === 'global') {
      const html = `
        <p>当前是<strong>通用知识</strong>回答，没有检索项目资料。</p>
        <p>关于「${esc(text.slice(0, 40))}」，一个实用的判断框架是：</p>
        <ul>
          <li>先确认目标：是要更快地找到信息，还是要把信息变成行动。</li>
          <li>再确认上下文：资料是否需要长期保留、是否需要引用回溯。</li>
          <li>最后确认执行：结果是否需要进入待办、提醒或后台任务。</li>
        </ul>
        <p>如果你希望基于项目资料回答，切换上下文到「文件」或「项目」即可。</p>`;
      return { html, text: htmlToText(html), citations: [] };
    }

    // generic / auto
    const t = text || '';
    if (/任务|队列|后台|异步/.test(t)) {
      const html = `
        <p>任务队列建议按<strong>持久化状态机</strong>来设计，而不是简单的 Promise 数组：</p>
        <ul>
          <li><strong>状态</strong>：排队 → 运行 → 暂停 / 完成 / 失败 / 取消，所有状态落 SQLite。</li>
          <li><strong>恢复</strong>：worker 心跳超时判定崩溃；索引与批量任务按已完成条目续跑。</li>
          <li><strong>隔离</strong>：索引独占一个并发槽，用户任务默认并发 2，避免互相拖慢。</li>
        </ul>
        <p>UI 上保留底部抽屉 + 状态栏入口，保证任务在任何页面都可见但不打断。</p>`;
      return { html, text: htmlToText(html), citations: [cite(getFile('interaction'), { cite: 'i4', locator: '任务状态' })] };
    }
    if (/架构|技术|实现|索引|检索/.test(t)) {
      const html = `
        <p>从当前方案看，关键是把<strong>解析、索引、任务</strong>都移出渲染进程：</p>
        <ol>
          <li><strong>主进程</strong>只做编排与安全边界，持有 SQLite 与 Provider 路由。</li>
          <li><strong>Worker</strong> 负责扫描、分块、嵌入与批量任务，失败可重试。</li>
          <li><strong>渲染层</strong>只拿查询结果与引用，不接触文件系统。</li>
        </ol>
        <p>检索部分建议先上 FTS5 + 向量召回，再用 RRF 融合；引用只允许来自检索片段 ID，避免模型编造路径。</p>`;
      return { html, text: htmlToText(html), citations: [cite(getFile('prd'), { cite: 'p4', locator: '4. 功能范围' }), cite(getFile('indexer-ts'), { locator: '索引管道' })] };
    }
    if (/交互|设计|体验|布局|引用/.test(t)) {
      const html = `
        <p>交互上建议守住三个原则：</p>
        <ul>
          <li><strong>上下文可见</strong>：对话顶部始终显示当前文件、项目与选中内容。</li>
          <li><strong>引用可回溯</strong>：每条引用都能点击定位并高亮原文。</li>
          <li><strong>不打断</strong>：长任务进队列，任务抽屉随时可收起。</li>
        </ul>
        <p>划词工具条建议「问 AI」只填入引用卡片、不直接发送，让用户可以补充问题；解释 / 翻译 / 总结可以直接触发。</p>`;
      return { html, text: htmlToText(html), citations: [cite(getFile('interaction'), { cite: 'i3', locator: '划词工具条' })] };
    }

    const ctx = f ? `当前文件是 <strong>${esc(f.name)}</strong>` : '当前没有打开文件';
    const html = `
      <p>${ctx}，项目是 <strong>${esc(project.name)}</strong>。关于「${esc(t.slice(0, 46))}」，可以这样入手：</p>
      <ul>
        <li><strong>先缩小范围</strong>：明确要看的是产品结论、技术实现，还是具体文件。</li>
        <li><strong>再要引用</strong>：让我给出文件、页码或行号，方便你自己复核。</li>
        <li><strong>最后落地</strong>：如果结论较长，可以直接转成待办或后台任务。</li>
      </ul>
      <p>你可以继续追问，或选中一段内容让我基于它回答。</p>`;
    const citations = f ? [cite(f, { locator: '全文' })] : [];
    return { html, text: htmlToText(html), citations };
  }

  function fileSummary(f) {
    if (!f) {
      const html = '<p>当前没有打开文件。先在左侧打开一个文件，我就能基于全文回答。</p>';
      return { html, text: htmlToText(html), citations: [] };
    }
    if (f.type === 'code') {
      const html = `
        <p>这份文件是 <strong>${esc(f.name)}</strong>（${esc(f.lang || f.ext)}，${(f.code || '').split('\n').length} 行）。主要包含三类逻辑：</p>
        <ol>
          <li><strong>初始化</strong>：建立应用与窗口，配置安全选项（contextIsolation、sandbox）。</li>
          <li><strong>能力注册</strong>：把项目、对话、任务等 IPC 通道挂到主进程。</li>
          <li><strong>生命周期</strong>：启动服务、创建窗口、处理退出与平台差异。</li>
        </ol>
        <p>建议关注错误处理与可观测性：IPC handler 的异常应该被统一捕获并记录，窗口创建失败要有明确提示。</p>`;
      return { html, text: htmlToText(html), citations: [cite(f, { line: 1, locator: '第 1 行起' })] };
    }
    if (f.type === 'pdf') {
      const html = `
        <p>这份 PDF 是 <strong>Q4 产品总结</strong>，共 ${f.pages.length} 页。核心内容：</p>
        <ul>
          <li><strong>进展</strong>：完成高保真交互原型，验证「读—问—做」闭环。</li>
          <li><strong>技术收敛</strong>：Electron + React + SQLite，解析与任务进后台 worker。</li>
          <li><strong>计划</strong>：M0 骨架 → M1 划词引用 → M2 项目检索 → M3 执行层。</li>
        </ul>
        <p>文档也明确了两项风险：全格式预览的工作量、引用准确性。建议把引用一致率抽检写进发布门槛。</p>`;
      return { html, text: htmlToText(html), citations: [cite(f, { page: 1, locator: 'P.1' }), cite(f, { page: 2, locator: 'P.2' })] };
    }
    if (f.type === 'csv') {
      const html = `
        <p>这张表包含 <strong>${f.rows.length} 位受访者</strong>，覆盖开发者、产品、研究、设计、运营等角色。可以提炼出三个信号：</p>
        <ul>
          <li><strong>上下文切换</strong>是最高频痛点：项目资料散落在多个工具里。</li>
          <li><strong>引用不可回溯</strong>直接影响信任，尤其是竞品与访谈资料。</li>
          <li><strong>长任务打断</strong>是知识工作者的共同问题，后台队列有明确价值。</li>
        </ul>
        <p>付费意愿整体偏高（12 人中 6 人选择“高”），但学生与内容编辑更敏感，定价可以分层。</p>`;
      return { html, text: htmlToText(html), citations: [cite(f, { locator: '表格全文' })] };
    }
    if (f.type === 'xlsx') {
      const html = `
        <p>这张工作簿包含两个 sheet：<strong>预算总览</strong>与<strong>人力</strong>。预算总览显示：</p>
        <ul>
          <li>Q4 总预算 156,000 元，已使用 110,060 元，整体使用率 71%。</li>
          <li>桌面端研发占比最高（96,000 元），模型调用 18,000 元。</li>
          <li>云服务使用率仅 32%，说明当前仍以本地能力为主。</li>
        </ul>
        <p>如果要把索引压测纳入本季度，建议从云服务与测试设备中调剂约 8,000 元。</p>`;
      return { html, text: htmlToText(html), citations: [cite(f, { locator: '预算总览' })] };
    }
    if (f.type === 'image') {
      const isArch = f.id === 'arch';
      const html = isArch
        ? `<p>这是一张<strong>架构图</strong>，展示了 Renderer、Main Process 与 Workers / Providers 三层：</p>
           <ul>
             <li><strong>Renderer</strong>：预览渲染器、对话与引用、任务/待办，只通过 preload 通信。</li>
             <li><strong>Main</strong>：项目、文件、对话、任务、提醒服务，持有 SQLite 与 Provider 路由。</li>
             <li><strong>Workers</strong>：索引、批量任务、Python sidecar，以及三类模型 Provider。</li>
           </ul>
           <p>图中也标出了安全边界：路径白名单、diff 审批、密钥加密。</p>`
        : `<p>这是一张<strong>主界面草图</strong>，可以看到四段式布局：图标栏、文件树、预览区、对话区，以及从底部升起的任务队列抽屉。</p>
           <p>草图重点是信息密度与入口位置：项目切换与索引状态固定在侧栏顶部，上下文 chips 固定在对话上方。</p>`;
      return { html, text: htmlToText(html), citations: [cite(f)] };
    }
    // markdown
    let bullets = [];
    let cites = [];
    if (f.id === 'prd') {
      bullets = [
        '<strong>定位</strong>：本地优先的 AI 工作台，以文件/项目为上下文、任务队列为执行层。',
        '<strong>范围</strong>：P0 覆盖全格式预览、划词、整文件/项目问答、待办提醒、队列与多 Provider。',
        '<strong>指标</strong>：引用可点击率 100%，引用一致率 ≥ 90%，1 万文件首次索引 < 10 分钟。'
      ];
      cites = [cite(f, { cite: 'p1', locator: '1. 产品定位' }), cite(f, { cite: 'p4', locator: '4. 功能范围' }), cite(f, { cite: 'p5', locator: '5. 关键指标' })];
    } else if (f.id === 'competitor') {
      bullets = [
        '<strong>差异点</strong>：把读资料、问项目、派任务放进一个工作台，而不是单点能力。',
        '<strong>空位</strong>：待办、提醒、后台队列在主流助手那里普遍薄弱。',
        '<strong>优先级</strong>：引用溯源与混合检索是 P0，生态能力后置。'
      ];
      cites = [cite(f, { cite: 'c1', locator: '能力对比' }), cite(f, { cite: 'c2', locator: '我们的空位' })];
    } else if (f.id === 'interaction') {
      bullets = [
        '<strong>布局</strong>：图标栏 56px、文件树 268px、对话 404px、任务抽屉 330px。',
        '<strong>划词</strong>：≥2 字符触发，「问 AI」只填入引用卡片，不直接发送。',
        '<strong>引用</strong>：只能来自检索片段，点击定位并高亮 1.9 秒。'
      ];
      cites = [cite(f, { cite: 'i1', locator: '布局' }), cite(f, { cite: 'i3', locator: '划词工具条' })];
    } else {
      bullets = [
        '<strong>结构</strong>：项目说明、当前状态、原型入口与技术栈。',
        '<strong>入口</strong>：直接打开 prototype/index.html，无需构建。',
        '<strong>技术</strong>：Electron + React + SQLite，解析与队列在后台。'
      ];
      cites = [cite(f, { locator: '全文' })];
    }
    const html = `
      <p>这份文件是 <strong>${esc(f.name)}</strong>。主要包含以下内容：</p>
      <ol>${bullets.map((b) => `<li>${b}</li>`).join('')}</ol>
      <p>整体上，它在回答「为什么需要这个产品」以及「v1 做到什么程度」。如果你愿意，我可以把它压缩成 5 条评审要点。</p>`;
    return { html, text: htmlToText(html), citations: cites };
  }

  /* ================= Streaming ================= */

  function startStreaming(reply) {
    const msg = {
      id: uid(), role: 'assistant', time: timeNow(), model: S.model,
      html: '', text: '', citations: reply.citations || []
    };
    S.messages.push(msg);
    S.chatBusy = true;
    updateSendState();
    renderChat();
    const msgEl = el.messages.querySelector(`[data-msg-id="${msg.id}"]`);
    if (!msgEl) { S.chatBusy = false; return; }
    const body = msgEl.querySelector('.msg-body');
    body.innerHTML = '<div class="typing"><i></i><i></i><i></i></div>';
    scrollChat();

    setTimeout(() => {
      const full = reply.text || '……';
      body.classList.add('streaming');
      let i = 0;
      const timer = setInterval(() => {
        i += Math.max(1, Math.ceil((full.length - i) / 55));
        body.textContent = full.slice(0, i);
        scrollChatIfPinned();
        if (i >= full.length) {
          clearInterval(timer);
          msg.html = reply.html;
          msg.text = full;
          body.classList.remove('streaming');
          body.innerHTML = reply.html;
          msgEl.querySelector('.citations').innerHTML = citationsHtml(reply.citations);
          msgEl.querySelector('.msg-actions').innerHTML = actionsHtml(msg.id, msg.time);
          S.chatBusy = false;
          updateSendState();
          scrollChat();
        }
      }, 18);
    }, 520);
  }

  function sendMessage(rawText, opts = {}) {
    if (S.chatBusy) { toast('回答生成中', '等当前回答结束后再发送', 'warn'); return; }
    const quote = opts.quote || S.pendingQuote;
    let text = (rawText || '').trim();
    if (!text && !quote) return;
    if (!text && quote) text = '请解释这段内容';
    const f = activeFile();
    const mode = opts.mode || S.mode;
    const userMsg = {
      id: uid(), role: 'user', text, time: timeNow(),
      quote: quote ? Object.assign({}, quote) : null,
      fileId: f ? f.id : '', mode,
      kind: opts.kind || inferKind(text, !!quote)
    };
    S.messages.push(userMsg);
    S.pendingQuote = null;
    el.composerInput.value = '';
    autoGrow();
    renderPendingQuote();
    renderContextChips();
    updateSendState();
    renderChat();
    scrollChat();

    const kind = userMsg.kind;
    const reply = buildReply({
      kind, quote: userMsg.quote, text, file: f, mode
    });
    S.lastReply = reply;
    setTimeout(() => startStreaming(reply), 360);
  }

  function inferKind(text, hasQuote) {
    if (/翻译/.test(text)) return 'translate';
    if (/总结|概括|摘要/.test(text)) return S.mode === 'file' ? 'file-summary' : (hasQuote ? 'summarize' : 'general');
    if (/解释|说明一下|什么意思/.test(text)) return 'explain';
    if (/^(请)?(总结|概括)这份文件/.test(text)) return 'file-summary';
    if (S.mode === 'project') return 'project';
    return 'general';
  }

  function newChat() {
    S.messages.length = 0;
    const isP2 = S.projectId === 'p2';
    S.messages.push(Object.assign({}, isP2 ? welcomeP2 : welcomeP1, { id: uid(), time: '现在' }));
    S.chatBusy = false;
    renderChat();
    updateSendState();
    toast('已开始新会话', '上下文保留，消息已清空', 'success');
  }

  /* ================= Selection & toolbar ================= */

  function locatorForSelection(sel, file) {
    if (!file) return { label: '', cite: '', line: '', page: '' };
    if (file.type === 'pdf') {
      const page = S.pdfPage[file.id] || 1;
      return { label: '第 ' + page + ' 页', cite: '', line: '', page };
    }
    if (file.type === 'code') {
      try {
        const range = sel.getRangeAt(0);
        const nodeAt = (n) => n && (n.nodeType === 3 ? n.parentElement : n);
        const a = nodeAt(range.startContainer);
        const b = nodeAt(range.endContainer);
        const la = a && a.closest ? a.closest('.code-line') : null;
        const lb = b && b.closest ? b.closest('.code-line') : null;
        const start = la ? +la.dataset.line : 1;
        const end = lb ? +lb.dataset.line : start;
        return {
          label: start === end ? '第 ' + start + ' 行' : '第 ' + Math.min(start, end) + '–' + Math.max(start, end) + ' 行',
          cite: '', line: Math.min(start, end), page: ''
        };
      } catch (e) { return { label: '代码选区', cite: '', line: '', page: '' }; }
    }
    if (file.type === 'csv' || file.type === 'xlsx') {
      try {
        const range = sel.getRangeAt(0);
        const node = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        const tr = node.closest('tr');
        if (tr) return { label: '表格第 ' + (tr.rowIndex || 1) + ' 行', cite: '', line: '', page: '' };
      } catch (e) { /* noop */ }
      return { label: '表格选区', cite: '', line: '', page: '' };
    }
    try {
      const range = sel.getRangeAt(0);
      const node = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
      const holder = node.closest('[data-cite]');
      const key = holder ? holder.getAttribute('data-cite') : '';
      return { label: CITE_LABELS[key] || '正文', cite: key, line: '', page: '' };
    } catch (e) {
      return { label: '正文', cite: '', line: '', page: '' };
    }
  }

  function handleSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { hideSelectionToolbar(); return; }
    const text = sel.toString().replace(/\s+\n/g, '\n').trim();
    if (text.length < 2) { hideSelectionToolbar(); return; }
    const anchor = sel.anchorNode;
    if (!anchor || !el.previewViewport.contains(anchor)) { hideSelectionToolbar(); return; }
    let rect;
    try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch (e) { return; }
    if (!rect || (!rect.width && !rect.height)) return;
    const file = activeFile();
    if (!file) return;
    const loc = locatorForSelection(sel, file);
    S.selection = {
      text,
      fileId: file.id,
      fileLabel: file.name,
      locator: loc.label,
      cite: loc.cite,
      line: loc.line,
      page: loc.page
    };
    el.stCount.textContent = '已选 ' + text.length + ' 字';
    el.stLocator.textContent = loc.label ? '· ' + loc.label : '';
    el.selectionToolbar.classList.add('show');
    el.selectionToolbar.style.visibility = 'hidden';
    const w = el.selectionToolbar.offsetWidth, h = el.selectionToolbar.offsetHeight;
    let left = clamp(rect.left + rect.width / 2 - w / 2, 8, window.innerWidth - w - 8);
    let top = rect.top - h - 9;
    if (top < 54) top = rect.bottom + 9;
    top = clamp(top, 54, window.innerHeight - h - 10);
    el.selectionToolbar.style.left = left + 'px';
    el.selectionToolbar.style.top = top + 'px';
    el.selectionToolbar.style.visibility = 'visible';
  }

  function hideSelectionToolbar() {
    el.selectionToolbar.classList.remove('show');
  }

  function selectionAsQuote() {
    if (!S.selection) return null;
    return Object.assign({}, S.selection);
  }

  /* ================= Jobs ================= */

  const JOB_STATUS = {
    queued: '排队', running: '运行中', paused: '已暂停',
    done: '已完成', failed: '失败', canceled: '已取消'
  };

  function jobIcon(job) {
    if (job.icon) return job.icon;
    return { index: 'database', summarize: 'align', report: 'file-text', export: 'external', batch: 'sparkles' }[job.type] || 'tasks';
  }

  function renderJobs() {
    if (!el.jobList) return;
    const total = S.jobs.length;
    el.drawerCount.textContent = total;
    const running = S.jobs.filter((j) => j.status === 'running').length;
    const queued = S.jobs.filter((j) => j.status === 'queued').length;
    const done = S.jobs.filter((j) => j.status === 'done').length;
    el.drawerSummary.innerHTML = `
      <span class="summary-chip running">运行中 ${running}</span>
      <span class="summary-chip">排队 ${queued}</span>
      <span class="summary-chip done">已完成 ${done}</span>`;
    el.jobList.innerHTML = S.jobs.map((j) => `
      <div class="job-card" data-job-id="${j.id}">
        <div class="job-icon ${j.status === 'running' ? 'running' : j.status === 'done' ? 'done' : j.status === 'failed' ? 'failed' : ''}">
          ${icon(jobIcon(j))}
        </div>
        <div class="job-main">
          <div class="job-title-row">
            <span class="job-title" title="${esc(j.title)}">${esc(j.title)}</span>
            <span class="job-state ${j.status}">${JOB_STATUS[j.status] || j.status}</span>
          </div>
          <div class="job-meta">${esc(j.step || '')}${j.detail ? ' · ' + esc(j.detail) : ''}</div>
          <div class="progress ${j.status === 'done' ? 'done' : j.status === 'failed' ? 'failed' : ''}"><span style="width:${clamp(j.progress || 0, 0, 100)}%"></span></div>
        </div>
        <div class="job-actions">
          <span class="job-pct">${Math.round(j.progress || 0)}%</span>
          ${jobActions(j)}
        </div>
      </div>`).join('');
    const next = S.jobs.find((j) => j.status === 'queued');
    if (!S.jobs.some((j) => j.status === 'running') && next) startJob(next.id);
  }

  function jobActions(j) {
    if (j.status === 'running') {
      return `<button class="icon-btn" data-job-action="pause" data-job-id="${j.id}" title="暂停">${icon('pause')}</button>
              <button class="icon-btn" data-job-action="cancel" data-job-id="${j.id}" title="取消">${icon('x')}</button>`;
    }
    if (j.status === 'paused') {
      return `<button class="icon-btn" data-job-action="resume" data-job-id="${j.id}" title="继续">${icon('play')}</button>
              <button class="icon-btn" data-job-action="cancel" data-job-id="${j.id}" title="取消">${icon('x')}</button>`;
    }
    if (j.status === 'failed') {
      return `<button class="icon-btn" data-job-action="retry" data-job-id="${j.id}" title="重试">${icon('refresh')}</button>`;
    }
    if (j.status === 'done') {
      return `<button class="icon-btn" data-job-action="open" data-job-id="${j.id}" title="打开结果">${icon('external')}</button>`;
    }
    return `<button class="icon-btn" data-job-action="cancel" data-job-id="${j.id}" title="取消">${icon('x')}</button>`;
  }

  function startJob(id) {
    const j = S.jobs.find((x) => x.id === id);
    if (!j || j.status !== 'queued') return;
    j.status = 'running';
    j.progress = Math.max(j.progress || 0, 1);
    j.step = jobStep(j);
    j.detail = '已启动';
    renderJobs();
    renderStatus();
  }

  function jobStep(j) {
    if (j.status !== 'running') return j.step;
    const p = j.progress || 0;
    if (j.type === 'summarize') {
      const total = 12;
      const n = Math.max(1, Math.min(total, Math.ceil((p / 100) * total)));
      return '正在总结第 ' + n + ' / ' + total + ' 个文档';
    }
    if (j.type === 'report') {
      return p < 35 ? '正在生成大纲' : p < 75 ? '提取引用与关键结论' : '排版并写入 DOCX';
    }
    if (j.type === 'index') {
      return p < 40 ? '扫描与解析文件' : p < 80 ? '分块与嵌入' : '写入索引';
    }
    if (j.type === 'export') return p < 70 ? '收集消息与引用' : '写入文件';
    return '处理中';
  }

  function advanceJobs() {
    let changed = false;
    S.jobs.forEach((j) => {
      if (j.status !== 'running') return;
      changed = true;
      const inc = 0.9 + Math.random() * 1.7;
      j.progress = Math.min(100, (j.progress || 0) + inc);
      j.step = jobStep(j);
      j.detail = '处理中';
      if (j.progress >= 100) {
        j.status = 'done';
        j.progress = 100;
        j.step = '已完成';
        j.detail = '结果已写入输出目录';
        toast('任务完成', j.title, 'success');
      }
    });
    if (changed) {
      renderJobs();
      renderStatus();
    }
  }

  setInterval(advanceJobs, 1500);

  function addJob(job) {
    const item = Object.assign({
      id: uid(), type: 'summarize', status: 'queued', progress: 0,
      step: '排队中', detail: '等待调度', projectId: S.projectId
    }, job);
    S.jobs.unshift(item);
    renderJobs();
    renderStatus();
    openTasks();
    toast('任务已加入队列', item.title, 'success');
    if (!S.jobs.some((j) => j.status === 'running')) startJob(item.id);
  }

  /* ================= Todos & reminders ================= */

  function openTodos(tab) {
    S.todoTab = tab || S.todoTab || 'todos';
    renderTodoModal();
  }

  function renderTodoModal() {
    const pending = S.todos.filter((t) => !t.done).length;
    const body = S.todoTab === 'todos' ? renderTodosBody() : renderRemindersBody();
    openModal(`
      <div class="modal-head">
        <h2>${icon('todo')}待办与提醒</h2>
        <span class="modal-sub">${pending} 项待办 · ${S.reminders.filter((r) => r.enabled).length} 个提醒生效</span>
        <span class="spacer"></span>
        <button class="icon-btn" data-action="close-modal" title="关闭">${icon('x')}</button>
      </div>
      <div class="modal-tabs">
        <button class="modal-tab ${S.todoTab === 'todos' ? 'active' : ''}" data-todo-tab="todos">${icon('todo')}待办 <span class="n">${S.todos.length}</span></button>
        <button class="modal-tab ${S.todoTab === 'reminders' ? 'active' : ''}" data-todo-tab="reminders">${icon('bell')}提醒 <span class="n">${S.reminders.length}</span></button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">
        <div class="foot-left">${icon('lock')} 待办与提醒保存在本地</div>
        <button class="btn-ghost" data-action="test-notify">${icon('bell')}发送测试通知</button>
        <button class="btn-primary" data-action="close-modal">完成</button>
      </div>`, 'medium');
  }

  function renderTodosBody() {
    return `
      <div class="add-row">
        <input class="input" id="todoInput" placeholder="添加待办，例如：周三前确认索引方案" autocomplete="off" />
        <select class="input" id="todoPrio" style="width:104px">
          <option value="mid">普通</option>
          <option value="high">高优先级</option>
          <option value="low">低优先级</option>
        </select>
        <button class="btn-primary" data-action="add-todo" style="flex:none">添加</button>
      </div>
      <div class="todo-list">
        ${S.todos.length ? S.todos.map((t) => `
          <div class="todo-row ${t.done ? 'done' : ''}">
            <button class="todo-check" data-todo-toggle="${t.id}" title="切换完成">${icon('check')}</button>
            <div class="todo-main">
              <div class="todo-title">${esc(t.title)}</div>
              <div class="todo-meta">
                <span class="prio ${t.priority}">${t.priority === 'high' ? '高' : t.priority === 'low' ? '低' : '普通'}</span>
                <span>${icon('clock')} ${esc(t.due || '未设置')}</span>
                ${t.link ? `<span>${icon('file-text')} ${esc(t.link)}</span>` : ''}
                <span>${t.source === 'ai' ? 'AI 创建' : '手动创建'}</span>
              </div>
            </div>
            <button class="todo-del" data-todo-del="${t.id}" title="删除">${icon('trash')}</button>
          </div>`).join('') : '<div class="palette-empty">还没有待办。可以在对话里点「插入待办」，或直接在上方添加。</div>'}
      </div>`;
  }

  function renderRemindersBody() {
    return `
      <div class="add-row">
        <input class="input" id="remInput" placeholder="自然语言添加提醒，例如：明天下午 3 点提醒我评审原型" autocomplete="off" />
        <button class="btn-primary" data-action="add-reminder" style="flex:none">添加</button>
      </div>
      <div class="help-text" style="margin:-7px 0 12px">支持「每天 / 每周一 / 工作日」等重复规则。原型中仅演示交互。</div>
      <div class="todo-list">
        ${S.reminders.map((r) => `
          <div class="reminder-row ${r.enabled ? '' : 'disabled'}">
            <span class="reminder-time">${esc(r.time)}</span>
            <div class="reminder-main">
              <div class="reminder-title">${esc(r.title)}</div>
              <div class="reminder-sub">${icon('repeat')} ${esc(r.repeat)} <span>·</span> ${esc(r.project)}</div>
            </div>
            <label class="switch" title="${r.enabled ? '停用' : '启用'}">
              <input type="checkbox" data-rem-toggle="${r.id}" ${r.enabled ? 'checked' : ''} />
              <span class="track"></span>
            </label>
            <button class="todo-del" data-rem-del="${r.id}" title="删除">${icon('trash')}</button>
          </div>`).join('')}
      </div>`;
  }

  function addTodo() {
    const input = document.getElementById('todoInput');
    if (!input) return;
    const title = input.value.trim();
    if (!title) { toast('请输入待办内容', '', 'warn'); input.focus(); return; }
    const prio = (document.getElementById('todoPrio') || {}).value || 'mid';
    S.todos.unshift({
      id: uid(), title, note: '', priority: prio,
      due: '今天', done: false, source: 'manual', link: ''
    });
    renderTodoModal();
    toast('已添加待办', title, 'success');
    setTimeout(() => { const i = document.getElementById('todoInput'); if (i) i.focus(); }, 30);
  }

  function addReminder() {
    const input = document.getElementById('remInput');
    if (!input) return;
    const title = input.value.trim();
    if (!title) { toast('请输入提醒内容', '', 'warn'); input.focus(); return; }
    S.reminders.unshift({
      id: uid(), title, time: '明天 10:00', repeat: '不重复',
      enabled: true, project: currentProject().name
    });
    renderTodoModal();
    toast('已添加提醒', '明天 10:00 · ' + title, 'success');
    setTimeout(() => { const i = document.getElementById('remInput'); if (i) i.focus(); }, 30);
  }

  /* ================= Modals ================= */

  function openModal(content, cls = '') {
    el.modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><div class="modal ${cls}">${content}</div></div>`;
    el.modalRoot.classList.add('open');
  }
  function closeModal() {
    el.modalRoot.classList.remove('open');
    el.modalRoot.innerHTML = '';
  }

  function openTaskModal() {
    const templates = [
      { type: 'index', icon: 'database', title: '全项目索引', desc: '重新扫描并增量更新当前项目', meta: '42 个文件 · 约 3 分钟' },
      { type: 'summarize', icon: 'align', title: '批量总结', desc: '选择目录，生成带引用的摘要', meta: 'docs 目录 · 12 个文档' },
      { type: 'report', icon: 'file-text', title: '生成报告', desc: '基于资料生成 Markdown / DOCX', meta: '8 份资料 · 约 5 分钟' },
      { type: 'batch', icon: 'sparkles', title: '批量提问', desc: '按 CSV 问题列表逐条提问并汇总', meta: '每行一个问题' }
    ];
    openModal(`
      <div class="modal-head">
        <h2>${icon('tasks')}新建任务</h2>
        <span class="modal-sub">任务会在后台运行，可暂停与恢复</span>
        <span class="spacer"></span>
        <button class="icon-btn" data-action="close-modal">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <div class="template-grid">
          ${templates.map((t) => `
            <button class="template-card" data-template="${t.type}" data-template-title="${esc(t.title)}" data-template-meta="${esc(t.meta)}">
              <span class="template-icon">${icon(t.icon)}</span>
              <span>
                <span class="template-title">${esc(t.title)}</span>
                <span class="template-desc">${esc(t.desc)}</span>
                <span class="template-meta">${icon('clock')}${esc(t.meta)}</span>
              </span>
            </button>`).join('')}
        </div>
        <div class="modal-section">
          <div class="modal-section-title">自定义任务</div>
          <div class="add-row" style="margin-bottom:0">
            <input class="input" id="customTaskInput" placeholder="描述任务，例如：总结 docs 下所有文件并输出周报" />
            <button class="btn-primary" data-action="add-custom-task" style="flex:none">创建</button>
          </div>
          <div class="help-text">长任务会进入队列；完成后通过桌面通知提醒你。</div>
        </div>
      </div>
      <div class="modal-foot">
        <div class="foot-left">${icon('layers')} 当前并发槽位：索引 1 · 其他 2</div>
        <button class="btn-ghost" data-action="close-modal">取消</button>
      </div>`, '');
  }

  function createFromTemplate(btn) {
    const type = btn.dataset.template;
    const title = btn.dataset.templateTitle || '新任务';
    const meta = btn.dataset.templateMeta || '';
    const iconMap = { index: 'database', summarize: 'align', report: 'file-text', batch: 'sparkles' };
    closeModal();
    addJob({
      type, icon: iconMap[type] || 'tasks', title,
      meta: meta + ' · ' + currentProject().name,
      progress: 0, status: 'queued', step: '排队中', detail: '等待调度', projectId: S.projectId
    });
  }

  /* ================= Settings ================= */

  const SETTINGS_TABS = [
    { id: 'models', icon: 'cpu', label: '模型与路由' },
    { id: 'privacy', icon: 'lock', label: '索引与隐私' },
    { id: 'appearance', icon: 'sun', label: '外观' },
    { id: 'shortcuts', icon: 'command', label: '快捷键' },
    { id: 'about', icon: 'logo', label: '关于' }
  ];

  function openSettings(tab) {
    S.settingsTab = tab || S.settingsTab || 'models';
    openModal(`
      <div class="modal-head">
        <h2>${icon('settings')}设置</h2>
        <span class="spacer"></span>
        <button class="icon-btn" data-action="close-modal">${icon('x')}</button>
      </div>
      <div class="settings-layout">
        <nav class="settings-nav">
          ${SETTINGS_TABS.map((t) => `
            <button class="settings-nav-btn ${S.settingsTab === t.id ? 'active' : ''}" data-settings-tab="${t.id}">
              ${icon(t.icon)}${t.label}
            </button>`).join('')}
        </nav>
        <div class="settings-content">
          ${renderSettingsContent()}
        </div>
      </div>
      <div class="modal-foot">
        <div class="foot-left">${icon('lock')} API Key 仅保存在本机钥匙串，不进入渲染进程</div>
        <button class="btn-ghost" data-action="close-modal">取消</button>
        <button class="btn-primary" data-action="settings-save">保存设置</button>
      </div>`, 'wide');
  }

  function renderSettingsContent() {
    const tab = S.settingsTab;
    if (tab === 'privacy') {
      return `
        <h3>索引与隐私</h3>
        <p class="settings-desc">索引默认完全本地。云端调用前会显示将上传的文件范围，敏感目录可仅使用本地模型。</p>
        <div class="provider-card">
          <div class="provider-head">
            <span class="provider-logo anthropic">${icon('database')}</span>
            <div class="provider-main">
              <div class="provider-name">本地索引</div>
              <div class="provider-meta">SQLite + FTS5 + sqlite-vec · 不上传文件</div>
            </div>
            <label class="switch"><input type="checkbox" data-setting="localIndex" ${S.settings.localIndex ? 'checked' : ''}><span class="track"></span></label>
          </div>
        </div>
        <div class="field" style="margin-top:13px">
          <label>忽略规则（每行一个 glob）</label>
          <textarea class="input" spellcheck="false">.git
node_modules
dist
.next
*.min.js
数据/敏感/*</textarea>
        </div>
        <div class="field" style="margin-top:13px">
          <label>云端调用策略</label>
          <select class="input">
            <option>仅使用本地检索，发送片段前提示</option>
            <option>允许自动发送当前文件</option>
            <option>禁止云端调用（仅 Ollama）</option>
          </select>
        </div>
        <div class="modal-section">
          <div class="modal-section-title">本地缓存</div>
          <div class="routing-row">
            <div class="routing-label">索引缓存<small>1,284 个片段 · 18.4 MB</small></div>
            <button class="btn-ghost" data-action="clear-index">清除索引</button>
          </div>
          <div class="routing-row" style="border-bottom:0">
            <div class="routing-label">会话与任务<small>保留在本机 · 可导出</small></div>
            <button class="btn-ghost" data-action="export-data">导出数据</button>
          </div>
        </div>`;
    }
    if (tab === 'appearance') {
      return `
        <h3>外观</h3>
        <p class="settings-desc">深色为默认。所有主题都保持引用、任务状态与上下文的高对比度。</p>
        <div class="theme-cards">
          <button class="theme-card ${S.settings.theme === 'dark' ? 'active' : ''}" data-theme-pick="dark">
            <div class="theme-preview"><div class="tp-side"></div><div class="tp-main"><div class="tp-line a"></div><div class="tp-line"></div><div class="tp-line"></div></div></div>
            <div class="theme-card-label">深色 ${S.settings.theme === 'dark' ? icon('check', 'check') : ''}</div>
          </button>
          <button class="theme-card ${S.settings.theme === 'light' ? 'active' : ''}" data-theme-pick="light">
            <div class="theme-preview light"><div class="tp-side"></div><div class="tp-main"><div class="tp-line a"></div><div class="tp-line"></div><div class="tp-line"></div></div></div>
            <div class="theme-card-label">浅色 ${S.settings.theme === 'light' ? icon('check', 'check') : ''}</div>
          </button>
        </div>
        <div class="modal-section">
          <div class="modal-section-title">显示</div>
          <div class="routing-row">
            <div class="routing-label">减少动效<small>关闭打字机与脉冲动画</small></div>
            <label class="switch"><input type="checkbox" data-setting="reduceMotion" ${S.settings.reduceMotion ? 'checked' : ''}><span class="track"></span></label>
          </div>
          <div class="routing-row">
            <div class="routing-label">代码字体<small>用于代码预览与行内代码</small></div>
            <select class="input" style="width:180px"><option>Cascadia Code</option><option>JetBrains Mono</option><option>Consolas</option></select>
          </div>
          <div class="routing-row" style="border-bottom:0">
            <div class="routing-label">界面缩放<small>仅影响应用内文字与控件</small></div>
            <select class="input" style="width:140px"><option>100%</option><option>110%</option><option>125%</option></select>
          </div>
        </div>`;
    }
    if (tab === 'shortcuts') {
      return `
        <h3>快捷键</h3>
        <p class="settings-desc">以下为默认快捷键，可在桌面端自定义。</p>
        <table class="shortcut-table">
          <tr><td>命令面板</td><td><kbd>Ctrl</kbd> <kbd>K</kbd></td></tr>
          <tr><td>快速打开文件</td><td><kbd>Ctrl</kbd> <kbd>P</kbd></td></tr>
          <tr><td>全局划词提问</td><td><kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Space</kbd></td></tr>
          <tr><td>发送消息</td><td><kbd>Enter</kbd></td></tr>
          <tr><td>换行</td><td><kbd>Shift</kbd> <kbd>Enter</kbd></td></tr>
          <tr><td>任务队列</td><td><kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>T</kbd></td></tr>
          <tr><td>待办与提醒</td><td><kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>L</kbd></td></tr>
          <tr><td>新会话</td><td><kbd>Ctrl</kbd> <kbd>N</kbd></td></tr>
          <tr><td>设置</td><td><kbd>Ctrl</kbd> <kbd>,</kbd></td></tr>
          <tr><td>关闭浮层 / 取消选区</td><td><kbd>Esc</kbd></td></tr>
        </table>`;
    }
    if (tab === 'about') {
      return `
        <div class="about-box">
          <div class="about-logo">${icon('logo')}</div>
          <h3>StartNight</h3>
          <p>本地优先的 AI 工作台</p>
          <div class="about-meta">
            <span><b>版本</b>0.1.0-prototype</span>
            <span><b>构建</b>2026.11.12 · Windows</span>
            <span><b>技术</b>Electron + React + SQLite</span>
            <span><b>文档</b>docs/PRD.md · docs/TECH_DESIGN.md</span>
          </div>
          <p style="margin-top:18px;max-width:420px;margin-left:auto;margin-right:auto">当前为交互原型：AI 回答为本地模拟，不会调用真实模型，也不会上传任何文件。</p>
        </div>`;
    }
    return `
      <h3>模型与路由</h3>
      <p class="settings-desc">对话、索引与批量任务可以使用不同模型。密钥只保存在本机；本原型不会发起真实请求。</p>
      ${providerCard('anthropic', 'Anthropic Claude', 'A', '已连接', '对话与工具调用', 'claude', S.settings.providers.claude, 'sk-ant-', 'Claude Sonnet 5.5')}
      ${providerCard('openai', 'OpenAI 兼容', 'O', '未启用', '自定义 Base URL', 'openai', S.settings.providers.openai, 'sk-', 'GPT-5.2')}
      ${providerCard('ollama', 'Ollama 本地', 'L', '已连接', '敏感资料仅本地', 'ollama', S.settings.providers.ollama, '', 'Qwen3 32B')}
      <div class="modal-section">
        <div class="modal-section-title">用途路由</div>
        <div class="routing-row">
          <div class="routing-label">对话模型<small>日常问答与工具调用</small></div>
          <select class="input" data-routing="chat">
            <option>Claude Sonnet 5.5</option><option>Claude Opus 5.5</option><option>GPT-5.2</option><option>Qwen3 32B (本地)</option>
          </select>
        </div>
        <div class="routing-row">
          <div class="routing-label">快速任务<small>标题生成、意图识别</small></div>
          <select class="input" data-routing="fast">
            <option>Claude Haiku 5.5</option><option>Claude Sonnet 5.5</option><option>Qwen3 8B (本地)</option>
          </select>
        </div>
        <div class="routing-row">
          <div class="routing-label">嵌入模型<small>索引与检索</small></div>
          <select class="input" data-routing="embed">
            <option>bge-m3 (本地)</option><option>text-embedding-3-large</option><option>关闭（仅关键词）</option>
          </select>
        </div>
        <div class="routing-row" style="border-bottom:0">
          <div class="routing-label">批量任务<small>队列中的总结与报告</small></div>
          <select class="input" data-routing="batch">
            <option>Claude Sonnet 5.5</option><option>Claude Opus 5.5</option><option>Qwen3 32B (本地)</option>
          </select>
        </div>
      </div>`;
  }

  function providerCard(cls, name, letter, state, meta, key, enabled, keyPrefix, model) {
    return `
      <div class="provider-card">
        <div class="provider-head">
          <span class="provider-logo ${cls}">${letter}</span>
          <div class="provider-main">
            <div class="provider-name">${esc(name)} <span class="provider-state">${esc(state)}</span></div>
            <div class="provider-meta">${esc(meta)}</div>
          </div>
          <label class="switch"><input type="checkbox" data-provider="${key}" ${enabled ? 'checked' : ''}><span class="track"></span></label>
        </div>
        ${enabled ? `
        <div class="provider-fields">
          <div class="field full">
            <label>${key === 'ollama' ? 'Endpoint' : 'API Key'}</label>
            <input class="input" type="${key === 'ollama' ? 'text' : 'password'}" placeholder="${key === 'ollama' ? 'http://127.0.0.1:11434' : keyPrefix + '••••••••••••'}" />
          </div>
          <div class="field">
            <label>默认模型</label>
            <select class="input"><option>${esc(model)}</option></select>
          </div>
          <div class="field">
            <label>超时</label>
            <select class="input"><option>60 秒</option><option>120 秒</option><option>300 秒</option></select>
          </div>
        </div>` : ''}
      </div>`;
  }

  function saveSettings() {
    applyTheme(S.settings.theme);
    document.documentElement.classList.toggle('reduce-motion', !!S.settings.reduceMotion);
    closeModal();
    toast('设置已保存', '模型路由与隐私选项已更新', 'success');
  }

  function openRules() {
    openModal(`
      <div class="modal-head">
        <h2>${icon('lock')}项目规则</h2>
        <span class="modal-sub">.startnight/rules.md</span>
        <span class="spacer"></span>
        <button class="icon-btn" data-action="close-modal">${icon('x')}</button>
      </div>
      <div class="modal-body">
        <p class="settings-desc">规则会注入到每次项目问答，用来约束语气、引用格式与忽略范围。类似代码项目里的 CLAUDE.md。</p>
        <textarea class="input" style="min-height:210px;font-family:var(--mono);font-size:11px"># 项目规则

- 始终使用中文回答。
- 基于文件的结论必须附引用：文件名 + 页码 / 行号。
- 未在资料中找到依据时，直接说“未找到”，不要推测。
- 忽略 node_modules、dist、.next 与数据/敏感 目录。
- 回答优先使用要点列表，长度控制在 150 字以内。
- 涉及预算与用户数据时，提醒我确认来源。</textarea>
        <div class="help-text">规则随项目保存，可被 Git 管理；不会上传到云端。</div>
      </div>
      <div class="modal-foot">
        <div class="foot-left">${icon('lock')} 仅本地生效</div>
        <button class="btn-ghost" data-action="close-modal">取消</button>
        <button class="btn-primary" data-action="save-rules">保存规则</button>
      </div>`, 'medium');
  }

  /* ================= Popovers ================= */

  function closePopover() {
    el.popover.classList.remove('open');
    el.popover.innerHTML = '';
    if (S._popOutside) {
      document.removeEventListener('mousedown', S._popOutside);
      S._popOutside = null;
    }
  }

  function showPopover(anchor, html, onPick) {
    closePopover();
    el.popover.innerHTML = html;
    el.popover.classList.add('open');
    const rect = anchor.getBoundingClientRect();
    const w = el.popover.offsetWidth;
    const h = el.popover.offsetHeight;
    let left = clamp(rect.left, 8, window.innerWidth - w - 8);
    let top = rect.bottom + 6;
    if (top + h > window.innerHeight - 10) top = Math.max(8, rect.top - h - 6);
    el.popover.style.left = left + 'px';
    el.popover.style.top = top + 'px';
    el.popover.onclick = (e) => {
      const item = e.target.closest('[data-pop]');
      if (!item) return;
      const value = item.dataset.pop;
      closePopover();
      if (onPick) onPick(value, item);
    };
    setTimeout(() => {
      S._popOutside = (e) => {
        if (!el.popover.contains(e.target)) closePopover();
      };
      document.addEventListener('mousedown', S._popOutside);
    }, 0);
  }

  function popItem({ iconName, title, desc, active, value }) {
    return `
      <button class="pop-item ${active ? 'active' : ''}" data-pop="${esc(value)}">
        ${iconName ? `<span class="pop-icon">${icon(iconName)}</span>` : ''}
        <span class="pop-main">
          <span class="pop-title">${esc(title)}</span>
          ${desc ? `<span class="pop-desc">${esc(desc)}</span>` : ''}
        </span>
        ${active ? icon('check', 'pop-check') : ''}
      </button>`;
  }

  function openProjectMenu(anchor) {
    const html = `
      <div class="pop-label">项目</div>
      ${DATA.projects.map((p) => popItem({
        iconName: 'folder', title: p.name, desc: p.path, active: p.id === S.projectId, value: p.id
      })).join('')}
      <div class="pop-sep"></div>
      ${popItem({ iconName: 'plus', title: '新建 / 打开项目', desc: '选择本地文件夹', value: 'new' })}`;
    showPopover(anchor, html, (value) => {
      if (value === 'new') { toast('打开项目', '桌面端将弹出文件夹选择器（原型演示）'); return; }
      switchProject(value);
    });
  }

  function openModelMenu(anchor) {
    const html = `
      <div class="pop-label">对话模型</div>
      ${DATA.models.map((m) => popItem({
        iconName: 'sparkles', title: m.name, desc: m.provider + ' · ' + m.desc,
        active: m.name === S.model, value: m.name
      })).join('')}
      <div class="pop-sep"></div>
      ${popItem({ iconName: 'settings', title: '模型与路由设置', desc: '为不同用途选择 Provider', value: '__settings' })}`;
    showPopover(anchor, html, (value) => {
      if (value === '__settings') { openSettings('models'); return; }
      S.model = value;
      renderStatus();
      toast('已切换模型', value, 'success');
    });
  }

  function openModeMenu(anchor) {
    const items = [
      { id: 'auto', title: '自动', desc: '有文件时基于文件，否则基于项目' },
      { id: 'file', title: '文件', desc: '只使用当前文件内容' },
      { id: 'project', title: '项目', desc: '检索整个项目（文档 + 代码）' },
      { id: 'global', title: '全局', desc: '通用知识，不检索项目资料' }
    ];
    const html = `<div class="pop-label">对话范围</div>` + items.map((it) => popItem({
      iconName: { auto: 'wand', file: 'file-text', project: 'layers', global: 'globe' }[it.id],
      title: it.title, desc: it.desc, active: S.mode === it.id, value: it.id
    })).join('');
    showPopover(anchor, html, (value) => {
      if (value === 'file' && !activeFile()) { toast('请先打开文件', '文件范围需要当前文件', 'warn'); return; }
      S.mode = value;
      renderContextChips();
      updateSendState();
    });
  }

  function openHistoryMenu(anchor) {
    const html = `
      <div class="pop-label">最近会话</div>
      ${popItem({ iconName: 'message', title: '当前会话', desc: currentProject().name + ' · 刚刚', active: true, value: 'current' })}
      ${popItem({ iconName: 'clock', title: '架构评审', desc: '6 条引用 · 2 小时前', value: 'arch' })}
      ${popItem({ iconName: 'clock', title: 'Q4 指标对齐', desc: '4 条引用 · 昨天', value: 'q4' })}
      ${popItem({ iconName: 'clock', title: '竞品拆解', desc: '3 条引用 · 3 天前', value: 'comp' })}
      <div class="pop-sep"></div>
      ${popItem({ iconName: 'copy', title: '导出当前会话', desc: 'Markdown · 包含引用', value: 'export' })}`;
    showPopover(anchor, html, (value) => {
      if (value === 'export') { toast('会话已导出', '输出/会话-20261112.md（原型演示）', 'success'); return; }
      if (value !== 'current') toast('已切换会话', '会话内容将在 M1 接入（原型演示）');
    });
  }

  function openPreviewMore(anchor) {
    const f = activeFile();
    if (!f) return;
    const html = `
      ${popItem({ iconName: 'external', title: '用系统应用打开', value: 'system' })}
      ${popItem({ iconName: 'copy', title: '复制文件路径', value: 'copy' })}
      ${popItem({ iconName: 'download', title: '导出为 PDF', value: 'pdf' })}
      <div class="pop-sep"></div>
      ${popItem({ iconName: 'lock', title: '在索引中忽略此文件', value: 'ignore' })}`;
    showPopover(anchor, html, (value) => {
      if (value === 'system') toast('已请求系统打开', f.path + '（原型演示）');
      else if (value === 'copy') copyText(f.path);
      else if (value === 'pdf') toast('导出任务已创建', f.name + ' → PDF', 'success');
      else toast('已忽略', f.name + ' 将不再参与索引');
    });
  }

  /* ================= Command palette ================= */

  function buildPaletteItems(query) {
    const q = (query || '').trim().toLowerCase();
    const items = [];
    filesOfProject().forEach((f) => items.push({
      group: '文件', iconName: iconFor(f), title: f.name, desc: f.path,
      run: () => openFile(f.id)
    }));
    const actions = [
      { group: '操作', iconName: 'sparkles', title: '基于当前上下文提问', desc: '聚焦输入框', shortcut: '', run: () => focusComposer() },
      { group: '操作', iconName: 'tasks', title: '打开任务队列', desc: '查看运行中与排队任务', shortcut: 'Ctrl Shift T', run: () => openTasks() },
      { group: '操作', iconName: 'todo', title: '打开待办与提醒', desc: '管理待办、提醒', shortcut: 'Ctrl Shift L', run: () => openTodos('todos') },
      { group: '操作', iconName: 'plus', title: '新建任务', desc: '从模板创建后台任务', shortcut: '', run: () => openTaskModal() },
      { group: '操作', iconName: 'globe', title: '演示：任意应用划词', desc: '模拟全局划词浮窗', shortcut: 'Ctrl Shift Space', run: () => showGlobalAsk() },
      { group: '操作', iconName: 'sun', title: '切换主题', desc: '深色 / 浅色', shortcut: '', run: () => toggleTheme() },
      { group: '操作', iconName: 'refresh', title: '新会话', desc: '清空当前消息，保留上下文', shortcut: 'Ctrl N', run: () => newChat() },
      { group: '操作', iconName: 'settings', title: '打开设置', desc: '模型、索引、外观', shortcut: 'Ctrl ,', run: () => openSettings() },
      { group: '项目', iconName: 'folder-open', title: '切换到 startnight-app', desc: '代码仓库项目', shortcut: '', run: () => switchProject('p2') },
      { group: '项目', iconName: 'folder-open', title: '切换到 StartNight 产品设计', desc: '文档与设计资料', shortcut: '', run: () => switchProject('p1') },
      { group: '项目', iconName: 'lock', title: '编辑项目规则', desc: '.startnight/rules.md', shortcut: '', run: () => openRules() }
    ];
    items.push(...actions);
    if (!q) return items;
    return items.filter((it) =>
      (it.title + ' ' + (it.desc || '') + ' ' + it.group).toLowerCase().includes(q)
    );
  }

  function openPalette() {
    S.paletteOpen = true;
    S.paletteIndex = 0;
    el.paletteBackdrop.classList.add('open');
    el.paletteInput.value = '';
    S.paletteItems = buildPaletteItems('');
    renderPaletteResults();
    setTimeout(() => el.paletteInput.focus(), 20);
  }

  function closePalette() {
    S.paletteOpen = false;
    el.paletteBackdrop.classList.remove('open');
  }

  function renderPaletteResults() {
    const items = S.paletteItems;
    if (!items.length) {
      el.paletteResults.innerHTML = '<div class="palette-empty">没有匹配的文件或命令</div>';
      return;
    }
    let html = '', lastGroup = '';
    items.forEach((it, i) => {
      if (it.group !== lastGroup) {
        html += `<div class="palette-group">${esc(it.group)}</div>`;
        lastGroup = it.group;
      }
      html += `
        <div class="palette-item ${i === S.paletteIndex ? 'selected' : ''}" data-pal-index="${i}">
          <span class="pi-icon">${icon(it.iconName || 'file')}</span>
          <span class="pi-main">
            <span class="pi-title">${esc(it.title)}</span>
            <span class="pi-desc">${esc(it.desc || '')}</span>
          </span>
          ${it.shortcut ? `<kbd>${esc(it.shortcut)}</kbd>` : ''}
        </div>`;
    });
    el.paletteResults.innerHTML = html;
    const selected = el.paletteResults.querySelector('.palette-item.selected');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function runPaletteItem(index) {
    const item = S.paletteItems[index];
    if (!item) return;
    closePalette();
    setTimeout(() => item.run(), 0);
  }

  function filterPalette() {
    S.paletteQuery = el.paletteInput.value;
    S.paletteItems = buildPaletteItems(S.paletteQuery);
    S.paletteIndex = 0;
    renderPaletteResults();
  }

  /* ================= Navigation & tabs ================= */

  function openFile(id) {
    const f = getFile(id);
    if (!f) { toast('无法打开文件', '原型中不存在该文件', 'warn'); return; }
    if (f.projectId !== S.projectId) switchProject(f.projectId, { silent: true });
    if (!S.openTabs.includes(id)) S.openTabs.push(id);
    S.activeTab = id;
    if (S.mode !== 'global') S.mode = 'auto';
    hideSelectionToolbar();
    renderTree();
    renderTabs();
    renderPreview();
    renderContextChips();
    el.previewViewport.scrollTop = 0;
  }

  function closeTab(id) {
    const idx = S.openTabs.indexOf(id);
    if (idx < 0) return;
    S.openTabs.splice(idx, 1);
    if (S.activeTab === id) {
      S.activeTab = S.openTabs[Math.max(0, idx - 1)] || null;
    }
    renderTabs();
    renderPreview();
    renderContextChips();
  }

  function switchProject(id, opts = {}) {
    if (!projectById(id)) return;
    S.projectId = id;
    S.messages = S.chatSessions[id];
    S.openTabs = [projectById(id).defaultFile];
    S.activeTab = projectById(id).defaultFile;
    S.pendingQuote = null;
    S.selection = null;
    S.mode = 'auto';
    hideSelectionToolbar();
    renderPendingQuote();
    renderProjectUI();
    renderTree();
    renderTabs();
    renderPreview();
    renderContextChips();
    renderChat();
    renderStatus();
    updateSendState();
    if (!opts.silent) toast('已切换项目', projectById(id).name, 'success');
  }

  function focusComposer() {
    el.composerInput.focus();
  }

  /* ================= Theme ================= */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const use = el.themeBtn.querySelector('use');
    if (use) use.setAttribute('href', theme === 'dark' ? '#i-moon' : '#i-sun');
    try { localStorage.setItem('sn-theme', theme); } catch (e) { /* noop */ }
  }

  function toggleTheme() {
    S.settings.theme = S.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(S.settings.theme);
    toast('已切换主题', S.settings.theme === 'dark' ? '深色' : '浅色');
  }

  /* ================= Tasks drawer ================= */

  function openTasks() {
    S.drawerOpen = true;
    el.taskDrawer.classList.add('open');
    el.taskDrawer.setAttribute('aria-hidden', 'false');
    renderJobs();
  }
  function closeTasks() {
    S.drawerOpen = false;
    el.taskDrawer.classList.remove('open');
    el.taskDrawer.setAttribute('aria-hidden', 'true');
  }
  function toggleTasks() { S.drawerOpen ? closeTasks() : openTasks(); }

  /* ================= Global ask ================= */

  function showGlobalAsk() {
    el.globalAsk.classList.add('show');
  }
  function hideGlobalAsk() {
    el.globalAsk.classList.remove('show');
  }

  /* ================= Toasts ================= */

  function toast(title, desc = '', type = 'info') {
    const iconName = type === 'success' ? 'check-circle' : type === 'warn' ? 'alert' : 'sparkles';
    const node = document.createElement('div');
    node.className = 'toast';
    node.innerHTML = `
      <span class="toast-icon ${type}">${icon(iconName)}</span>
      <div class="toast-main">
        <div class="toast-title">${esc(title)}</div>
        ${desc ? `<div class="toast-desc">${esc(desc)}</div>` : ''}
      </div>
      <button class="toast-close">${icon('x')}</button>`;
    el.toasts.appendChild(node);
    const remove = () => {
      if (!node.parentNode) return;
      node.classList.add('removing');
      setTimeout(() => node.remove(), 200);
    };
    node.querySelector('.toast-close').addEventListener('click', remove);
    setTimeout(remove, 3800);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast('已复制', text.slice(0, 50), 'success'),
        () => fallbackCopy(text)
      );
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('已复制', text.slice(0, 50), 'success'); }
    catch (e) { toast('复制失败', '请手动选择文本', 'warn'); }
    ta.remove();
  }

  /* ================= Modal content interactions ================= */

  function addCustomTask() {
    const input = document.getElementById('customTaskInput');
    if (!input) return;
    const title = input.value.trim();
    if (!title) { toast('请描述任务', '', 'warn'); input.focus(); return; }
    closeModal();
    addJob({ type: 'batch', icon: 'sparkles', title, meta: currentProject().name, progress: 0, step: '排队中' });
  }

  /* ================= Event wiring ================= */

  function wire() {
    // Global click delegation
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;

      // Palette
      if (S.paletteOpen) {
        const pItem = target.closest('[data-pal-index]');
        if (pItem) { runPaletteItem(+pItem.dataset.palIndex); return; }
        if (target === el.paletteBackdrop) { closePalette(); return; }
      }

      // Tabs
      const tabClose = target.closest('[data-tab-close]');
      if (tabClose) { closeTab(tabClose.dataset.tabClose); e.stopPropagation(); return; }
      const tab = target.closest('[data-tab]');
      if (tab) { openFile(tab.dataset.tab); return; }

      // Tree
      const folder = target.closest('[data-folder]');
      if (folder) {
        const node = folder.closest('.tree-node');
        if (node) node.classList.toggle('open');
        return;
      }
      const treeFile = target.closest('[data-open-file]');
      if (treeFile) { openFile(treeFile.dataset.openFile); return; }
      const recent = target.closest('[data-recent-file]');
      if (recent) { openFile(recent.dataset.recentFile); return; }

      // Citation
      const citeEl = target.closest('[data-cite-file]');
      if (citeEl) {
        gotoCitation(citeEl.dataset.citeFile, citeEl.dataset.citeKey, citeEl.dataset.citePage, citeEl.dataset.citeLine);
        return;
      }

      // Selection toolbar
      const selBtn = target.closest('[data-sel]');
      if (selBtn) { onSelectionAction(selBtn.dataset.sel); return; }

      // Message actions
      const msgAction = target.closest('[data-msg-action]');
      if (msgAction) { onMessageAction(msgAction.dataset.msgAction, msgAction.dataset.msgId); return; }

      // Job actions
      const jobAction = target.closest('[data-job-action]');
      if (jobAction) { onJobAction(jobAction.dataset.jobAction, jobAction.dataset.jobId); return; }

      // Sheet tabs
      const sheet = target.closest('[data-sheet]');
      if (sheet) {
        S.sheetIndex[sheet.dataset.sheet] = +sheet.dataset.sheetIndex;
        renderPreview();
        return;
      }

      // Todo toggles / deletes
      const todoToggle = target.closest('[data-todo-toggle]');
      if (todoToggle) {
        const t = S.todos.find((x) => x.id === todoToggle.dataset.todoToggle);
        if (t) { t.done = !t.done; renderTodoModal(); }
        return;
      }
      const todoDel = target.closest('[data-todo-del]');
      if (todoDel) {
        S.todos = S.todos.filter((x) => x.id !== todoDel.dataset.todoDel);
        renderTodoModal();
        toast('已删除待办');
        return;
      }
      const remDel = target.closest('[data-rem-del]');
      if (remDel) {
        S.reminders = S.reminders.filter((x) => x.id !== remDel.dataset.remDel);
        renderTodoModal();
        toast('已删除提醒');
        return;
      }
      const todoTab = target.closest('[data-todo-tab]');
      if (todoTab) { S.todoTab = todoTab.dataset.todoTab; renderTodoModal(); return; }
      const settingsTab = target.closest('[data-settings-tab]');
      if (settingsTab) { openSettings(settingsTab.dataset.settingsTab); return; }
      const themePick = target.closest('[data-theme-pick]');
      if (themePick) {
        S.settings.theme = themePick.dataset.themePick;
        $$('[data-theme-pick]').forEach((card) => {
          const active = card.dataset.themePick === S.settings.theme;
          card.classList.toggle('active', active);
          const label = card.querySelector('.theme-card-label');
          if (label) {
            const text = card.dataset.themePick === 'dark' ? '深色' : '浅色';
            label.innerHTML = text + (active ? ' ' + icon('check', 'check') : '');
          }
        });
        return;
      }
      const template = target.closest('[data-template]');
      if (template) { createFromTemplate(template); return; }

      // Modal backdrop
      if (target.matches('[data-modal-backdrop]')) { closeModal(); return; }

      // Global ask
      const ga = target.closest('[data-ga]');
      if (ga) { onGlobalAskAction(ga.dataset.ga); return; }

      // data-action
      const actionEl = target.closest('[data-action]');
      if (actionEl) {
        onAction(actionEl.dataset.action, actionEl);
      }
    });

    // Modal change events
    el.modalRoot.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('[data-provider]')) {
        S.settings.providers[t.dataset.provider] = t.checked;
        openSettings(S.settingsTab);
      } else if (t.matches('[data-setting="localIndex"]')) {
        S.settings.localIndex = t.checked;
      } else if (t.matches('[data-setting="reduceMotion"]')) {
        S.settings.reduceMotion = t.checked;
      } else if (t.matches('[data-rem-toggle]')) {
        const r = S.reminders.find((x) => x.id === t.dataset.remToggle);
        if (r) { r.enabled = t.checked; renderTodoModal(); }
      } else if (t.matches('[data-routing]')) {
        S.settings.routing[t.dataset.routing] = t.value;
      }
    });

    // Modal Enter shortcuts
    el.modalRoot.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.target.id === 'todoInput') { e.preventDefault(); addTodo(); }
      if (e.target.id === 'remInput') { e.preventDefault(); addReminder(); }
      if (e.target.id === 'customTaskInput') { e.preventDefault(); addCustomTask(); }
    });

    // File search
    el.fileSearch.addEventListener('input', () => {
      S.fileQuery = el.fileSearch.value;
      renderTree();
    });
    el.fileSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); el.fileSearch.value = ''; S.fileQuery = ''; renderTree(); el.fileSearch.blur(); }
    });

    // Composer
    el.composerInput.addEventListener('input', () => {
      autoGrow();
      updateSendState();
      updateTokenHint();
    });
    el.composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!S.chatBusy) sendMessage(el.composerInput.value);
      }
    });
    el.composerInput.addEventListener('focus', hideSelectionToolbar);

    // Selection
    document.addEventListener('mouseup', (e) => {
      if (e.target.closest && (e.target.closest('#selectionToolbar') || e.target.closest('.modal-root'))) return;
      if (e.target.closest && e.target.closest('#previewViewport')) {
        setTimeout(handleSelection, 10);
      }
    });
    document.addEventListener('mousedown', (e) => {
      if (e.target.closest && (e.target.closest('#selectionToolbar'))) return;
      if (!e.target.closest || !e.target.closest('#previewViewport')) hideSelectionToolbar();
    });
    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) hideSelectionToolbar();
    });
    el.selectionToolbar.addEventListener('mousedown', (e) => e.preventDefault());
    el.previewViewport.addEventListener('scroll', hideSelectionToolbar, { passive: true });
    window.addEventListener('resize', hideSelectionToolbar);

    // Palette
    el.paletteInput.addEventListener('input', filterPalette);
    el.paletteInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        S.paletteIndex = Math.min(S.paletteItems.length - 1, S.paletteIndex + 1);
        renderPaletteResults();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        S.paletteIndex = Math.max(0, S.paletteIndex - 1);
        renderPaletteResults();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runPaletteItem(S.paletteIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
      }
    });
    el.paletteResults.addEventListener('mousemove', (e) => {
      const item = e.target.closest('[data-pal-index]');
      if (!item) return;
      const i = +item.dataset.palIndex;
      if (i !== S.paletteIndex) { S.paletteIndex = i; renderPaletteResults(); }
    });

    // Keyboard
    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); S.paletteOpen ? closePalette() : openPalette(); return; }
      if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); openPalette(); return; }
      if (mod && e.shiftKey && e.key.toLowerCase() === 't') { e.preventDefault(); toggleTasks(); return; }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); openTodos('todos'); return; }
      if (mod && e.key === ',') { e.preventDefault(); openSettings(); return; }
      if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); return; }
      if (mod && e.shiftKey && e.code === 'Space') { e.preventDefault(); showGlobalAsk(); return; }
      if (e.key === 'Escape') {
        if (S.paletteOpen) { closePalette(); return; }
        if (el.modalRoot.classList.contains('open')) { closeModal(); return; }
        if (el.popover.classList.contains('open')) { closePopover(); return; }
        if (el.globalAsk.classList.contains('show')) { hideGlobalAsk(); return; }
        if (el.selectionToolbar.classList.contains('show')) { hideSelectionToolbar(); return; }
        if (S.drawerOpen) closeTasks();
      }
    });
  }

  function autoGrow() {
    el.composerInput.style.height = 'auto';
    el.composerInput.style.height = Math.min(el.composerInput.scrollHeight, 138) + 'px';
  }

  function onAction(action, anchor) {
    switch (action) {
      case 'open-palette': openPalette(); break;
      case 'toggle-tasks': toggleTasks(); break;
      case 'open-todos': openTodos('todos'); break;
      case 'open-reminders': openTodos('reminders'); break;
      case 'open-settings': openSettings(S.settingsTab); break;
      case 'toggle-theme': toggleTheme(); break;
      case 'project-menu': openProjectMenu(anchor); break;
      case 'model-menu': openModelMenu(anchor); break;
      case 'mode-menu': openModeMenu(anchor); break;
      case 'new-chat': newChat(); break;
      case 'chat-history': openHistoryMenu(anchor); break;
      case 'new-task': openTaskModal(); break;
      case 'index-info': toast(currentProject().status === 'syncing' ? '正在增量索引' : '索引已就绪', currentProject().indexed + ' / ' + currentProject().files + ' 个文件 · ' + currentProject().size); break;
      case 'knowledge': toast('知识库将在 M2 开放', '跨项目收藏、标签与全文搜索'); break;
      case 'new-project': toast('打开项目', '桌面端将弹出文件夹选择器（原型演示）'); break;
      case 'collapse-tree': $$('.tree-node', el.fileTree).forEach((n) => n.classList.remove('open')); break;
      case 'project-rules': openRules(); break;
      case 'send': sendMessage(el.composerInput.value); break;
      case 'attach': openAttachMenu(anchor); break;
      case 'ask-file': sendMessage('请总结这份文件的核心内容，并给出 3 个关键结论。', { kind: 'file-summary' }); break;
      case 'enqueue-file': {
        const f = activeFile();
        if (!f) break;
        addJob({ type: 'summarize', icon: 'align', title: '总结 · ' + f.name, meta: f.path + ' · 输出到 输出/', progress: 0, step: '排队中' });
        break;
      }
      case 'preview-more': openPreviewMore(anchor); break;
      case 'preview-search': toast('文件内搜索', 'Ctrl+F 将在桌面端支持（原型演示）'); break;
      case 'outline': toast('大纲', '将根据标题层级生成可跳转目录（M1）'); break;
      case 'code-copy': {
        const f = activeFile();
        if (f) copyText(f.code || '');
        break;
      }
      case 'pdf-prev': {
        const f = activeFile();
        if (f && f.type === 'pdf') {
          S.pdfPage[f.id] = Math.max(1, (S.pdfPage[f.id] || 1) - 1);
          renderPreview();
        }
        break;
      }
      case 'pdf-next': {
        const f = activeFile();
        if (f && f.type === 'pdf') {
          S.pdfPage[f.id] = Math.min(f.pages.length, (S.pdfPage[f.id] || 1) + 1);
          renderPreview();
        }
        break;
      }
      case 'zoom-in': {
        const f = activeFile();
        if (!f) break;
        S.imageScale[f.id] = Math.min(2, (S.imageScale[f.id] || 1) + 0.15);
        renderPreview();
        break;
      }
      case 'zoom-out': {
        const f = activeFile();
        if (!f) break;
        S.imageScale[f.id] = Math.max(0.5, (S.imageScale[f.id] || 1) - 0.15);
        renderPreview();
        break;
      }
      case 'zoom-reset': {
        const f = activeFile();
        if (f) { S.imageScale[f.id] = 1; renderPreview(); }
        break;
      }
      case 'clear-quote': S.pendingQuote = null; renderPendingQuote(); renderContextChips(); updateSendState(); break;
      case 'clear-context': S.mode = 'project'; S.pendingQuote = null; renderPendingQuote(); renderContextChips(); break;
      case 'remove-file-context': S.mode = 'project'; renderContextChips(); break;
      case 'add-todo': addTodo(); break;
      case 'add-reminder': addReminder(); break;
      case 'test-notify': toast('提醒：演示交互原型给团队', '明天 15:00 · 点击通知将打开关联文件', 'success'); break;
      case 'close-modal': closeModal(); break;
      case 'settings-save': saveSettings(); break;
      case 'save-rules': closeModal(); toast('项目规则已保存', '.startnight/rules.md', 'success'); break;
      case 'add-custom-task': addCustomTask(); break;
      case 'clear-index': toast('索引已清理', '下次打开项目时将重新索引（原型演示）', 'warn'); break;
      case 'export-data': toast('导出数据', '项目数据将打包为 zip（原型演示）', 'success'); break;
      case 'win': toast('窗口控制', '在 Electron 桌面端生效', 'warn'); break;
      default: break;
    }
  }

  function openAttachMenu(anchor) {
    const files = filesOfProject().slice(0, 7);
    const html = `<div class="pop-label">附加为上下文</div>` + files.map((f) => popItem({
      iconName: iconFor(f), title: f.name, desc: f.path, value: f.id
    })).join('');
    showPopover(anchor, html, (id) => {
      openFile(id);
      toast('已附加文件上下文', getFile(id).name, 'success');
    });
  }

  function onSelectionAction(kind) {
    if (!S.selection) { hideSelectionToolbar(); return; }
    const quote = selectionAsQuote();
    if (kind === 'ask') {
      S.pendingQuote = quote;
      S.mode = 'file';
      renderPendingQuote();
      renderContextChips();
      updateSendState();
      focusComposer();
      hideSelectionToolbar();
      try { window.getSelection().removeAllRanges(); } catch (e) { /* noop */ }
      return;
    }
    const labels = { explain: '解释这段内容', translate: '翻译这段内容', summarize: '总结这段内容' };
    hideSelectionToolbar();
    try { window.getSelection().removeAllRanges(); } catch (e) { /* noop */ }
    sendMessage(labels[kind] || '解释这段内容', { quote, kind });
  }

  function onMessageAction(action, msgId) {
    const msg = S.messages.find((m) => m.id === msgId);
    if (!msg) return;
    if (action === 'copy') {
      copyText(msg.text || (msg.html || '').replace(/<[^>]+>/g, ''));
      return;
    }
    if (action === 'todo') {
      const title = '跟进：' + (msg.text || 'AI 回答').replace(/\s+/g, ' ').slice(0, 32);
      S.todos.unshift({
        id: uid(), title, note: '来自 AI 回答', priority: 'mid',
        due: '今天', done: false, source: 'ai', link: activeFile() ? activeFile().name : ''
      });
      toast('已加入待办', title, 'success');
      return;
    }
    if (action === 'job') {
      addJob({
        type: 'summarize', icon: 'align',
        title: '整理回答并生成摘要',
        meta: '基于当前会话 · 输出到 输出/摘要-20261112',
        progress: 0, step: '排队中'
      });
      return;
    }
    if (action === 'regen') {
      if (S.chatBusy) { toast('回答生成中', '请稍候', 'warn'); return; }
      const idx = S.messages.findIndex((m) => m.id === msgId);
      if (idx < 0) return;
      const prevUser = S.messages.slice(0, idx).reverse().find((m) => m.role === 'user');
      S.messages.splice(idx, 1);
      renderChat();
      const reply = prevUser
        ? buildReply({
            kind: prevUser.kind || 'general',
            quote: prevUser.quote,
            text: prevUser.text,
            file: getFile(prevUser.fileId) || activeFile(),
            mode: prevUser.mode || S.mode
          })
        : buildReply({ kind: 'general', text: '重新生成', file: activeFile(), mode: S.mode });
      setTimeout(() => startStreaming(reply), 240);
    }
  }

  function onJobAction(action, id) {
    const j = S.jobs.find((x) => x.id === id);
    if (!j) return;
    if (action === 'pause') { j.status = 'paused'; j.step = '已暂停'; j.detail = '保留当前进度'; toast('任务已暂停', j.title, 'warn'); }
    if (action === 'resume') { j.status = 'queued'; j.step = '排队中'; j.detail = '等待调度'; toast('任务已恢复', j.title, 'success'); }
    if (action === 'cancel') { j.status = 'canceled'; j.step = '已取消'; j.detail = ''; toast('任务已取消', j.title); }
    if (action === 'retry') { j.status = 'queued'; j.progress = 0; j.step = '排队中'; j.detail = '等待重试'; }
    if (action === 'open') { toast('打开结果', j.title + ' · 输出目录（原型演示）', 'success'); }
    renderJobs();
    renderStatus();
  }

  function gotoCitation(fileId, citeKey, page, line) {
    const f = getFile(fileId);
    if (!f) { toast('引用不可用', '目标文件不在当前原型中', 'warn'); return; }
    if (f.type === 'pdf' && page) S.pdfPage[f.id] = +page;
    openFile(fileId);
    setTimeout(() => {
      let target = null;
      if (citeKey) target = el.previewViewport.querySelector(`[data-cite="${citeKey}"]`);
      if (!target && line) target = el.previewViewport.querySelector(`[data-line="${line}"]`);
      if (!target && page) target = el.previewViewport.querySelector('.pdf-page');
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('cite-flash');
        setTimeout(() => target.classList.remove('cite-flash'), 2100);
      } else {
        toast('已打开文件', f.name + '（原型未标注引用位置）');
      }
    }, 80);
  }

  function onGlobalAskAction(action) {
    if (action === 'close' || action === 'ignore') { hideGlobalAsk(); return; }
    const quote = {
      text: '把这段架构改成事件驱动，并列出需要改动的模块和风险。',
      fileId: '',
      fileLabel: '微信 · 项目群',
      locator: '全局划词',
      cite: '', line: '', page: ''
    };
    if (action === 'ask') {
      S.mode = 'global';
      S.pendingQuote = quote;
      hideGlobalAsk();
      renderPendingQuote();
      renderContextChips();
      updateSendState();
      focusComposer();
      return;
    }
    if (action === 'translate') {
      hideGlobalAsk();
      S.mode = 'global';
      renderContextChips();
      sendMessage('翻译这段内容', { quote, kind: 'translate', mode: 'global' });
    }
  }

  /* ================= Init ================= */

  function init() {
    cacheDom();
    try {
      const stored = localStorage.getItem('sn-theme');
      if (stored === 'light' || stored === 'dark') S.settings.theme = stored;
    } catch (e) { /* noop */ }
    S.messages = S.chatSessions[S.projectId];
    applyTheme(S.settings.theme);
    wire();
    renderProjectUI();
    renderTree();
    renderTabs();
    renderPreview();
    renderPendingQuote();
    renderContextChips();
    renderChat();
    renderStatus();
    renderJobs();
    updateSendState();
    autoGrow();
    setTimeout(() => {
      toast('交互原型已就绪', '选中预览中的文字试试划词提问 · Ctrl K 打开命令面板', 'success');
    }, 700);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
