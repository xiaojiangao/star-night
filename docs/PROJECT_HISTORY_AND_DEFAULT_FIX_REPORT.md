# 默认项目与最近项目历史修复报告

> 日期：2026-11-15  
> 问题：每次启动不进入上次项目；最近打开列表为空，每次都要重新选目录。  
> 范围：桌面启动、项目历史、UI 最近项目；不改检索/RAG。

## 0. 根因

1. 桌面版每次启动使用**随机端口**：
   - 首次是 `http://127.0.0.1:54321`，下次是别的端口。
   - 浏览器 `localStorage` 按 origin 隔离，所以：
     - `startnight.root`
     - `startnight.recent`
     - 主题/Provider 选择
     每次启动都像新浏览器，最近项目自然丢失。
2. 桌面默认项目是 `Documents/StartNight`，没有使用上次项目。
3. 最近项目只存在 localStorage，没有服务端持久化，无法跨 origin/重启恢复。

## 1. 服务端项目历史

新增 `src/core/project-history.js`：

- 文件：`~/.startnight/projects.json`（可用 `STARTNIGHT_HOME` 覆盖），权限 0600。
- 结构：

```json
{
  "version": 1,
  "lastRoot": "D:\\AI workspace",
  "recent": [
    { "root": "D:\\AI workspace", "name": "AI workspace", "lastOpenedAt": 1794727330578 }
  ]
}
```

- 最多保留 10 个最近项目。
- 自动过滤已删除/不可访问目录，`lastRoot` 回退到最近可用项目。
- 记录/移除使用原子写。

API：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/projects/recent` | 返回 lastRoot + recent |
| POST | `/api/projects/recent` | `{root,name}` 记录；`{action:"remove",root}` 移除 |

## 2. 桌面启动

`desktop/main.js`：

- 默认根目录顺序：
  1. `STARTNIGHT_PROJECT_ROOT`
  2. 项目历史 `lastRoot`
  3. `Documents/StartNight`
- 固定桌面端口 `43117`（`STARTNIGHT_DESKTOP_PORT` 可覆盖），端口占用时才回退随机端口。
  - 固定 origin 使 localStorage 的主题/Provider/最近项目在重启后保留。

## 3. UI 最近项目

- 启动时先读取服务端 `/api/projects/recent`。
- 合并服务端历史与本地 localStorage，去重后展示最近项目。
- 如果没有本地 root，自动打开服务端 `lastRoot`。
- 打开项目时同时写 localStorage 与服务端历史。
- 从最近项目移除时同步移除服务端记录。

## 4. 验收

自动化：

- `tests/project-history.test.mjs`
  - 记录顺序、lastRoot、重启后可读、移除、目录不存在拒绝
  - API GET/POST/remove
- `tests/web.test.mjs` / `tests/react.test.mjs` / `tests/kb-scale.test.mjs`
  - 使用隔离 `STARTNIGHT_HOME`，不再污染真实 `~/.startnight/projects.json`
- 全量：**211/211** 通过，`npm run arch:lint` 通过。

真实桌面验证：

- 安装版启动端口：`43117`（固定）
- `GET /api/projects/recent` 返回 `D:\AI workspace`
- 重启应用后仍使用该 lastRoot
- 当前真实历史已从测试临时目录清理，只保留 `D:\AI workspace`

## 5. 已知限制

- 项目历史保存在 `~/.startnight/projects.json`，不是项目数据；不会进入导出/同步包。
- 最近项目最多 10 个；删除的目录自动隐藏。
- 如果固定端口被其他程序占用，会回退随机端口，本次 localStorage 可能失效；服务端项目历史仍可用。
- 跨设备不同步最近项目列表。
