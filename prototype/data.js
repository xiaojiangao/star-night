/* StartNight prototype — mock data */
window.SN_DATA = (() => {
  const projects = [
    {
      id: 'p1',
      name: 'StartNight 产品设计',
      path: 'C:\\workspaces\\startnight',
      short: 'SN',
      files: 42,
      indexed: 42,
      size: '18.4 MB',
      status: 'ready',
      lastIndex: '刚刚更新',
      defaultFile: 'prd'
    },
    {
      id: 'p2',
      name: 'startnight-app',
      path: 'C:\\workspaces\\startnight-app',
      short: 'APP',
      files: 128,
      indexed: 126,
      size: '86.2 MB',
      status: 'syncing',
      lastIndex: '3 分钟前',
      defaultFile: 'pkg-json'
    }
  ];

  const prdHtml = `
    <h1>StartNight 产品需求文档</h1>
    <p class="doc-lead">以「文件 / 项目」为上下文、以「任务队列」为执行层的本地优先 AI 工作台。</p>
    <div class="callout"><strong>v0.1 · 设计确认中</strong> · 2026-11-12 · Windows 桌面（Electron）</div>
    <div class="pill-row">
      <span class="pill accent">全格式预览</span>
      <span class="pill">划词即问</span>
      <span class="pill">项目级上下文</span>
      <span class="pill teal">任务队列</span>
      <span class="pill">待办提醒</span>
    </div>

    <h2>1. 产品定位</h2>
    <p data-cite="p1">StartNight 把<strong>读取资料 → 划词提问 → 引用回原文 → 沉淀任务</strong>连成一个闭环。它不是又一个聊天框，而是一个有明确上下文落点的工作台：文件就在手边，答案能回到原文，长任务不会打断你。</p>
    <blockquote data-cite="p1">设计原则：引用优先、本地优先、不打断、可恢复、可退出。</blockquote>
    <p data-cite="p1">核心差异化不在模型，而在<strong>上下文与执行</strong>：项目是持久的，索引、规则、记忆、会话都挂在项目上；AI 可以直接创建待办、提醒和后台任务。</p>

    <h2>2. 目标用户</h2>
    <table data-cite="p2">
      <thead><tr><th>用户</th><th>典型场景</th><th>核心诉求</th></tr></thead>
      <tbody>
        <tr><td>独立开发者</td><td>读需求、理解代码库、批量生成文档</td><td>项目级上下文、代码与文档混合检索</td></tr>
        <tr><td>产品 / 研究</td><td>读 PDF、竞品资料、整理结论</td><td>划词提问、引用可追溯、批量总结</td></tr>
        <tr><td>知识工作者</td><td>整理资料、写报告、跟进事项</td><td>待办提醒、后台任务、结果落盘</td></tr>
      </tbody>
    </table>

    <h2>3. 核心闭环</h2>
    <ol class="steps" data-cite="p3">
      <li><strong>读资料 → 划词问 → 带回原文</strong>：选中即问，回答中的引用可点击回到段落。</li>
      <li><strong>项目提问 → 检索 → 落地</strong>：跨代码与文档检索，结论可转成测试任务。</li>
      <li><strong>一句话 → 提醒 / 队列 → 通知</strong>：AI 创建提醒与后台任务，完成后通知。</li>
    </ol>

    <h2>4. 功能范围</h2>
    <h3>P0 · MVP</h3>
    <ul data-cite="p4">
      <li><strong>全格式预览</strong>：Markdown、PDF、Office、代码、图片、表格、音视频，未知格式兜底。</li>
      <li><strong>划词即问</strong>：预览内工具条 + 全局划词，自动附带文件、位置与项目上下文。</li>
      <li><strong>整文件 / 项目问答</strong>：长文分段检索汇总，代码符号精确匹配，引用到页码与行号。</li>
      <li><strong>待办与提醒</strong>：截止时间、优先级、关联文件；桌面通知与重复规则。</li>
      <li><strong>任务队列</strong>：索引、批量总结、生成报告、导出；支持暂停、重试与重启恢复。</li>
      <li><strong>多 Provider</strong>：Claude、OpenAI 兼容、Ollama，按对话 / 索引 / 批量任务分别路由。</li>
    </ul>

    <h3>P1 · 拉开差距</h3>
    <ul data-cite="p4">
      <li>全局划词浮窗、MCP 工具生态、网页抓取与联网搜索。</li>
      <li>Artifacts 画布、Office 导出、提醒的自然语言解析。</li>
      <li>本地嵌入模型、自动更新与崩溃恢复。</li>
    </ul>

    <h2>5. 关键指标</h2>
    <table data-cite="p5">
      <thead><tr><th>指标</th><th>目标</th><th>测量方式</th></tr></thead>
      <tbody>
        <tr><td>引用可点击率</td><td>100%</td><td>回答内引用是否全部可定位</td></tr>
        <tr><td>引用一致率</td><td>≥ 90%</td><td>人工抽检引用片段与结论</td></tr>
        <tr><td>首次索引</td><td>1 万文件 &lt; 10 分钟</td><td>后台任务耗时</td></tr>
        <tr><td>划词响应</td><td>&lt; 100ms</td><td>选区到工具条出现</td></tr>
        <tr><td>任务恢复率</td><td>100%</td><td>强制退出后重跑</td></tr>
      </tbody>
    </table>

    <h2>6. 里程碑</h2>
    <table data-cite="p6">
      <thead><tr><th>阶段</th><th>内容</th><th>预估</th></tr></thead>
      <tbody>
        <tr><td>M0 骨架</td><td>工程、项目打开、文件树、5 类预览、基础对话</td><td>1–1.5 周</td></tr>
        <tr><td>M1 问</td><td>划词、整文件问答、引用跳转、会话持久化</td><td>1.5 周</td></tr>
        <tr><td>M2 项目</td><td>索引、混合检索、项目问答、忽略规则</td><td>2–3 周</td></tr>
        <tr><td>M3 做</td><td>任务队列、待办、提醒、崩溃恢复</td><td>1.5–2 周</td></tr>
      </tbody>
    </table>

    <hr>
    <p><em>完整文档见 docs/PRD.md；技术方案见 docs/TECH_DESIGN.md。当前页面是交互原型中的只读预览。</em></p>
  `;

  const competitorHtml = `
    <h1>竞品分析</h1>
    <p class="doc-lead">我们不需要在每一个维度上赢，只需要把「读资料、问项目、派任务」做成一个闭环。</p>
    <div class="callout"><strong>结论先行：</strong>Cursor / Claude Code 强在改代码，NotebookLM 强在读资料带引用，Raycast 强在随手唤起。待办、提醒与后台队列几乎是共同空白。</div>

    <h2>能力对比</h2>
    <table data-cite="c1">
      <thead><tr><th>能力</th><th>Cursor</th><th>Claude</th><th>NotebookLM</th><th>Raycast</th></tr></thead>
      <tbody>
        <tr><td>全格式文件预览</td><td>代码为主</td><td>附件较弱</td><td>PDF / 网页</td><td>无</td></tr>
        <tr><td>划词即问</td><td>⌘K 偏代码</td><td>有限</td><td>无</td><td>选中文本</td></tr>
        <tr><td>整文件问答</td><td>@file</td><td>附件对话</td><td>强 + 引用</td><td>无</td></tr>
        <tr><td>项目级理解</td><td>强</td><td>强</td><td>Notebook 级</td><td>无</td></tr>
        <tr><td>待办 / 提醒</td><td>无</td><td>无</td><td>无</td><td>弱</td></tr>
        <tr><td>后台任务队列</td><td>部分</td><td>有</td><td>无</td><td>无</td></tr>
        <tr><td>多模型</td><td>多</td><td>单</td><td>单</td><td>多</td></tr>
        <tr><td>本地优先</td><td>云索引</td><td>本地为主</td><td>云</td><td>本地为主</td></tr>
      </tbody>
    </table>

    <h2>我们的空位</h2>
    <blockquote data-cite="c2">把一个工作台里的「读、问、做、记」连起来：预览里选中就能问，回答能回到原文，长任务进队列，待办和提醒是原生能力。</blockquote>
    <ul data-cite="c2">
      <li><strong>引用信任</strong>：所有文件回答必须能点回页码 / 行号，无依据时明确拒答。</li>
      <li><strong>执行闭环</strong>：回答可以一键转成待办、提醒或后台任务，而不是停在聊天里。</li>
      <li><strong>混合项目</strong>：同一个项目里同时索引代码、PDF、Office 与表格。</li>
      <li><strong>可控成本</strong>：本地嵌入 + 多 Provider 路由，敏感资料可只走本地模型。</li>
    </ul>

    <h2>优先级判断</h2>
    <table data-cite="c2">
      <thead><tr><th>优先级</th><th>能力</th><th>原因</th></tr></thead>
      <tbody>
        <tr><td>P0</td><td>引用溯源、混合检索、增量索引</td><td>决定回答是否可信、是否可用</td></tr>
        <tr><td>P0</td><td>划词、项目问答、任务队列</td><td>构成核心闭环</td></tr>
        <tr><td>P1</td><td>全局划词、MCP、导出</td><td>提升频率与生态</td></tr>
        <tr><td>P2</td><td>插件市场、同步、团队</td><td>规模化之后再做</td></tr>
      </tbody>
    </table>
    <hr>
    <p><em>对比基于公开能力与典型使用方式，截止 2026-11，仅用于确定差异点。</em></p>
  `;

  const interactionHtml = `
    <h1>交互规范</h1>
    <p class="doc-lead">高信息密度、低打断、引用清晰。动效克制，状态永远可见。</p>

    <h2>布局</h2>
    <p data-cite="i1">主界面采用「图标栏 + 文件树 + 预览 + 对话」四段式布局。任务队列从底部升起，覆盖预览与对话，但不阻塞状态栏；待办与提醒使用居中浮层，避免与对话抢空间。</p>
    <ul data-cite="i1">
      <li>左侧图标栏宽度 56px，只放一级入口。</li>
      <li>文件树 268px，可折叠；项目切换与索引状态固定顶部。</li>
      <li>对话面板 404px，上下文 chips 固定在消息区上方。</li>
      <li>任务抽屉高度 330px，可随时收起，状态栏保留入口。</li>
    </ul>

    <h2>色彩与层级</h2>
    <div class="swatches">
      <div class="swatch"><i style="background:#8b7cff"></i><span>主色 #8B7CFF</span></div>
      <div class="swatch"><i style="background:#4fd1c5"></i><span>引用 #4FD1C5</span></div>
      <div class="swatch"><i style="background:#f5a65b"></i><span>警示 #F5A65B</span></div>
      <div class="swatch"><i style="background:#57d39b"></i><span>完成 #57D39B</span></div>
      <div class="swatch"><i style="background:#ef6b6b"></i><span>失败 #EF6B6B</span></div>
    </div>
    <p data-cite="i2">颜色只编码状态，不编码装饰：紫色代表 AI 与选中，青色代表引用与本地，橙色代表需要注意，绿色代表完成。正文不使用高饱和色。</p>

    <h2>划词工具条</h2>
    <ol class="steps" data-cite="i3">
      <li>选区 ≥ 2 字符且位于预览区时出现，优先在选区上方 8px。</li>
      <li>上方空间不足时翻转到下方；滚动或点击空白立即消失。</li>
      <li>「问 AI」把引用卡片填入输入框，不直接发送；解释 / 翻译 / 总结可直接发送。</li>
      <li>跨页选择记录起止页码；引用 chips 显示文件与位置。</li>
    </ol>

    <h2>引用规则</h2>
    <blockquote data-cite="i3">引用只能来自检索结果。模型输出内部片段编号，服务端解析为可点击引用；无法解析的编号直接移除。</blockquote>
    <ul data-cite="i3">
      <li>格式：文件名 · 第 12–18 行，或 文件名 · P.7。</li>
      <li>点击：切换到对应标签，滚动到位置并高亮 1.9 秒。</li>
      <li>没有依据时明确回答「未在项目资料中找到」，不编造路径。</li>
    </ul>

    <h2>任务状态</h2>
    <table data-cite="i4">
      <thead><tr><th>状态</th><th>视觉</th><th>可用操作</th></tr></thead>
      <tbody>
        <tr><td>排队</td><td>灰色标签 + 排队位置</td><td>取消、提升优先级</td></tr>
        <tr><td>运行</td><td>紫色标签 + 进度条</td><td>暂停、取消、查看日志</td></tr>
        <tr><td>暂停</td><td>橙色标签 + 保留进度</td><td>继续、取消</td></tr>
        <tr><td>完成</td><td>绿色标签 + 结果入口</td><td>打开结果、再次运行</td></tr>
        <tr><td>失败</td><td>红色标签 + 错误摘要</td><td>重试、查看日志</td></tr>
      </tbody>
    </table>

    <h2>动效</h2>
    <ul data-cite="i4">
      <li>时长 150–220ms，使用 ease-out；不使用大幅位移。</li>
      <li>流式输出是唯一的持续动效；任务进度条使用线性过渡。</li>
      <li>尊重 prefers-reduced-motion，关闭打字机与脉冲效果。</li>
    </ul>
  `;

  const readmeHtml = `
    <h1>StartNight</h1>
    <p class="doc-lead">本地优先的 AI 工作台。读文件、问项目、派任务，在一个窗口里完成。</p>
    <h2>当前状态</h2>
    <p>v0.1 交互原型。工程尚未初始化，本轮交付为 <code>docs/PRD.md</code>、<code>docs/TECH_DESIGN.md</code> 与 <code>prototype/</code>。</p>
    <h2>原型入口</h2>
    <ul>
      <li>直接打开 <code>prototype/index.html</code>，无需构建。</li>
      <li><code>Ctrl K</code> 打开命令面板；在预览中选中文字体验划词提问。</li>
      <li>点击引用 chips 可跳转并高亮原文。</li>
      <li>任务抽屉、待办浮层、设置与多模型切换均可交互。</li>
    </ul>
    <h2>技术栈（计划）</h2>
    <table>
      <thead><tr><th>层</th><th>选型</th></tr></thead>
      <tbody>
        <tr><td>桌面壳</td><td>Electron + electron-builder</td></tr>
        <tr><td>前端</td><td>React 18 + TypeScript + Vite</td></tr>
        <tr><td>存储</td><td>SQLite + FTS5 + sqlite-vec</td></tr>
        <tr><td>解析</td><td>JS 解析器 + Python sidecar</td></tr>
        <tr><td>队列</td><td>SQLite 持久化 + worker_threads</td></tr>
        <tr><td>模型</td><td>Claude / OpenAI 兼容 / Ollama</td></tr>
      </tbody>
    </table>
  `;

  const appReadmeHtml = `
    <h1>startnight-app</h1>
    <p class="doc-lead">StartNight 桌面端仓库（原型占位）。</p>
    <h2>开发</h2>
    <pre><code>npm install
npm run electron:dev</code></pre>
    <h2>目录</h2>
    <ul>
      <li><code>electron/</code> 主进程、服务、Provider、索引与队列</li>
      <li><code>src/</code> React 渲染层与预览器</li>
      <li><code>shared/</code> 主/渲染共享类型</li>
      <li><code>sidecar/</code> Python 解析服务</li>
    </ul>
    <p>详细设计见上级项目中的 <code>docs/TECH_DESIGN.md</code>。</p>
  `;

  const mainTs = [
    "import { app, BrowserWindow, ipcMain } from 'electron';",
    "import path from 'node:path';",
    "import { registerProjectIpc } from './ipc/project';",
    "import { registerChatIpc } from './ipc/chat';",
    "import { TaskService } from './services/tasks';",
    "",
    "let mainWindow: BrowserWindow | null = null;",
    "",
    "function createWindow() {",
    "  mainWindow = new BrowserWindow({",
    "    width: 1440,",
    "    height: 900,",
    "    minWidth: 1120,",
    "    minHeight: 720,",
    "    backgroundColor: '#0d1016',",
    "    titleBarStyle: 'hidden',",
    "    webPreferences: {",
    "      preload: path.join(__dirname, 'preload.js'),",
    "      contextIsolation: true,",
    "      nodeIntegration: false,",
    "      sandbox: true,",
    "    },",
    "  });",
    "",
    "  mainWindow.loadFile('dist/index.html');",
    "}",
    "",
    "app.whenReady().then(() => {",
    "  registerProjectIpc(ipcMain);",
    "  registerChatIpc(ipcMain);",
    "  TaskService.instance.start();",
    "  createWindow();",
    "});",
    "",
    "app.on('window-all-closed', () => {",
    "  if (process.platform !== 'darwin') app.quit();",
    "});"
  ].join('\n');

  const indexerTs = [
    "import { walkProject } from './walker';",
    "import { parseFile } from './parser';",
    "import { chunkFile } from './chunker';",
    "import { embedBatch } from './embed';",
    "import { db } from '../db';",
    "",
    "export async function indexProject(projectId: string, signal: AbortSignal) {",
    "  const files = await walkProject(projectId, {",
    "    ignore: ['.git', 'node_modules', 'dist', '.next'],",
    "  });",
    "",
    "  for (const file of files) {",
    "    if (signal.aborted) throw new Error('index aborted');",
    "",
    "    const parsed = await parseFile(file);",
    "    if (!parsed.text) {",
    "      db.markFileSkipped(file.id);",
    "      continue;",
    "    }",
    "",
    "    const chunks = chunkFile(parsed, { target: 600, overlap: 80 });",
    "    const vectors = await embedBatch(chunks.map((c) => c.content));",
    "",
    "    db.transaction(() => {",
    "      db.upsertChunks(file, chunks);",
    "      db.upsertVectors(chunks, vectors);",
    "      db.markFileReady(file.id);",
    "    })();",
    "  }",
    "}",
    "",
    "export async function searchProject(projectId: string, query: string) {",
    "  const fts = await db.ftsSearch(projectId, query, 50);",
    "  const vec = await db.vectorSearch(projectId, await embed(query), 50);",
    "  const merged = reciprocalRankFusion(fts, vec);",
    "  return db.expandNeighbors(merged.slice(0, 8));",
    "}"
  ].join('\n');

  const ipcTs = [
    "import { ipcMain } from 'electron';",
    "import { z } from 'zod';",
    "import { ProjectService } from '../services/project';",
    "import { ChatService } from '../services/chat';",
    "",
    "const OpenProject = z.object({ path: z.string().min(1) });",
    "",
    "const AskFile = z.object({",
    "  projectId: z.string(),",
    "  fileId: z.string(),",
    "  question: z.string().min(1),",
    "  selection: z.string().optional(),",
    "});",
    "",
    "export function registerIpc() {",
    "  ipcMain.handle('project:open', async (_event, input) => {",
    "    const { path } = OpenProject.parse(input);",
    "    return ProjectService.open(path);",
    "  });",
    "",
    "  ipcMain.handle('chat:ask', async (event, input) => {",
    "    const req = AskFile.parse(input);",
    "    return ChatService.stream(req, (chunk) => {",
    "      event.sender.send('chat:chunk', chunk);",
    "    });",
    "  });",
    "}",
    "",
    "const Tools = {",
    "  search_project: { permission: 'allow' },",
    "  read_file: { permission: 'allow' },",
    "  create_todo: { permission: 'ask' },",
    "  enqueue_job: { permission: 'ask' },",
    "  apply_patch: { permission: 'strong' },",
    "} as const;"
  ].join('\n');

  const appTsx = [
    "import { useEffect } from 'react';",
    "import { useProjectStore } from './stores/project';",
    "import { Sidebar } from './components/Sidebar';",
    "import { PreviewPane } from './components/PreviewPane';",
    "import { ChatPanel } from './components/ChatPanel';",
    "import { TaskDrawer } from './components/TaskDrawer';",
    "",
    "export function App() {",
    "  const loadRecent = useProjectStore((s) => s.loadRecent);",
    "",
    "  useEffect(() => {",
    "    loadRecent();",
    "  }, [loadRecent]);",
    "",
    "  return (",
    "    <div className=\"workspace\">",
    "      <Sidebar />",
    "      <PreviewPane />",
    "      <ChatPanel />",
    "      <TaskDrawer />",
    "    </div>",
    "  );",
    "}"
  ].join('\n');

  const chatPanelTsx = [
    "import { useChatStore } from '../stores/chat';",
    "import { CitationChip } from './CitationChip';",
    "import { useSelection } from '../hooks/useSelection';",
    "",
    "export function ChatPanel() {",
    "  const { messages, send, streaming } = useChatStore();",
    "  const selection = useSelection();",
    "",
    "  return (",
    "    <aside className=\"chat-panel\">",
    "      <header className=\"chat-head\">AI 助手</header>",
    "      <div className=\"messages\">",
    "        {messages.map((m) => (",
    "          <article key={m.id} className={`msg ${m.role}`}>",
    "            <div className=\"msg-body\">{m.content}</div>",
    "            <div className=\"citations\">",
    "              {m.citations?.map((c) => (",
    "                <CitationChip key={c.id} citation={c} />",
    "              ))}",
    "            </div>",
    "          </article>",
    "        ))}",
    "      </div>",
    "      <Composer",
    "        pendingQuote={selection.quote}",
    "        disabled={streaming}",
    "        onSend={send}",
    "      />",
    "    </aside>",
    "  );",
    "}"
  ].join('\n');

  const packageJson = [
    "{",
    "  \"name\": \"startnight\",",
    "  \"version\": \"0.1.0\",",
    "  \"private\": true,",
    "  \"main\": \"dist-electron/main.js\",",
    "  \"scripts\": {",
    "    \"dev\": \"vite\",",
    "    \"build\": \"tsc -b && vite build\",",
    "    \"electron:dev\": \"concurrently \\\"vite\\\" \\\"wait-on http://localhost:5173 && electron .\\\"\",",
    "    \"test\": \"vitest run\"",
    "  },",
    "  \"dependencies\": {",
    "    \"react\": \"^18.3.1\",",
    "    \"zustand\": \"^5.0.1\",",
    "    \"better-sqlite3\": \"^11.5.0\",",
    "    \"sqlite-vec\": \"^0.1.6\",",
    "    \"electron\": \"^33.2.0\"",
    "  },",
    "  \"devDependencies\": {",
    "    \"typescript\": \"^5.6.3\",",
    "    \"vite\": \"^5.4.11\",",
    "    \"vitest\": \"^2.1.5\",",
    "    \"electron-builder\": \"^25.1.8\"",
    "  }",
    "}"
  ].join('\n');

  const viteConfig = [
    "import { defineConfig } from 'vite';",
    "import react from '@vitejs/plugin-react';",
    "import path from 'node:path';",
    "",
    "export default defineConfig({",
    "  plugins: [react()],",
    "  base: './',",
    "  resolve: {",
    "    alias: {",
    "      '@': path.resolve(__dirname, 'src'),",
    "      '@shared': path.resolve(__dirname, 'shared'),",
    "    },",
    "  },",
    "  build: {",
    "    outDir: 'dist',",
    "    sourcemap: true,",
    "  },",
    "});"
  ].join('\n');

  const archSvg = `
    <svg viewBox="0 0 920 540" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Microsoft YaHei, sans-serif">
      <defs>
        <linearGradient id="abg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#10141d"/>
          <stop offset="1" stop-color="#0a0c12"/>
        </linearGradient>
        <marker id="aarrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
          <path d="M0 0 L7 3.5 L0 7 Z" fill="#5b6579"/>
        </marker>
      </defs>
      <rect width="920" height="540" rx="16" fill="url(#abg)"/>
      <circle cx="830" cy="60" r="130" fill="#8b7cff" opacity=".06"/>
      <circle cx="120" cy="470" r="120" fill="#4fd1c5" opacity=".05"/>
      <text x="34" y="42" fill="#e8ebf2" font-size="18" font-weight="600">StartNight 架构</text>
      <text x="34" y="62" fill="#6e788c" font-size="11">Electron · 本地优先 · 多 Provider</text>

      <rect x="34" y="96" width="264" height="370" rx="12" fill="#12161f" stroke="#293042"/>
      <text x="52" y="124" fill="#a4adbf" font-size="11" font-weight="600">RENDERER</text>
      <text x="52" y="140" fill="#5f687a" font-size="9">Chromium · sandbox</text>
      <rect x="50" y="158" width="232" height="60" rx="8" fill="#181e2a" stroke="#8b7cff" stroke-opacity=".45"/>
      <text x="64" y="182" fill="#e8ebf2" font-size="11.5">预览渲染器</text>
      <text x="64" y="199" fill="#7d8799" font-size="9">Markdown · PDF · Office · 代码</text>
      <rect x="50" y="228" width="232" height="60" rx="8" fill="#181e2a" stroke="#2b3344"/>
      <text x="64" y="252" fill="#e8ebf2" font-size="11.5">对话与引用</text>
      <text x="64" y="269" fill="#7d8799" font-size="9">划词 · 上下文 · 引用跳转</text>
      <rect x="50" y="298" width="232" height="60" rx="8" fill="#181e2a" stroke="#2b3344"/>
      <text x="64" y="322" fill="#e8ebf2" font-size="11.5">任务 / 待办</text>
      <text x="64" y="339" fill="#7d8799" font-size="9">队列视图 · 提醒 · 通知</text>
      <rect x="50" y="372" width="232" height="72" rx="8" fill="#141822" stroke="#2b3344" stroke-dasharray="4 4"/>
      <text x="64" y="395" fill="#8b93a4" font-size="9.5">preload / typed IPC</text>
      <text x="64" y="412" fill="#5f687a" font-size="9">contextBridge · 无 Node 权限</text>
      <text x="64" y="428" fill="#4fd1c5" font-size="8.5">所有能力经白名单通道</text>

      <rect x="328" y="96" width="264" height="370" rx="12" fill="#12161f" stroke="#293042"/>
      <text x="346" y="124" fill="#a4adbf" font-size="11" font-weight="600">MAIN PROCESS</text>
      <text x="346" y="140" fill="#5f687a" font-size="9">Node · services · SQLite</text>
      <rect x="344" y="158" width="232" height="44" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="358" y="185" fill="#d7dce8" font-size="10.5">Project · File · Search</text>
      <rect x="344" y="210" width="232" height="44" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="358" y="237" fill="#d7dce8" font-size="10.5">Chat · Context · Citations</text>
      <rect x="344" y="262" width="232" height="44" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="358" y="289" fill="#d7dce8" font-size="10.5">Task · Reminder · Settings</text>
      <rect x="344" y="314" width="232" height="44" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="358" y="341" fill="#d7dce8" font-size="10.5">Provider router · Keychain</text>
      <rect x="344" y="376" width="232" height="68" rx="8" fill="#10141d" stroke="#4fd1c5" stroke-opacity=".35"/>
      <ellipse cx="460" cy="390" rx="52" ry="8" fill="#18202b" stroke="#4fd1c5" stroke-opacity=".4"/>
      <path d="M408 390 v26 a52 8 0 0 0 104 0 v-26" fill="#141b25" stroke="#4fd1c5" stroke-opacity=".4"/>
      <text x="460" y="418" text-anchor="middle" fill="#4fd1c5" font-size="9.5">SQLite · FTS5 · sqlite-vec</text>

      <rect x="622" y="96" width="264" height="370" rx="12" fill="#12161f" stroke="#293042"/>
      <text x="640" y="124" fill="#a4adbf" font-size="11" font-weight="600">WORKERS &amp; PROVIDERS</text>
      <text x="640" y="140" fill="#5f687a" font-size="9">后台执行 · 可恢复</text>
      <rect x="638" y="158" width="232" height="48" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="652" y="179" fill="#d7dce8" font-size="10.5">Index Worker</text>
      <text x="652" y="194" fill="#7d8799" font-size="8.5">解析 · 分块 · 嵌入</text>
      <rect x="638" y="214" width="232" height="48" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="652" y="235" fill="#d7dce8" font-size="10.5">Task Worker</text>
      <text x="652" y="250" fill="#7d8799" font-size="8.5">批量总结 · 报告 · 导出</text>
      <rect x="638" y="270" width="232" height="48" rx="7" fill="#181e2a" stroke="#2b3344"/>
      <text x="652" y="291" fill="#d7dce8" font-size="10.5">Python Sidecar</text>
      <text x="652" y="306" fill="#7d8799" font-size="8.5">markitdown · OCR · 表格</text>
      <rect x="638" y="326" width="232" height="58" rx="8" fill="#171522" stroke="#8b7cff" stroke-opacity=".4"/>
      <text x="652" y="348" fill="#b7aaff" font-size="10.5">Claude · OpenAI 兼容 · Ollama</text>
      <text x="652" y="365" fill="#7d8799" font-size="8.5">对话 / 快速 / 嵌入 / 批量 分别路由</text>
      <rect x="638" y="392" width="232" height="52" rx="8" fill="#141822" stroke="#f5a65b" stroke-opacity=".3"/>
      <text x="652" y="413" fill="#f5a65b" font-size="9.5">权限与安全</text>
      <text x="652" y="429" fill="#7d8799" font-size="8.5">路径白名单 · diff 审批 · 密钥加密</text>

      <path d="M296 190 H326" stroke="#5b6579" stroke-width="1.2" marker-end="url(#aarrow)"/>
      <path d="M296 344 H326" stroke="#5b6579" stroke-width="1.2" marker-end="url(#aarrow)"/>
      <path d="M604 190 H620" stroke="#5b6579" stroke-width="1.2" marker-end="url(#aarrow)"/>
      <path d="M604 240 H620" stroke="#5b6579" stroke-width="1.2" marker-end="url(#aarrow)"/>
      <path d="M604 410 H620" stroke="#5b6579" stroke-width="1.2" marker-end="url(#aarrow)"/>
      <text x="34" y="502" fill="#5f687a" font-size="9">渲染进程只通过 typed IPC 访问能力；长任务一律进入持久化队列，应用退出后可恢复。</text>
      <text x="34" y="520" fill="#4b5466" font-size="9">原型示意图 · 详细方案见 docs/TECH_DESIGN.md</text>
    </svg>
  `;

  const sketchSvg = `
    <svg viewBox="0 0 920 560" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Microsoft YaHei, sans-serif">
      <rect width="920" height="560" rx="16" fill="#0d1017"/>
      <rect x="28" y="28" width="864" height="504" rx="12" fill="#10141b" stroke="#2a3142"/>
      <rect x="28" y="28" width="864" height="42" rx="12" fill="#141924"/>
      <circle cx="52" cy="49" r="5" fill="#8b7cff"/>
      <rect x="66" y="43" width="54" height="11" rx="4" fill="#323a4d"/>
      <rect x="360" y="39" width="200" height="21" rx="6" fill="#1a202c" stroke="#2d3546"/>
      <rect x="818" y="40" width="58" height="18" rx="5" fill="#1a202c" stroke="#2d3546"/>
      <rect x="28" y="70" width="46" height="462" fill="#121720"/>
      <rect x="38" y="86" width="26" height="26" rx="7" fill="#8b7cff" opacity=".24"/>
      <rect x="38" y="122" width="26" height="26" rx="7" fill="#1b2130"/>
      <rect x="38" y="158" width="26" height="26" rx="7" fill="#1b2130"/>
      <rect x="38" y="194" width="26" height="26" rx="7" fill="#1b2130"/>
      <rect x="74" y="70" width="220" height="462" fill="#131821" stroke="#222939"/>
      <rect x="88" y="86" width="192" height="32" rx="7" fill="#1a2130"/>
      <circle cx="106" cy="102" r="10" fill="#8b7cff" opacity=".35"/>
      <rect x="123" y="94" width="94" height="7" rx="3" fill="#3c4558"/>
      <rect x="123" y="106" width="62" height="5" rx="2" fill="#2a3242"/>
      <rect x="88" y="130" width="192" height="26" rx="6" fill="#171d29" stroke="#252d3d"/>
      <rect x="88" y="168" width="192" height="44" rx="7" fill="#171d29" stroke="#252d3d"/>
      <rect x="100" y="181" width="80" height="5" rx="2" fill="#394254"/>
      <rect x="100" y="194" width="150" height="3" rx="1" fill="#232b3a"/>
      <rect x="100" y="198" width="118" height="3" rx="1" fill="#252d3c"/>
      <rect x="88" y="228" width="60" height="6" rx="3" fill="#394254"/>
      <rect x="88" y="246" width="192" height="24" rx="5" fill="#181f2c"/>
      <rect x="104" y="255" width="72" height="6" rx="2" fill="#3a4356"/>
      <rect x="88" y="276" width="192" height="24" rx="5" fill="#1e1a31" stroke="#8b7cff" stroke-opacity=".35"/>
      <rect x="104" y="285" width="92" height="6" rx="2" fill="#8b7cff" opacity=".55"/>
      <rect x="88" y="306" width="192" height="24" rx="5" fill="#181f2c"/>
      <rect x="104" y="315" width="64" height="6" rx="2" fill="#3a4356"/>
      <rect x="88" y="336" width="192" height="24" rx="5" fill="#181f2c"/>
      <rect x="104" y="345" width="82" height="6" rx="2" fill="#3a4356"/>
      <rect x="88" y="366" width="192" height="24" rx="5" fill="#181f2c"/>
      <rect x="104" y="375" width="58" height="6" rx="2" fill="#3a4356"/>
      <rect x="88" y="396" width="192" height="24" rx="5" fill="#181f2c"/>
      <rect x="104" y="405" width="76" height="6" rx="2" fill="#3a4356"/>
      <rect x="88" y="482" width="192" height="30" rx="6" fill="#171d29" stroke="#252d3d"/>
      <rect x="294" y="70" width="404" height="462" fill="#0e1218" stroke="#222939"/>
      <rect x="294" y="70" width="404" height="36" fill="#121720"/>
      <rect x="308" y="82" width="74" height="13" rx="4" fill="#242c3b"/>
      <rect x="390" y="82" width="62" height="13" rx="4" fill="#1a202c"/>
      <rect x="294" y="106" width="404" height="28" fill="#0f131a"/>
      <rect x="308" y="115" width="120" height="7" rx="3" fill="#333c4e"/>
      <rect x="328" y="156" width="336" height="26" rx="4" fill="#2b3345" opacity=".5"/>
      <rect x="328" y="196" width="250" height="11" rx="4" fill="#3a4459"/>
      <rect x="328" y="218" width="300" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="232" width="282" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="246" width="310" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="274" width="302" height="16" rx="4" fill="#8b7cff" opacity=".22"/>
      <rect x="328" y="304" width="268" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="318" width="290" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="332" width="220" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="360" width="316" height="60" rx="7" fill="#151b26" stroke="#263042"/>
      <rect x="342" y="374" width="120" height="6" rx="3" fill="#394254"/>
      <rect x="342" y="388" width="250" height="4" rx="2" fill="#232b3a"/>
      <rect x="342" y="398" width="210" height="4" rx="2" fill="#232b3a"/>
      <rect x="328" y="444" width="310" height="6" rx="3" fill="#252d3c"/>
      <rect x="328" y="458" width="280" height="6" rx="3" fill="#252d3c"/>
      <rect x="698" y="70" width="194" height="462" fill="#121720" stroke="#222939"/>
      <circle cx="720" cy="94" r="10" fill="#8b7cff" opacity=".35"/>
      <rect x="738" y="87" width="70" height="7" rx="3" fill="#3a4356"/>
      <rect x="738" y="99" width="48" height="5" rx="2" fill="#28303f"/>
      <rect x="710" y="122" width="170" height="20" rx="5" fill="#1a2130"/>
      <rect x="720" y="129" width="54" height="6" rx="3" fill="#4fd1c5" opacity=".7"/>
      <rect x="710" y="154" width="170" height="44" rx="7" fill="#1a2030"/>
      <rect x="722" y="166" width="130" height="5" rx="2" fill="#3c4558"/>
      <rect x="722" y="178" width="112" height="4" rx="2" fill="#2a3242"/>
      <rect x="710" y="210" width="170" height="76" rx="7" fill="#1e1a31" stroke="#8b7cff" stroke-opacity=".3"/>
      <rect x="722" y="222" width="142" height="5" rx="2" fill="#8b7cff" opacity=".5"/>
      <rect x="722" y="234" width="120" height="4" rx="2" fill="#3a3555"/>
      <rect x="722" y="244" width="132" height="4" rx="2" fill="#3a3555"/>
      <rect x="722" y="254" width="100" height="4" rx="2" fill="#3a3555"/>
      <rect x="710" y="298" width="170" height="44" rx="7" fill="#1a2030"/>
      <rect x="722" y="310" width="130" height="5" rx="2" fill="#3c4558"/>
      <rect x="722" y="322" width="112" height="4" rx="2" fill="#2a3242"/>
      <rect x="710" y="354" width="170" height="44" rx="7" fill="#1a2030"/>
      <rect x="722" y="366" width="130" height="5" rx="2" fill="#3c4558"/>
      <rect x="722" y="378" width="94" height="4" rx="2" fill="#2a3242"/>
      <rect x="710" y="418" width="170" height="62" rx="7" fill="#141a24" stroke="#2b3344"/>
      <rect x="722" y="430" width="66" height="5" rx="2" fill="#394254"/>
      <rect x="722" y="442" width="140" height="4" rx="2" fill="#232b3a"/>
      <rect x="722" y="452" width="120" height="4" rx="2" fill="#232b3a"/>
      <rect x="722" y="462" width="136" height="4" rx="2" fill="#232b3a"/>
      <rect x="74" y="426" width="220" height="106" rx="10" fill="#141a25" stroke="#8b7cff" stroke-opacity=".35"/>
      <text x="90" y="448" fill="#b7aaff" font-size="10" font-weight="600">任务队列抽屉</text>
      <rect x="90" y="460" width="188" height="20" rx="5" fill="#1c2231"/>
      <rect x="98" y="468" width="58" height="4" rx="2" fill="#394254"/>
      <rect x="90" y="486" width="188" height="20" rx="5" fill="#1c2231"/>
      <rect x="98" y="494" width="86" height="4" rx="2" fill="#394254"/>
      <text x="772" y="516" fill="#4b5466" font-size="8.5">高保真原型见 prototype/index.html</text>
    </svg>
  `;

  const pdfPages = [
    `
      <div class="pdf-kicker">QUARTERLY REVIEW · Q4 2026</div>
      <h1>从资料到行动：<br>Q4 产品总结</h1>
      <div class="pdf-rule"></div>
      <p>本季度我们完成了 StartNight 的第一个可交互原型，验证了「读资料 → 划词问 → 引用回原文 → 沉淀任务」的核心闭环，并确定了桌面端的技术路线。</p>
      <div class="pdf-cover-art"><span>STARTNIGHT / 2026</span></div>
      <p>核心判断：用户不缺一个聊天框，缺的是一个能让上下文持续存在、让长任务不打断工作流的地方。</p>
      <div class="pdf-cover-meta"><span>产品与设计</span><span>2026.11.12</span><span>内部资料</span></div>
      <div class="pdf-foot"><span>StartNight · 内部资料</span><span>1 / 3</span></div>
    `,
    `
      <div class="pdf-kicker">01 / 进展</div>
      <h1>三个关键进展</h1>
      <div class="pdf-metric">
        <div><strong>42</strong><span>原型覆盖文件</span></div>
        <div><strong>8</strong><span>核心交互闭环</span></div>
        <div><strong>3</strong><span>模型路由方案</span></div>
      </div>
      <h2>1. 高保真交互原型</h2>
      <p>完成四段式工作台、划词工具条、引用跳转、任务抽屉与待办浮层。原型无需构建，可直接演示。</p>
      <h2>2. 技术方案收敛</h2>
      <p>确定 Electron + React + SQLite 的技术栈；索引、解析、任务全部移入后台 worker，主进程保持轻量。</p>
      <table>
        <tr><th>模块</th><th>方案</th><th>状态</th></tr>
        <tr><td>文件预览</td><td>PDF.js / docx-preview / SheetJS</td><td>已验证</td></tr>
        <tr><td>检索</td><td>FTS5 + sqlite-vec 混合召回</td><td>待压测</td></tr>
        <tr><td>队列</td><td>SQLite 持久化 + worker</td><td>设计完成</td></tr>
        <tr><td>模型</td><td>Claude / OpenAI 兼容 / Ollama</td><td>接口完成</td></tr>
      </table>
      <h2>3. 风险识别</h2>
      <p>全格式预览的工作量与引用准确性是最大风险。首发收敛到 10 类高频格式，引用只允许来自检索片段。</p>
      <div class="pdf-foot"><span>StartNight · 内部资料</span><span>2 / 3</span></div>
    `,
    `
      <div class="pdf-kicker">02 / 下一步</div>
      <h1>下季度计划</h1>
      <h2>M0 · 工程骨架</h2>
      <p>搭建 Electron + React 工程，打通项目打开、文件树、五类预览与基础对话。验收：打开真实目录并完成一次文件问答。</p>
      <h2>M1 · 划词与引用</h2>
      <p>实现 locator 体系、划词浮层、引用解析与跳转、会话持久化。验收：从划词到点击引用回到原文的完整闭环。</p>
      <h2>M2 · 项目检索</h2>
      <p>扫描、分块、嵌入、混合检索与增量索引。验收：1000 文件项目问答命中率与引用正确率达到抽检标准。</p>
      <h2>M3 · 执行层</h2>
      <p>任务队列、待办、提醒与崩溃恢复。验收：强制退出后任务恢复，提醒按时触发。</p>
      <div class="pdf-rule" style="margin-top:36px"></div>
      <p><strong>需要拍板：</strong>首发范围是否锁定 Windows；本地嵌入模型默认使用 bge-m3；云端索引是否作为可选项提供。</p>
      <div class="pdf-foot"><span>StartNight · 内部资料</span><span>3 / 3</span></div>
    `
  ];

  const files = {
    prd: {
      id: 'prd', projectId: 'p1', path: 'docs/产品需求文档.md', name: '产品需求文档.md',
      type: 'md', ext: 'md', size: '18.2 KB', modified: '2 小时前',
      html: prdHtml, tone: 'md'
    },
    competitor: {
      id: 'competitor', projectId: 'p1', path: 'docs/竞品分析.md', name: '竞品分析.md',
      type: 'md', ext: 'md', size: '9.6 KB', modified: '5 小时前',
      html: competitorHtml, tone: 'md'
    },
    interaction: {
      id: 'interaction', projectId: 'p1', path: 'docs/交互规范.md', name: '交互规范.md',
      type: 'md', ext: 'md', size: '12.8 KB', modified: '昨天',
      html: interactionHtml, tone: 'md'
    },
    'main-ts': {
      id: 'main-ts', projectId: 'p1', path: 'src/main.ts', name: 'main.ts',
      type: 'code', ext: 'ts', lang: 'TypeScript', size: '1.6 KB', modified: '1 小时前',
      code: mainTs, tone: 'code'
    },
    'indexer-ts': {
      id: 'indexer-ts', projectId: 'p1', path: 'src/indexer.ts', name: 'indexer.ts',
      type: 'code', ext: 'ts', lang: 'TypeScript', size: '2.8 KB', modified: '43 分钟前',
      code: indexerTs, tone: 'code'
    },
    'ipc-ts': {
      id: 'ipc-ts', projectId: 'p1', path: 'src/ipc.ts', name: 'ipc.ts',
      type: 'code', ext: 'ts', lang: 'TypeScript', size: '2.1 KB', modified: '1 小时前',
      code: ipcTs, tone: 'code'
    },
    arch: {
      id: 'arch', projectId: 'p1', path: 'assets/架构图.png', name: '架构图.png',
      type: 'image', ext: 'png', size: '486 KB', modified: '3 小时前',
      width: 920, height: 540, svg: archSvg
    },
    sketch: {
      id: 'sketch', projectId: 'p1', path: 'assets/首页草图.jpg', name: '首页草图.jpg',
      type: 'image', ext: 'jpg', size: '312 KB', modified: '昨天',
      width: 920, height: 560, svg: sketchSvg
    },
    research: {
      id: 'research', projectId: 'p1', path: '数据/用户调研.csv', name: '用户调研.csv',
      type: 'csv', ext: 'csv', size: '4.2 KB', modified: '2 天前',
      headers: ['受访者', '角色', '主要场景', '最大痛点', '付费意愿'],
      rows: [
        ['林舟', '独立开发者', '读需求 + 理解代码库', '项目上下文切换成本高', '高'],
        ['陈可', '产品经理', '读竞品 PDF、整理结论', '引用无法回到原文', '高'],
        ['周野', '研究员', '批量阅读访谈材料', '重复复制粘贴', '中'],
        ['许澄', '设计师', '看交互稿与规范', '文件格式太多', '中'],
        ['方原', '后端工程师', '跨仓库查实现', '检索结果不精准', '高'],
        ['沈禾', '运营', '写周报、跟进事项', '长任务打断当前工作', '中'],
        ['顾南', '学生', '读论文与教材', '划词查资料效率低', '低'],
        ['陆清', '咨询顾问', '整理访谈与报告', '资料散落多个工具', '高'],
        ['宋一', '技术负责人', '评审方案与代码', '缺少可审计的引用', '高'],
        ['韩雨', '自由职业', '多项目并行', '待办与资料不关联', '中'],
        ['叶舟', '数据工程师', '读表格与文档', '大文件预览卡顿', '中'],
        ['白露', '内容编辑', '校对与改写', '缺少统一的问答入口', '低']
      ]
    },
    budget: {
      id: 'budget', projectId: 'p1', path: '数据/预算表.xlsx', name: '预算表.xlsx',
      type: 'xlsx', ext: 'xlsx', size: '26 KB', modified: '昨天',
      sheets: [
        {
          name: '预算总览',
          headers: ['模块', 'Q4 预算（元）', '已使用（元）', '使用率'],
          rows: [
            ['模型调用', '18,000', '11,240', '62%'],
            ['桌面端研发', '96,000', '71,500', '74%'],
            ['设计外包', '24,000', '18,600', '78%'],
            ['测试设备', '12,000', '6,800', '57%'],
            ['云服务', '6,000', '1,920', '32%'],
            ['合计', '156,000', '110,060', '71%']
          ]
        },
        {
          name: '人力',
          headers: ['角色', '投入（人月）', '阶段', '备注'],
          rows: [
            ['前端 / Electron', '2.0', 'M0–M2', '全职'],
            ['后端 / 索引', '1.5', 'M1–M3', '全职'],
            ['设计', '0.8', 'M0–M1', '兼职'],
            ['测试', '0.5', 'M2–M3', '兼职']
          ]
        }
      ]
    },
    q4pdf: {
      id: 'q4pdf', projectId: 'p1', path: '输出/季度总结.pdf', name: '季度总结.pdf',
      type: 'pdf', ext: 'pdf', size: '2.4 MB', modified: '昨天',
      pages: pdfPages
    },
    readme: {
      id: 'readme', projectId: 'p1', path: 'README.md', name: 'README.md',
      type: 'md', ext: 'md', size: '2.3 KB', modified: '3 天前',
      html: readmeHtml, tone: 'md'
    },
    'pkg-json': {
      id: 'pkg-json', projectId: 'p2', path: 'package.json', name: 'package.json',
      type: 'code', ext: 'json', lang: 'JSON', size: '1.1 KB', modified: '20 分钟前',
      code: packageJson, tone: 'code'
    },
    'electron-main': {
      id: 'electron-main', projectId: 'p2', path: 'electron/main.ts', name: 'main.ts',
      type: 'code', ext: 'ts', lang: 'TypeScript', size: '3.4 KB', modified: '1 小时前',
      code: mainTs, tone: 'code'
    },
    'app-tsx': {
      id: 'app-tsx', projectId: 'p2', path: 'src/App.tsx', name: 'App.tsx',
      type: 'code', ext: 'tsx', lang: 'TSX', size: '2.2 KB', modified: '2 小时前',
      code: appTsx, tone: 'code'
    },
    'chat-panel': {
      id: 'chat-panel', projectId: 'p2', path: 'src/components/ChatPanel.tsx', name: 'ChatPanel.tsx',
      type: 'code', ext: 'tsx', lang: 'TSX', size: '2.9 KB', modified: '38 分钟前',
      code: chatPanelTsx, tone: 'code'
    },
    'vite-config': {
      id: 'vite-config', projectId: 'p2', path: 'vite.config.ts', name: 'vite.config.ts',
      type: 'code', ext: 'ts', lang: 'TypeScript', size: '0.8 KB', modified: '昨天',
      code: viteConfig, tone: 'code'
    },
    'readme-app': {
      id: 'readme-app', projectId: 'p2', path: 'README.md', name: 'README.md',
      type: 'md', ext: 'md', size: '1.4 KB', modified: '4 天前',
      html: appReadmeHtml, tone: 'md'
    }
  };

  const trees = {
    p1: [
      {
        type: 'folder', name: 'docs', open: true, children: [
          { type: 'file', id: 'prd' },
          { type: 'file', id: 'competitor' },
          { type: 'file', id: 'interaction' }
        ]
      },
      {
        type: 'folder', name: 'src', open: true, children: [
          { type: 'file', id: 'main-ts' },
          { type: 'file', id: 'indexer-ts' },
          { type: 'file', id: 'ipc-ts' }
        ]
      },
      {
        type: 'folder', name: 'assets', open: false, children: [
          { type: 'file', id: 'arch' },
          { type: 'file', id: 'sketch' }
        ]
      },
      {
        type: 'folder', name: '数据', open: false, children: [
          { type: 'file', id: 'research' },
          { type: 'file', id: 'budget' }
        ]
      },
      {
        type: 'folder', name: '输出', open: false, children: [
          { type: 'file', id: 'q4pdf' }
        ]
      },
      { type: 'file', id: 'readme' }
    ],
    p2: [
      {
        type: 'folder', name: 'electron', open: true, children: [
          { type: 'file', id: 'electron-main' }
        ]
      },
      {
        type: 'folder', name: 'src', open: true, children: [
          { type: 'file', id: 'app-tsx' },
          {
            type: 'folder', name: 'components', open: true, children: [
              { type: 'file', id: 'chat-panel' }
            ]
          }
        ]
      },
      { type: 'file', id: 'pkg-json' },
      { type: 'file', id: 'vite-config' },
      { type: 'file', id: 'readme-app' }
    ]
  };

  const models = [
    { id: 'claude-sonnet', name: 'Claude Sonnet 5.5', provider: 'Anthropic', desc: '默认 · 速度与质量均衡' },
    { id: 'claude-opus', name: 'Claude Opus 5.5', provider: 'Anthropic', desc: '复杂推理与长上下文' },
    { id: 'gpt-5-2', name: 'GPT-5.2', provider: 'OpenAI 兼容', desc: '备用路由' },
    { id: 'qwen-local', name: 'Qwen3 32B', provider: 'Ollama · 本地', desc: '敏感资料仅本地' }
  ];

  const initialChat = [
    {
      id: 'm0',
      role: 'assistant',
      time: '现在',
      html: '<p class="answer-head">晚上好，我是 StartNight。</p><p>当前项目已索引 <span class="inline-badge">42 个文件</span>。你可以：</p><ul><li>打开左侧文件，<strong>选中文字</strong>直接提问</li><li>切换对话范围为「项目」，问跨文件的实现问题</li><li>把耗时任务丢进队列，完成后我会通知你</li></ul><p>试试选中一段文字，或按 <code>Ctrl K</code> 打开命令面板。</p>',
      text: '晚上好，我是 StartNight。当前项目已索引 42 个文件。你可以打开左侧文件并选中文字提问、切换项目范围，或把耗时任务丢进队列。'
    }
  ];

  const todos = [
    { id: 't1', title: '评审划词工具条的交互稿', note: '重点看选区跨页时的定位', priority: 'high', due: '今天 18:00', done: false, source: 'ai', link: '交互规范.md' },
    { id: 't2', title: '确认本地嵌入模型与维度', note: 'bge-m3 vs API embedding', priority: 'mid', due: '明天 10:00', done: false, source: 'manual', link: '技术设计' },
    { id: 't3', title: '补充扫描件 OCR 的验收标准', note: '', priority: 'mid', due: '周五', done: false, source: 'ai', link: '产品需求文档.md' },
    { id: 't4', title: '同步任务队列的状态色规范', note: '', priority: 'low', due: '已完成', done: true, source: 'manual', link: '交互规范.md' }
  ];

  const reminders = [
    { id: 'r1', title: '每日站会', time: '工作日 09:30', repeat: '工作日', enabled: true, project: 'StartNight 产品设计' },
    { id: 'r2', title: '演示交互原型给团队', time: '明天 15:00', repeat: '不重复', enabled: true, project: 'StartNight 产品设计' },
    { id: 'r3', title: '查看上周索引统计', time: '周一 10:00', repeat: '每周', enabled: false, project: 'startnight-app' }
  ];

  const jobs = [
    {
      id: 'j1', type: 'index', icon: 'database', title: '全项目索引',
      meta: '42 个文件 · 本地嵌入 bge-m3', status: 'done', progress: 100,
      step: '索引完成', detail: '用时 2m 41s · 1,284 个片段', projectId: 'p1'
    },
    {
      id: 'j2', type: 'summarize', icon: 'align', title: '批量总结 · docs 目录',
      meta: '12 个文档 · 输出到 输出/摘要-20261112', status: 'running', progress: 62,
      step: '正在总结 竞品分析.md（7/12）', detail: '已用 1m 12s', projectId: 'p1'
    },
    {
      id: 'j3', type: 'report', icon: 'file-text', title: '生成 Q4 产品总结',
      meta: '基于 8 份资料 · 输出 DOCX', status: 'queued', progress: 0,
      step: '排队第 1 位', detail: '等待「批量总结」释放槽位', projectId: 'p1'
    },
    {
      id: 'j4', type: 'export', icon: 'download', title: '导出会话「架构评审」',
      meta: 'Markdown · 包含 6 条引用', status: 'done', progress: 100,
      step: '已导出', detail: '输出/架构评审.md', projectId: 'p1'
    }
  ];

  return {
    projects, files, trees, models, initialChat, todos, reminders, jobs,
    pdfPages,
    quickModels: models
  };
})();
