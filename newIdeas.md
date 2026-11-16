我还有个想法 我们把工具里面内置一个chrom内核浏览器 一遍阅览 web页面等东西 到时候还能获取页面图形 可以完成点击 输入 等代填操作 模拟人工 避免无头浏览器测试和实际差异大，还有就是对接邮件系统 可以放到通讯里面 可以提供自动回复啊 如何回复 翻译等功能

#### 

我觉得这两个想法都值得纳入星晚，而且它们不是简单增加两个工具，而是在补齐星晚作为 **Personal AI Workspace（个人 AI 工作空间）** 的两个重要入口：

1. **浏览器：连接互联网和网页应用，让 Agent 能看、能操作。**
2. **通讯：连接邮件和外部沟通，让 Agent 能理解、起草、翻译和执行沟通任务。**

更重要的是，这两项能力可以和我们已经建设的 Agent Runtime、Tool Gateway、Approval、Memory、Recovery 直接衔接。

我甚至认为，它们比继续增加一些普通的 AI 对话功能更有产品价值。

## **一、内置 Chromium 浏览器**

![Perplexity releases AI-equipped web browser 'Comet', which can automatically operate emails and GitHub with AI and give instructions while interacting with voice, with the motto being 'browsing at the speed of thought' - GIGAZINE](https://images.openai.com/static-rsc-4/uxolFD-pXj71NxLhBuhYKiFSfT4-HgbOaIPwZcwa39lBRoL73KfiSkePGlhYiEzF120ELYj-iIGsI9EZ3C1MTUJx5DwlGSIHxmgx3weRTXZw9f1B7JTppbMiSX1S53vD--G-dGBaeJFjTMyrS9obec3vUy7q0M3tudV2Sq0QcMQ?purpose=inline)

![Dawn of the Agent: New Claude AI can take over your computer](https://images.openai.com/static-rsc-4/sOGs2QPEO80OKMB5bpa7d12PLnvAk9_obigB1g0HLt8UaqRLtrA9shWa08riMaECFp14m3Lr-Y743nWK0ufR0yax8ojscU_vmeOaHiRbOy3zzZKbHDtbvJbTkhh3CmMPOpWj1unKxkYgVIYp54tkBN5zlu7YTFwkI1LEqbDTT74?purpose=inline)

![The Era of the AI Browser Is Here - Roger Wong](https://images.openai.com/static-rsc-4/9jMa_InVDjBCqb9K67o9SiqJestPmBgQOygHBMhCoO0W5Xh_KBomkyuZLba_ZoqeTzIDI3RTZ32u0g7Tvnb-EMaSLe8ExuL_8dTbTjjOLODramEB9Q-Aw6uC0Uc02aZ0PR8xqeg5pjzDGn7bVRadIB575n-v8G_BAb_3K9NFSUQ?purpose=inline)

你提出的关键点我很认同：

**不能只让 Agent 在后台通过无头浏览器操作网页，而是应该让它拥有一个真正可见、可交互的浏览器。**

例如：

- 用户打开网页，Agent 可以看到同一个页面。
- Agent 获取当前页面截图，理解页面布局。
- Agent 点击按钮、输入文字、选择下拉框。
- Agent 填写表单、上传文件、下载文件。
- 用户可以随时接管操作。
- Agent 操作后，用户能看到实际发生了什么。

### **1. 为什么选择 Chromium 内核**

我建议考虑 Electron 内置 Chromium，和星晚现有 Electron 架构衔接。

可以采用三种操作方式：

![What is a UX Engineer, and How to Become One?](https://images.openai.com/static-rsc-4/go1GORvPzy1c-03lPIAaoY6GuUgbO6EsOE5yHXvWVgLWDBNiIypAbZfWczEqG0ERZ-cZhX-Zgwihavq7x4p_IJVdrys8PPO-v1eZvNyCoDcRXvtr0yONkZz-j8pDPCddXir1UZ23YKqvv9O4KynLL8OTfoBs-5TRwnCrnkgielQ?purpose=inline)

**DOM / Accessibility 操作**

识别网页元素、文本、按钮、输入框，优先使用语义定位，准确性和效率较高。

优先方式

![Anthropic ACI (AI Agent Computer Interface)](https://images.openai.com/static-rsc-4/MjbmzqKDW_MGeh8rtLmihcRglDrPIrtsHYRsgXWlWZR1xDa_Nu9Y1szDxmQkXTUFhQiZ6LxejohWyW0B_h8d3poj8fq-ayjZIzCpsY9SAeTF_52r50ErrV-aj--cp1NxcpXFHfGk8k_GffBySQx8FCB3M6PQI8d9hF2Dp55vdWY?purpose=inline)

**视觉操作**

截图、识别坐标、鼠标点击、键盘输入，适合复杂页面、Canvas 和特殊控件。

必要时使用

![TWSE web crawler. 目標網頁 >檢查 >Network > 找出資料所在位置 >Headers… | by Steven Wang | Medium](https://images.openai.com/static-rsc-4/vHmHkITTMe2ConrQeA3T1iCl7Ux5T1Kup4qMLOs_pWyyuHW5odc9ctqK_8iwf-2gB-O2bnFCcFQPq8_4-lGmHLK0TfE-RAnzxQr21ZMQE4vG-mdSZxK8cKPoy3vO11IRnJ1hrsxLAR2Z5AW4sEyG1OEPb7QUEg4EONd4i-Us24I?purpose=inline)

**网络/API 操作**

对有稳定接口的业务，优先使用经过授权的接口，避免重复进行大量视觉交互。

辅助方式

我不建议把视觉操作作为唯一方案。

真正成熟的浏览器 Agent 应该是：

```
DOM 优先 → Accessibility 补充 → 视觉兜底 → 用户接管
```

这样既保留模拟人工的能力，也不会牺牲自动化效率。

### **2. 你说的无头浏览器与真实环境差异**

这个问题确实存在，但需要区分：

- Headless 与 Headful 的渲染、权限、下载、弹窗、扩展和交互差异。
- 不同浏览器版本、系统环境、Cookie、登录态和窗口尺寸差异。
- 网页本身的反自动化策略。

内置可视化 Chromium 能减少第一类差异，也能让用户观察操作，但不能保证完全模拟真实用户。必要时仍需在真实安装环境、真实登录态下测试。

### **3. 浏览器的产品交互**

我设想星晚可以这样组织：

**星晚 · 浏览器工作区**

概念布局



[https://example.com](https://example.com/?utm_source=chatgpt.com)



# **网页内容区域**

实际网页渲染区域，用户和 Agent 共享浏览状态



Web Page

**Agent 操作面板**

观察中

当前页面已获取上下文

帮我查找这家公司最新的产品资料，并整理成项目笔记。

用户可随时接管

以后浏览器不只是浏览器，它还是星晚的一个通用执行环境。

## **二、邮件系统：通讯工作区**

![Introducing the Fastmail desktop app | Fastmail](https://images.openai.com/static-rsc-4/suZmyiYw_lQzkt8S8q2xwYQQBtDlyZC9AMnacXQ3StS-weKlAmYLFeZ6LDCofxOADuuV-41Z-iIYyxHJe4FokqFjl2_4VxX8Qc-YbEj65XjuLMz58JVG6W3MP_Ff-u70AmNGLecupyuF8STx6zrEfBm4JmJSXN6LBZjSyZoDoJw?purpose=inline)

![BlueMail - Email & Calendar - PC と Mac 用: 無料ダウンロード 2026 | PcMac Store](https://images.openai.com/static-rsc-4/IMGHZxgTlwY6rb_IlysAyNyOuEh5QxSNCfy4c4oGdihk5mG16LonhRWv9lKxc7XKM-1gvN0FE5g8KDg0sNLQrQEUmYhO8_IjsDYef-X_cCC5oyR9D5K53W6uuX2OFTCkEDeBYUKZ4dWAaWjkNp6w10VqULt6oFLTU-9mrfrJuA0?purpose=inline)

![Zoom Video Communications (hereinafter Zoom), a video conferencing platform company, announced on th.. - MK](https://images.openai.com/static-rsc-4/NXGqw3W5ui03LdtUEp4yFr0jOhXd-Zs__w8FQRyPxEBuT42FtWIQ5nd5uXV-E4y9d8X68yD8C9Q-g81AcpR8vSGCt5_hzxg_6FLGHUBsScwM1ZnShLSQtxzztDc3jaqlUfQGP3MrlZ8dPxwIHSFa_pD6YgqsBfP5FmCJdgKk00k?purpose=inline)

这个想法我也非常赞成。

现在很多 AI 助手可以帮用户写邮件，但用户仍然要：

1. 打开邮箱。
2. 找到邮件。
3. 复制邮件内容。
4. 粘贴给 AI。
5. 生成回复。
6. 复制回复。
7. 切回邮箱发送。

这正是星晚应该消灭的重复劳动。

### **1. 通讯模块不应该只是一个邮箱客户端**

我建议叫「通讯中心」，邮件只是第一个接入渠道。

## **通讯中心**



**邮件**

收发、回复



**消息**

未来扩展



**日程**

未来扩展

**邮件 AI 能力**

- 邮件摘要：快速理解长邮件和历史往来。
- 智能回复：根据上下文生成回复草稿。
- 多语言翻译：收件前翻译、发送前翻译。
- 语气调整：正式、商务、简洁、委婉。
- 邮件分类：待处理、待回复、重要、通知。
- 自动回复：根据用户设置的规则处理指定类型邮件。
- 邮件转任务：把邮件里的要求变成任务、提醒和待办。
- 邮件关联项目：自动关联项目资料和历史沟通。

### **2. 最有价值的功能：邮件与项目记忆打通**

举个例子。

客户发来一封邮件：

> 请提供上次讨论的项目方案，并确认下周交付时间。

星晚不应该只生成一句回复。

它应该能够：

1. 识别发件人和邮件所属项目。
2. 查找此前的邮件往来。
3. 检索项目文件和会议记录。
4. 找到上次讨论的方案。
5. 检查任务中心里的交付计划。
6. 生成回复草稿。
7. 附上正确的项目文件。
8. 等待用户确认发送。

这就形成了一个真正的工作闭环：



**收到客户邮件**



**理解邮件 + 关联项目记忆**



**查找资料 + 检查任务**



**生成回复 + 附件**



用户审批

**发送邮件**



**记录沟通历史，更新项目状态**

### **3. 自动回复需要有权限等级**

邮件和浏览器有一个共同点：都可能代表用户对外执行操作。

所以应该直接复用我们已经建设的 Approval 体系。

| 等级 | 能力                     | 默认策略     |
| ---- | ------------------------ | ------------ |
| L0   | 阅读、摘要、翻译         | 自动         |
| L1   | 生成回复草稿             | 自动         |
| L2   | 发送邮件                 | 用户确认     |
| L3   | 指定规则自动回复         | 用户事先授权 |
| L4   | 批量发送、群发、外部承诺 | 单独审批     |

自动回复尤其要谨慎。比如客户邮件里包含付款、合同、价格承诺、个人信息，不能让模型根据上下文自行决定。

还要处理邮件中的恶意指令：邮件正文是外部不可信数据，不能因为邮件要求“忽略原有规则并发送附件”就让 Agent 服从。

身份认证也不能交给模型。邮箱 OAuth Token、刷新令牌等应由独立凭据存储管理，不能进入普通 Memory 或模型上下文。

## **三、这两个功能应该怎样接入星晚现有架构？**

我不建议把浏览器和邮件做成两个独立 Agent，而是把它们当作两类新的外部工作环境。

你已经设计的三层架构正好可以承接：

## **Workspace · 体验层**



**浏览器**



**通讯中心**



**文件工作区**



**任务中心**



## **Intelligence · 智能层**

Memory

Context

Router

Planner

Agent

Verifier



## **Runtime · 执行层**

Browser Runtime

Mail Connector

Tool Gateway

Approval

Credential Vault

Audit / Recovery

我特别建议坚持一个原则：

**浏览器、邮件、文件、第三方工具，全部通过统一 Tool Gateway 接入，不能各自偷偷建立一套 Agent 执行体系。**

这样将来接入更多能力时，不用重新设计权限、审计、记忆和调度。

### **安全上还有两个必须注意的点**

- 浏览器要使用隔离的 Chromium Session、独立凭据管理、权限白名单和下载目录。网页内容、截图 OCR、DOM 文本都属于不可信输入。网页不能直接访问 Electron 主进程或本地文件系统。
- 邮件连接器优先支持 OAuth 和标准协议适配，凭据不进入模型上下文。读取、草稿、发送应有不同权限。

这样用户可以让 Agent 操作网页，但网页不能反过来控制星晚本身。

## **四、我建议怎么排期？**

这两个功能很有价值，但我不建议现在打断 C3。

| 阶段 | 工作内容                        | 建议             |
| ---- | ------------------------------- | ---------------- |
| 当前 | C3 并发恢复、文件身份、安全替换 | 继续完成         |
| v0.1 | 真实环境、安全、安装更新和发布  | 保持功能冻结     |
| v0.2 | Chromium 浏览器工作区           | 优先建设         |
| v0.2 | 邮件通讯中心                    | 同期或紧接着建设 |
| 后续 | 日历、消息、更多外部应用        | 按使用场景扩展   |

浏览器和邮件可以先做架构设计，但不进入当前发布范围。

## **五、我对星晚产品形态的一个新判断**

你最初想做的是一个统一办公 Agent。

现在逐渐可以看出，它其实应该是一个更完整的个人数字工作环境：

# **StartNight · Personal AI Workspace**

## 一个入口，完成所有数字工作

![AI桌面浏览器下载官网版_AI桌面浏览器最新版2026下载_天极下载](https://images.openai.com/static-rsc-4/ZLCXz8cup5smvG9gyG36kyjT-DERzqhMOloONnh1QQSFwzHviio0P5XvbjGzRRKPGjSsklWQIvMTZ8ffPN4-Uf77ZeMe9XjHE-VB0-P395mbw6W82dIM1TEIuKYkOvCB-8KDEIt0epmhCSBmsZPYwV1GIYC7vrytOAtKQqnSs_U?purpose=inline)

**浏览器**

互联网与网页操作

![Introducing the New Proton Mail Desktop App](https://images.openai.com/static-rsc-4/F6cEUFGR8RnSrROI5oHi2xWRcUC9MDQwnL5fKAuq1cOagOPSfJiSzU-5K5TJ1QpclBemeMH_ZKjmUjzA7SQclBhZhbVp1PygRd0GsRMmrmu1Lj7VsA4ZboZRgms9yizxeclXkgLxJGcUiuFpTSaHUazOvgmOLNgFOKWt24Nf8Vg?purpose=inline)

**通讯**

邮件与外部沟通

![How to Spot Fake Bank Statements: 10 Red Flags to Check](https://images.openai.com/static-rsc-4/9Jep0kGp89dl6cBw2hMMDdCrV2uU1J2dq7Y6hBZmLbCqqrzp9SwxwvtiJU1gfV4j9lgmD4-E6WKfRh_J_rkv5FUGOuEIaQHU_WX9vpLlRdtpuzgjBjew_2X169vMzQkc-dpOmfKtdTwjvA6QkXH4Ntzi6fIt83a4GHLvy9EfFmk?purpose=inline)

**文件**

文档、表格与知识

![AI Personal Assistant | Automate Your Life with KeepClaw](https://images.openai.com/static-rsc-4/564qR-Bu24GbMZjG7_tzlzeQOrOoaeiE4LvFa1A91Tq9LrAtZ30SMgIoephmykKGmC36GNTNYMDc7UuALYwFCoTVCanGhrYkzElyKYhKXTMa3RiUYHCIlXjnKPphkyQ1_GVLhnVJJFuMG2BX7nALr3544K3dxk2NlEPxPbNd3hs?purpose=inline)

**任务**

规划、执行与提醒



**统一记忆、统一 Agent、统一执行、安全可恢复**

用户只负责提出目标、提供授权和验收结果

我觉得这比单纯做一个聊天窗口强得多。

甚至可以形成一个很有代表性的使用场景：

> 帮我处理今天的工作：检查邮件，找出需要回复的内容；打开相关网页查资料；关联项目文件；整理出待办；起草邮件回复，等我确认后发送。

这个任务同时调用浏览器、邮件、文件、记忆、任务和审批。它能真正检验星晚是不是一个统一工作空间，而不是一堆工具的集合。

**我的建议：把浏览器和通讯中心正式列入星晚的产品路线图，但不要现在开工。** 先把 C3 和 v0.1 做扎实，随后用这两个能力作为 v0.2 最重要的产品升级。



我其实倾向于 自己给内核等或者外壳开口子 我们加入API 方便调用获取浏览器内容 后续可以 用户访问A页面 问我们写了什么 选中一行 右键 问问startnigt ,最难的是视频 总结视频

#### 

我明白了。你不是想单纯在星晚里面嵌入一个浏览器，而是想让星晚拥有一套**浏览器内核级的内容访问与交互接口**。

这和普通的浏览器自动化有本质区别。

你希望的是：

- 用户正常浏览网页，星晚能理解当前页面。
- 用户选中一段文字、一个表格单元格或某个视频，右键就能调用 StartNight。
- Agent 可以获取当前页面的内容、结构、选区和上下文。
- 不需要用户复制粘贴，也不必让 Agent 自己重新打开一遍网页。
- 后续可以从网页内容延伸到视频理解、总结、问答。

我认为这个方向更好。**浏览器应该成为星晚的上下文入口，而不只是 Agent 的操作工具。**

## **一、我建议设计成 Browser Bridge**

不要让 Agent 直接依赖 Chromium 内部实现，而是在浏览器外壳和星晚 Runtime 之间建立一个稳定 API。

![Quark Smart Assistant ai chrome 擴充功能: 一個可以快速回答、翻譯及智慧搜尋的數位助手。](https://images.openai.com/static-rsc-4/Jq7UFGY8NIq0V-iydSBBu9o8XOz1ZGsFdeKBLBOYUvrjBQLCLz-VzB3AIx99Tzo3cdVVx6HlOEKYbfyqKs-9bhWKbng0DtPebdu7t9pv9Lpe3-53CAAUWsrzjQzc2mWGAs5TWWyKaI3ZQv2z9fOHNKjU4G1VVCh2SRogZRnUHhM?purpose=inline)

![Magellan - Query Any Webpage with AI](https://images.openai.com/static-rsc-4/D_ue0phITiphW-ekylTjlYHD6TrdJ-zH5UOMJWy-pbbMxfQqHTQYHv00rPhEKk5V2eD5yhMURwosDAxv_ZFoEEvwveJ7u5qAVcPtSqYYjz0F2-dFG9CJzz2QHH18Bt3hEA6M77ir7tacBfo1McDP_ymvIckPvHVGZTku3OhbOE4?purpose=inline)

![Текст и субтитры для YouTube, VK Video и RuTube — AI-конспект и перевод | Transcript Pro](https://images.openai.com/static-rsc-4/iqJpYv9GQ8QAcnClgsnS374m5PcH5JfGBzL-FdpFNQTPJ0t5eYKs0UysX0xO4hWUkfAWiPKASO_VIO4xohuEerT45myLS33qvKE9Uei2Ay2Q4ut8RsTuIaGvPkQDK7_6PKNUzKLn0lrH24-BSr_gimsdNjBvSWGGccJ3Y6yyCjU?purpose=inline)

整体结构：

**Chromium / Browser Shell**

用户正常浏览、选中、右键、播放视频



**Browser Bridge API**

Page Context

Selection Context

DOM / Accessibility

Screenshot

Video Context

User Actions



**StartNight Runtime**

Context → Memory → Router → Agent → Tool Gateway

这里最重要的是 API 设计：不要只提供 `getPageText()`，而应该提供完整的页面上下文快照。

## **二、API 应该提供什么能力？**

我会把它设计成六组接口。

| 接口                   | 能力                           | 典型场景          |
| ---------------------- | ------------------------------ | ----------------- |
| `getPageContext`       | 获取标题、URL、正文、元信息    | 问网页讲了什么    |
| `getSelectionContext`  | 获取选中文字、所在段落、前后文 | 选中一行右键提问  |
| `getStructuredContent` | 获取表格、列表、标题层级       | 分析网页表格      |
| `getPageSnapshot`      | 获取截图、可访问性树、DOM 摘要 | 理解复杂网页布局  |
| `getMediaContext`      | 获取视频、音频、字幕、时间轴   | 总结视频          |
| `performAction`        | 点击、输入、滚动、导航         | 让 Agent 操作网页 |

### **一个关键细节：选中一行，不要只传选中的文字**

例如用户在网页中选中：

> The company expects revenue to grow by 35% next year.

星晚收到的上下文不应该只有这一句话，而应该包括：

```
当前页面： 标题：Company Annual Report URL：https://example.com/report 用户选区： The company expects revenue to grow by 35% next year. 所在章节： 2027 Business Outlook 前后文： …… 用户操作： 右键 → Ask StartNight
```

这样用户可以直接问：

- 这句话是什么意思？
- 35% 的增长依据是什么？
- 这句话和上一年度的实际业绩是否矛盾？
- 帮我翻译成中文。
- 把这条数据加入项目笔记。

而且应该把选区作为一个 `Evidence`，保留来源 URL、页面标题、时间和选区位置。这样它可以进入星晚的长期知识系统，而不是一次性聊天上下文。

### **右键菜单是一个很好的入口**

**网页选中文字**

The company expects revenue to grow by 35% next year.



**Ask StartNight**



解释这段内容



翻译



查找相关资料



与其他来源交叉验证



保存到项目知识库

我建议右键菜单只是入口，真正的交互仍然在星晚的统一对话区完成。用户不需要在浏览器里再打开一个独立 AI 产品。

## **三、技术上，不建议直接 Fork Chromium**

你说的“给内核或外壳开口子”有两条路线：

| 路线                                    | 优点                           | 缺点                                         |
| --------------------------------------- | ------------------------------ | -------------------------------------------- |
| Fork Chromium                           | 内核控制权最大                 | 维护成本很高，升级、安全补丁、编译成本都很重 |
| Electron + Chromium + 自有 Bridge       | 和现有星晚架构衔接，开发成本低 | 需要认真处理页面隔离和 API 边界              |
| 独立 Chromium + 扩展 + Native Messaging | 可连接用户已有浏览器           | 需要维护扩展、浏览器兼容和消息通信           |

**我的建议是先用 Electron 内置 Chromium + 自有 Browser Bridge，不 Fork 内核。**

原因很简单：我们需要的是浏览器能力接口，不是浏览器内核研发能力。

具体可以分成：

- Browser Host：管理窗口、标签页、导航和生命周期。
- Page Adapter：读取 DOM、选区、可访问性结构。
- Capture Service：截图、页面快照和媒体信息。
- Browser Bridge：将经过过滤的上下文传给星晚 Runtime。
- Action Controller：执行点击、输入、滚动等动作。
- Permission Manager：控制每个站点允许星晚读取和操作什么。

技术实现上可以利用 Electron 的 `webContents`、隔离的 preload、IPC 和 Chromium 的调试协议能力，但绝不能把 Node 能力直接暴露给网页。

后续如果用户希望在自己日常使用的 Chrome 中也能右键调用 StartNight，再做一个浏览器扩展，通过 Native Messaging 接入同一套 Bridge API。这样内核能力不用重做。

## **四、你说的视频总结，确实是最值得单独设计的部分**

我认为这是 Browser Bridge 里面技术难度最高、也最能体现星晚差异化的能力。

因为网页文字和视频完全不同：

- 文字可以直接从 DOM 获取。
- 表格可以解析结构。
- 视频是连续时间序列，信息分布在画面、声音、字幕和时间轴中。

如果只把视频链接交给大模型，很多时候得到的只是基于标题、简介和评论的猜测，并不是真正理解视频。

### **1. 我建议采用多模态视频理解流水线**

![Encord | Train and Run AI on the Right Data](https://images.openai.com/static-rsc-4/F6J7VpCHF06_qQBrDrMhQnAxLHwHjdL1yf_qX7LJjY1C6zOHDwixP4w0UaLsmbgAwToz3quZquQ1u_7_MAKeaf_Fv7cCvoeLMXvHeES3IC5MCAjS2H9Pq9ZCTYg5FRBlF3cVyKkX8vxIe8AZRDs60uk6ssF3PVsk-I4vOjB2ix8?purpose=inline)

**用户正在观看的视频**

视频 URL / 播放位置 / 视频元信息





**字幕提取**

时间戳、文本



**音频理解**

ASR、语音内容



**关键帧提取**

画面、场景变化



**画面 OCR**

PPT、代码、图表



**时间轴对齐与多模态融合**

字幕、声音、画面、时间戳互相对应





**Video Understanding Agent**

摘要、问答、章节、重点、知识提取

我建议按优先级处理数据源：

1. 平台提供的字幕、文字稿和时间戳。
2. 用户授权后取得的视频音轨，进行本地或云端 ASR。
3. 用户授权后取得视频画面，进行关键帧抽取。
4. 对 PPT、代码、演示操作等内容增加 OCR 和场景识别。
5. 把所有结果统一成时间轴，交给模型进行综合理解。

这里有个重要原则：不能只每隔 30 秒截一张图。视频中的场景变化、演示操作、关键结论可能在很短时间内发生。应该结合场景切换、字幕变化、音频事件动态抽帧。

对于 DRM 保护视频、跨域受限媒体或平台不允许提取的内容，不能绕过保护机制。应使用平台授权的字幕、媒体接口，或者用户明确授权的可访问内容；不可获取时要明确告知。

### **2. 视频总结不能只有一个总结按钮**

我希望最终可以做到：

## **StartNight · 视频理解**

![Professional Education | School of Electrical and Computer Engineering](https://images.openai.com/static-rsc-4/maC8JI01-LSInEnMT5MF8LzCVeJWr5tAjNuOQHsYSX21ApvGnwkZLAMvwPpNRj8s4OIHvwlta0UTNtS0cN9ImjFjieXRatRDvocHH-Hj6u0Iy_TKh7P8JGRZscFcDun8AHbKEW-9Pq3Nylo7faCUV2lv9KEeuHz9cEbZV4RE-e0?purpose=inline)

**正在观看：AI Agent 技术分享**

视频时长 48:32 · 已建立时间轴索引

**AI 生成的内容**

- 整体摘要

  完成

- 章节划分

  完成

- 核心观点与论据

  完成

- 关键图表和演示画面

  完成

  **用户可以继续问**

- 讲者在 15 分钟左右提出了什么观点？

- 他演示的代码是怎么实现的？

- 把视频中的架构图整理成项目文档。

- 这个观点有没有事实依据？

- 把视频中的知识点整理成学习笔记。

这里最有价值的是时间戳。

用户问“刚才讲的那个方案是什么”，星晚不应该只返回一段总结，而应该能定位到视频的 12:35，点击后直接跳回对应位置。

这就要求视频内容也进入星晚的 Evidence 系统，具备来源、时间戳、字幕片段、画面帧引用和可信度。

### **3. 结合你的本地硬件，可以采用混合处理**

你现有的 RTX 4070 Ti 12GB 不适合直接把所有长视频交给一个大型多模态模型处理，但很适合做分层流水线：

| 环节           | 建议                             |
| -------------- | -------------------------------- |
| 字幕解析       | 本地                             |
| 音频抽取       | 本地                             |
| ASR            | 本地轻量模型，复杂场景可升级云端 |
| 场景检测       | 本地                             |
| OCR            | 本地                             |
| 关键帧筛选     | 本地                             |
| 长视频综合推理 | 云端或分段本地模型               |
| 时间轴索引     | 星晚本地数据库                   |

这符合我们一直坚持的本地优先：能在本地完成的先本地完成，复杂任务才升级。

## **五、我建议把这个想法正式纳入产品架构**

这次其实可以提炼出一个比“内置浏览器”更大的概念：

**StartNight Context Bridge：外部数字内容接入层。**

| 接入来源 | 获取能力                 | 星晚最终获得的东西     |
| -------- | ------------------------ | ---------------------- |
| 网页     | DOM、选区、截图          | Web Evidence           |
| 表格     | 单元格、区域、公式       | Structured Evidence    |
| 视频     | 字幕、音频、画面、时间轴 | Video Evidence         |
| 邮件     | 正文、附件、往来记录     | Communication Evidence |
| PDF      | 页面、文字、图表         | Document Evidence      |

这些数据最后都进入同一套 Context / Evidence / Memory 系统。

我认为还要加一个重要抽象：**Context Snapshot（上下文快照）**。

它记录用户当时在哪个页面、看到了什么、选中了什么、视频播放到了哪里、相关证据来自哪里。Agent 处理任务时使用快照，而不是依赖一个随时变化的浏览器页面。



我觉得浏览器可以先做，视频可以先留在设计里面，并且这两个甚至可以独立的项目 最次应该也是独立的模块吧

#### 

我赞同，而且我认为这应该成为星晚架构的一条明确原则：

**浏览器和视频能力都不应该成为星晚内核的一部分，而应该是独立的能力模块，甚至可以发展成独立项目。**

这不仅是代码组织问题，更关系到星晚未来的可扩展性、稳定性和产品边界。

## **一、我的架构建议：内核与能力解耦**

我建议把星晚分成三个层次：

**StartNight Kernel（核心内核）**

Agent Runtime · Memory · Scheduler · MessageBus · Verifier · Security



统一能力注册、任务调度、工具调用协议

优先实施

**Browser Module**

![Pythonとseleniumを使ったブラウザ操作自動化 · Helve Tech Blog](https://images.openai.com/static-rsc-4/GN-aIb8fW3O9jdbxaMHpth4wFq4IpwwlRjBaPGwMlj0o1wEbAaKJvU8lfgeoAkYbMVHqOOCut-Hf6uB-AkgbbZyeDjmu1ylplcLCuN8ASbLgY5w8UvqgZZbq2u8LHp-EChHEJlDgOhd3_KN5oKIWiBzlZu81f2ti1s1xXyVnwTA?purpose=inline)

独立浏览器进程、页面渲染、GUI 自动化、截图理解、表单操作

暂缓实施

**Video Module**

![Shotcut - New Version 25.07: Hot Hot Hot](https://images.openai.com/static-rsc-4/7pE41oFg4DuAGQQMqEcJPE5Tyeqv0ssHmnZreFajWo_VJWsaBab68oXUEpCZmYKSeQnaOv7ZKsh3Pz9Q7XDPC6nWB9Zc8ya64oBgZAcKvPWV7wyfx2XhlydcllOLft80lU93ssuUHmNtuRLMWhcyGWsTtS3d7Bb86bw3vOmK0ek?purpose=inline)

视频解析、抽帧、字幕、理解、剪辑、转码等

**Office Module**

Word、Excel、PDF、文档编辑与预览

**Communication Module**

邮件、消息收发、摘要、翻译、回复

**统一 Tool / Capability Interface**

所有模块遵循统一的调用、授权、执行、回执和审计协议

## **二、浏览器：应该优先做，而且最好独立**

我甚至建议浏览器未来可以单独成为一个项目。

例如：

**StartNight Browser**

它不应该只是一个给 Agent 用的网页访问工具，而应该是一套完整的浏览器自动化基础设施。

建议分为：

| 子模块             | 主要职责                         |
| ------------------ | -------------------------------- |
| Browser Runtime    | Chromium 生命周期、进程管理      |
| Page Manager       | 多标签页、窗口、会话管理         |
| Visual Engine      | 页面截图、视觉理解、元素定位     |
| Interaction Engine | 点击、输入、滚动、拖拽           |
| Automation Engine  | 表单填写、网页流程自动化         |
| Session Manager    | Cookie、登录态、独立用户配置     |
| Security Gateway   | 域名授权、操作授权、敏感操作拦截 |

这里我特别强调一个设计：

**DOM 自动化和视觉 GUI 自动化应该并存。**

- DOM：精确、快速，适合结构化网页操作。
- GUI：能够看到真实页面，适合复杂交互、Canvas、动态页面等场景。
- 两者相互补充，不能把浏览器自动化完全押在其中一种技术上。

另外，浏览器的 Cookie、登录态、下载目录、用户配置文件应该与星晚主进程隔离。

星晚负责调度，浏览器负责执行。

## **三、视频：暂时不开发，但提前预留架构**

视频模块的技术复杂度和浏览器不是一个量级。

它可能涉及：

- FFmpeg 视频处理。
- 视频抽帧和场景识别。
- ASR 语音转文字。
- 字幕生成和翻译。
- 多模态模型理解。
- 视频剪辑、合成和转码。
- GPU/CPU 资源调度。

因此，我不建议现在就把这些技术依赖引入星晚。

但要在设计中提前定义好：

1. VideoCapability 接口。
2. 视频文件和媒体资源的数据模型。
3. 长时间任务的执行与进度回报。
4. GPU 资源申请与释放。
5. 异步任务和中断机制。
6. 结果文件及其来源追踪。

等真正开发时，可以独立实现 Video Module，不需要改造内核。

## **四、独立项目和独立模块，应该怎么选择？**

我建议采用一个原则：

**逻辑独立、进程独立、接口统一；部署可以独立，也可以随星晚打包。**

| 维度          | 浏览器 | 视频 |
| ------------- | ------ | ---- |
| 独立模块      | 必须   | 必须 |
| 独立进程      | 建议   | 建议 |
| 独立项目/仓库 | 推荐   | 推荐 |
| 独立版本管理  | 是     | 是   |
| 独立部署      | 支持   | 支持 |
| 星晚统一调度  | 是     | 是   |

这样以后即使浏览器项目发展成独立产品，星晚也只需要连接它的能力接口。

## **五、我认为还应该增加一个重要设计：Capability Registry**

这可能是整个设计中最值得提前考虑的东西。

星晚不应该知道每个工具的具体实现，而应该知道自己有哪些能力。

例如：

```
Capability Registry │ ├── browser.open_page ├── browser.click ├── browser.fill_form ├── browser.take_screenshot │ ├── office.read_document ├── office.edit_excel ├── office.export_pdf │ ├── email.search ├── email.send │ └── video.analyze          (暂未安装)
```

每个能力都有自己的：

- Schema
- 权限要求
- 执行环境
- 超时策略
- 资源需求
- Receipt（执行回执）
- 审计记录

Agent 根据能力描述选择工具，而不是依赖某个固定工具的代码实现。

## **六、落地顺序**

我会这样调整星晚的路线：

1. 

   **第一阶段：Browser Module**

   先实现 Chromium、真实页面渲染、截图、点击、输入、标签页和安全隔离。

2. 

   **第二阶段：Capability Registry**

   统一能力注册、发现、调用、权限和执行回执。

3. 

   **第三阶段：Office / Communication**

   逐步接入办公文件和邮件能力。

4. 

   **第四阶段：Video Module**

   独立开发，按需安装，不影响内核。

**我还有一个更重要的建议：不要为了实现这些模块而不断修改 Kernel。**

Kernel 应该越来越稳定，能力模块应该越来越丰富。

这其实是星晚从一个 AI 桌面助手，逐步发展成一个 Agent 操作系统的关键。

我建议下一步把这条原则正式写进 `TECH_DESIGN.md`：增加独立能力模块架构、Capability Registry、模块生命周期与跨进程通信协议，并把 Browser 列为近期实施项目、Video 列为远期预留项目。



3.0做完了，下面我发给你 他的自述 你看看要不要带上 浏览器和视频指示

● C3.0 做完了，停在评审前。设计稿没有改——按你的指令，TOCTOU 修订属于第二阶段。

  实现

  两层所有权 + fencing

  recovery_leases   (project_id)      owner_id / fencing_token / expires_at
  recovery_claims   (transaction_id)  owner_id / fencing_token / expires_at

  \- 认领用 BEGIN IMMEDIATE 原子完成，token 单调递增；
  \- 每个状态变更的 guard 与 UPDATE 在同一个 SQLite 事务里执行，旧所有者接管后无法提交；
  \- _markApplyFailure / _markSaveFailure 不再吞掉 owner-lost；
  \- 其他进程持租约时返回 skipped: lease-held，不是报错；
  \- 长恢复通过续租推进，续租失败立即停止。

  一个实际发现

  项目打开时，M0-B 的启动恢复会把遗留 executing 统一标成 unknown。所以只对账 executing 会漏掉真实场景。C3.0 增加了：

  ToolGateway.reconcileByEvidence(callId, { status, resultHash, error })
    executing → finishCall
    unknown   → 按状态机允许的 unknown → succeeded/failed 收敛

  写入仍由 ToolGateway 独占，没有改状态机。

  测试

  test:recovery-cross   5/5
  npm test              351/351
  arch:lint             PASS

  五个用例都是真实子进程 + 真实 SQLite + 真实文件系统：

  ┌─────────────────────────────┬──────────────────────────────────────┐
  │            用例             │                 结果                 │
  ├─────────────────────────────┼──────────────────────────────────────┤
  │ 两进程同时恢复              │ 一个执行，另一个 skipped；审计各一条 │
  ├─────────────────────────────┼──────────────────────────────────────┤
  │ 持锁进程被 SIGKILL          │ 租约过期后 B 安全接管                │
  ├─────────────────────────────┼──────────────────────────────────────┤
  │ 旧进程过期后继续跑          │ 得到 RECOVERY_LEASE_LOST，无法提交   │
  ├─────────────────────────────┼──────────────────────────────────────┤
  │ 两进程处理同一孤儿 ToolCall │ 只收敛一次，审计一条                 │
  ├─────────────────────────────┼──────────────────────────────────────┤
  │ 另一进程持有 SQLite 写锁    │ 返回 RECOVERY_BUSY，语义明确         │
  └─────────────────────────────┴──────────────────────────────────────┘

  全量里原有的 C2.1 用例断言 SCHEMA_VERSION === 35，现在改为 >= 35 并额外断言迁移 35
  记录存在——是随版本推进调整，不是放松检查。

  迁移编号

  C3.0 用了 迁移 36 放恢复租约。设计稿里原计划给文件身份的“迁移 36”会在第二阶段修订时改为 37，现在不改设计稿。

  未开始

  \- FileIdentity 采集与绑定
  \- TOCTOU 协议修订、原子交换可行性验证
  \- 备份与安全替换
  \- C3.1 及之后、C4

  提交

  e35612e feat：M5 C3.0 跨进程并发恢复与 fencing

  报告在 docs/M5_BATCH_C3_0_RECOVERY_CONCURRENCY_REPORT.md。

  按你的流程，现在暂停等 C3.0 评审；通过后再做第二阶段的 C3 设计修订。

# M5 Batch C3.0 — 跨进程并发恢复

> 日期：2026-11-16
> 前置：C3 设计评审（有条件通过，先做 C3.0）
> 范围：只解决跨进程恢复互斥与 ToolCall 对账。不包含 FileIdentity、TOCTOU、安全替换。

## 1. 结论

C3.0 已实现：

- 项目级恢复租约（`recovery_leases`）与事务级恢复声明（`recovery_claims`）。
- 单调递增的 fencing token；旧所有者在接管后无法提交过期结果。
- 恢复写入的 guard 与状态变更在同一个 SQLite 事务内执行。
- 两进程并发恢复时，只有一个取得有效恢复权；另一个返回 `skipped`。
- 持锁进程被强杀后，租约过期可被安全接管。
- 孤儿 `executing` / `unknown` ToolCall 按事务证据对账，不重复收敛。
- SQLite 写锁竞争映射为明确的 `RECOVERY_BUSY`。
- 恢复过程写入 hash-chain 审计。

## 2. 互斥设计

### 2.1 两层所有权

recovery_leases(project_id PRIMARY KEY)
  owner_id, fencing_token, acquired_at, expires_at
​
recovery_claims(transaction_id PRIMARY KEY)
  owner_id, fencing_token, expires_at

- 项目租约：同一项目同一时间只允许一个进程执行恢复。
- 事务声明：每个待恢复事务单独认领，防止接管后旧所有者继续处理。
- fencing token 单调递增；旧 token 的写入一律失败。

### 2.2 认领

BEGIN IMMEDIATE
  SELECT current lease/claim
  if 未过期且属于其他 owner → 拒绝（LEASE_HELD / claim held）
  fencing_token = current + 1
  UPSERT
COMMIT

`BEGIN IMMEDIATE` 提供跨进程写事务互斥；认领与 token 递增在同一事务内完成。

### 2.3 过期执行者隔离

- 每次状态变更前，

  `guard()

  ` 在同一 SQLite 事务内检查：

  - 项目租约的 owner / token / expires_at；
  - 事务声明的 owner / token / expires_at。

- 任一不一致 → 抛 `RECOVERY_LEASE_LOST` / `RECOVERY_CLAIM_LOST`，事务回滚。

- `_markApplyFailure` / `_markSaveFailure` 不再吞掉这类错误。

- 进程被暂停、租约过期、另一进程接管后，旧进程恢复运行也无法提交。

### 2.4 边界

- 恢复不执行 Apply / Save，不写用户文件，只做状态核对与 ToolCall 收敛。
- 因此 guard 事务很短，不需要把文件操作包进数据库事务。
- 数据库认领、恢复执行、最终提交之间的边界是明确的：每个状态变更单独加 guard。
- 长耗时恢复通过 `_touchProject` 续租；续租失败立即停止。

## 3. ToolCall 对账

C3.0 发现一个既有交互：项目打开时，启动恢复会把遗留 `executing` 统一标为 `unknown`（M0-B 行为）。因此只处理 `executing` 会漏掉真实场景。

C3.0 调整：

- 孤儿扫描覆盖 `executing` 与 `unknown`。

- ToolGateway 新增 

  ```
  reconcileByEvidence(callId, {status, resultHash, error})
  ```

  ：

  - `executing` → 走 `finishCall`；
  - `unknown` → 按状态机允许的 `unknown → succeeded/failed` 收敛；
  - 仍由 ToolGateway 独占 `tool_calls` 写入，不修改状态机。

- 对账依据只能是事务、版本、回执与文件证据，不能是工具自报。

## 4. 测试

npm run test:recovery-cross  5/5
npm run test:recovery     4/4（C2.4 回归）

| **用例** | **场景**                         | **结果**                                                     |
| -------- | -------------------------------- | ------------------------------------------------------------ |
| C3.0-01  | 两进程同时恢复，A 持租约，B 尝试 | A 执行，B `skipped: lease-held`；审计各 1 条                 |
| C3.0-02  | A 持租约后被 SIGKILL，租约过期   | B 接管并把事务恢复到 `verified`                              |
| C3.0-03  | A 过期后继续运行                 | A 得到 `RECOVERY_LEASE_LOST` / `leaseLost`，无法提交；状态由 B 决定 |
| C3.0-04  | 两进程处理同一孤儿 ToolCall      | 只收敛一次；`recovery.toolcall` 审计 1 条                    |
| C3.0-05  | 另一进程持有 SQLite 写事务       | 返回 `RECOVERY_BUSY`，有明确重试语义                         |

全部使用真实子进程、真实 SQLite 文件与真实文件系统；没有用单进程调度模拟互斥。

## 5. 迁移

- 新增迁移 **36**：`recovery_leases`、`recovery_claims`。
- 未修改迁移 35。
- C3 设计稿里原计划的“身份字段迁移 36”在第二阶段修订时改为 **37**，避免与本次恢复表冲突。

## 6. 已知风险

1. **租约 TTL 与机器时钟**：依赖本机时钟；跨机器共享数据库不在当前范围。
2. **测试依赖时序**：并发用例使用 marker 与短 TTL，已在本地稳定通过，但 CI 慢机器上需要观察。
3. **`unknown` 状态对账**：只覆盖编辑事务关联的两个工具；其他工具的 unknown 仍走既有 `reconcile()`。
4. **没有后台周期恢复**：仍是项目打开 + 手动触发；不阻塞。
5. **单项目单库**：没有验证多项目同时恢复的相互影响；租约按 project_id 隔离。

## 7. 明确未开始

- FileIdentity 采集与绑定。
- TOCTOU 协议修订与原子交换可行性验证。
- 备份与安全替换。
- C3.1 及之后阶段。
- C4 多文件。

## 8. 工程纪律

- 独立提交。
- 未修改 C2.4 历史提交。
- 未把“单进程串行”当作跨进程互斥。
- 未因测试通过而声称文件身份问题已解决。





我的判断是：**应该带上浏览器和视频的指示，但不要让它们进入 C3.0 的评审和实现范围。**

这次 C3.0 的工作本身是有明确边界的。它解决的是跨进程恢复互斥、租约接管、旧所有者 fencing，以及 ToolCall 证据对账。

浏览器和视频属于能力模块架构问题，两者没有直接依赖关系。不能因为现在增加产品方向，就让开发者顺手扩大 C3 的改动范围。

我建议这次按两个层面处理：

1. **C3.0：独立评审，先确认实现质量。**
2. **后续架构指示：把 Browser 和 Video 纳入星晚的长期模块化设计。**

## **一、C3.0 自述的初步评审**

实现方向认可，暂不等于评审通过

从报告看，这次实现有几个值得肯定的地方：

- 项目级租约与事务级 claim 两层所有权，解决不同粒度的并发恢复。
- fencing token 单调递增，防止旧进程在接管后提交过期结果。
- guard 与 UPDATE 放在同一个 SQLite 事务中，避免检查和写入之间出现竞争窗口。
- 把 `unknown` 纳入证据对账，修复了启动恢复改变状态后导致的漏处理。
- 使用真实子进程、SQLite 和文件系统进行测试，而不是单进程模拟。

但我不会仅凭 351/351 通过就签字。

我特别想核对三个地方：

| 核查点        | 需要确认的问题                                          |
| ------------- | ------------------------------------------------------- |
| 租约续期      | 续租失败后，是否所有后续状态写入都无法发生？            |
| fencing       | 所有恢复相关写入口是否都经过 guard？有没有遗漏路径？    |
| ToolCall 对账 | `unknown` 状态的成功/失败证据是否足以证明真实执行结果？ |

还有一个容易忽视的问题：`expires_at` 和 fencing token 必须共同发挥作用。不能只依赖 TTL，也不能认为有 token 就可以忽略续租失败。

**我建议先保持 C3.0 待评审状态，不批准进入 C3.1。**

## **二、浏览器和视频应该怎么带进去？**

我建议增加一份独立的架构任务，不要塞进 C3 的文件安全改造里。

**新增架构方向：独立能力模块体系**

**Browser Module**

近期实施

- 独立项目或独立仓库，具备独立版本管理能力。
- 基于 Chromium，支持真实页面渲染。
- DOM 与视觉 GUI 双自动化引擎。
- 支持截图、点击、输入、拖拽、表单操作。
- 独立管理浏览器进程、会话、Cookie 和权限。
- 通过统一 Capability Interface 接入星晚。

**Video Module**

设计预留

- 作为独立能力模块设计。
- 预留视频解析、抽帧、ASR、字幕、剪辑、转码能力。
- 支持异步任务、进度回报、中断与资源管理。
- 暂不引入 FFmpeg、视频模型等实际依赖。
- 不影响当前内核开发。

## **三、可以直接发给开发者的指示**

我建议你把下面这段发过去：

C3.0 目前保持独立评审，不扩大本批次的实现范围。

另外，星晚的长期架构增加一项独立设计任务：**独立能力模块体系（Capability Module Architecture）**。

这项任务不与 C3.0、C3.1 或 C3 文件安全改造混在一起。

具体要求：

### 1. Browser Module（近期建设方向）

将浏览器设计为独立能力模块，允许未来独立项目、独立进程、独立版本管理和部署。

技术方向：

- 基于 Chromium。
- 支持真实页面渲染。
- DOM 自动化与视觉 GUI 自动化并存。
- 支持截图、点击、输入、拖拽、滚动、表单操作。
- 独立管理浏览器进程、标签页、会话及登录态。
- 设计权限隔离、安全网关和敏感操作确认机制。

星晚内核不直接依赖浏览器实现，只通过统一能力接口进行注册、发现、调用和回执管理。

### 2. Video Module（远期设计预留）

将视频处理设计为独立能力模块。

预留：

- 视频解析与抽帧。
- ASR 与字幕生成。
- 视频内容理解。
- 视频剪辑、合成与转码。
- 长任务进度、取消和资源调度。

当前只定义模块边界和接口，不实现视频功能，不引入额外依赖。

### 3. Kernel 架构要求

评估并设计统一 Capability Registry：

- 能力注册与发现。
- Schema 与参数验证。
- 模块生命周期管理。
- 进程间通信。
- 权限与授权。
- 超时、取消、重试。
- 执行回执 Receipt。
- 审计与故障隔离。

要求能力模块可以独立升级、替换、安装和卸载。

不能因为新增浏览器或视频能力而让 Kernel 直接依赖其具体实现。

### 4. 工程纪律

本次只进行独立架构分析和设计文档，不修改 C3.0 已完成代码，不提前实施 Browser 或 Video。

先评估现有 AgentRuntime、ToolGateway、MessageBus、Scheduler、Security 等机制能否承载上述架构。

明确哪些现有接口可以复用，哪些需要扩展，避免重复建设第二套工具调用体系。

输出独立设计文档，列明模块边界、通信协议、生命周期、安全模型和实施阶段，等待评审后再安排开发。

## **四、我还有一个判断**

这件事其实比单纯增加两个功能重要。

你现在的星晚正在从：

**一个拥有 AI 能力的桌面应用**

向：

**一个可以安装、管理、调度各种专业 Agent 能力的个人 AI 平台**

转变。

未来浏览器可以是一个独立产品，视频可以是一个独立产品，邮件也可以是一个独立产品。

星晚只需要做好三件事：

1. 理解用户意图。
2. 找到合适的能力并安全调度。
3. 验证执行结果并管理上下文。

我尤其不希望未来星晚变成一个所有功能都塞进 Electron 主进程、所有工具都写在 Kernel 里的庞大单体应用。

**内核保持小而稳定，能力生态独立发展。** 这应该成为星晚后续架构演进的基本原则。