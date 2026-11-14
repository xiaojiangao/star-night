看完了 v1.4（831行）+ gpt1.4/gemini1.4 评审 + 现有两份竞品分析。分析已写到 `docs/COMPETITIVE_ANALYSIS_V2_20261113.md`，核心如下。
## 先说一个打脸的地方
文件	原话
COMPETITIVE_ANAL	**「不做多端同步与团队协作」**
KERNEL_ARCHITECT	**用 831 行把协作+通讯全部预留**
这两句不能同时成立。而且成本是真的：以后每次动 Ownership / Session / MessageBus 都要回头核对这 831 行有没有冲突——**持续的税，收益为零**（M6 不排期）。
## 三个战场，只有一个该打
战场	对手	有位置吗
**A. AI工作台**（读/问/做）	WorkBuddy、ima.copilot、Cursor、NotebookLM、Manus	✅ **唯一有差异**（证据链+本地）
**B. 多人协作/合并**	GitHub、Notion、Figma、Google Docs	❌ 已定型
**C. 通讯中枢**	飞书、钉钉、企微、Slack	❌ 红海+灰色地带
## 判断一：「文档 Merge」是伪需求
v1.4 的协作模型是 Git 语义搬到非代码场景（隔离工作区→贡献→合并评审→发布）。市场已经给了十年答案：
产品	协作模型	结果
Git/GitHub	branch+merge+review	✅ **只有代码领域活下来**
Google Docs	实时同步，无 merge	✅ 文档领域全胜
Notion	早期做过 block 冲突，**后来放弃 merge**	✅ 放弃才是活路
Figma	实时多人，branch 只在企业版	✅ 主流不用 branch
**v1.4**	隔离工作区+显式合并	⚠️ 押在「文档也要 merge」
**写文档的人不需要 merge，需要的是同时编辑。**
唯一真需要 merge 的，是**同一份产物被多方独立修改**——代码以外几乎只剩一个场景：**多 Agent 并行改同一批文件**。
👉 所以：**砍掉「人-人合并」，只留「Agent 产出合并」，831 行能压到 150 行。**
## 判断二：通讯中枢是别人的核心产品
v1.4 说「通讯是边缘适配」——方向对，结论错。
你把它当边缘	现实
飞书	它自己是平台（开放平台+机器人+文档+多维表格+AI），凭什么给你当边缘
微信	个人号是**协议层灰色地带**，封号用户担
Slack	有自己的 Slack AI 和工作流
**最扎心的一条**：真正做「把 IM 变成 Agent 入口」的，是 **OpenClaw 这类开源网关——你本机现在就在跑**（18789/18791 端口）。
这件事已经有免费、开源、能跑的方案，而且你的目标用户已经在用了。**连预留都不必要**，真要做就是 ToolGateway 里一个 channel adapter，200 行的事，不用写 300 行契约。
## 判断三：你现有分析漏了 5 个对手
漏的	威胁
**腾讯 ima.copilot**	⭐⭐⭐ 比 WorkBuddy 更贴脸——AI知识库+文件问答+**微信生态分发**
**Manus**	⭐⭐ 「一句话把事做完」的心智已被占
**Dify/Coze/FastGPT**	⭐⭐ 企业私有部署时选它们不选你
**Cursor Composer / Windsurf / Cline**	⭐⭐ 代码项目里没有缝隙
**Obsidian+Copilot**	⭐⭐ 同阵营免费替代，抢「本地信任」人设