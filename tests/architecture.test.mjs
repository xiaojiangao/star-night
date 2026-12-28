import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lintRepository, lintSource } from '../scripts/arch-lint.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ARCH-01：仓库没有绕过契约的直接 SQLite / Provider / Node 内核引用', () => {
  const issues = lintRepository(root);
  assert.deepEqual(issues, []);
});

test('ARCH-01：lint 能识别直接 SQLite 与渲染层直连内核的违规', () => {
  assert.deepEqual(
    lintSource('src/core/runtime.js', "import { DatabaseSync } from 'node:sqlite';\n"),
    [{
      rule: 'sqlite-only-db',
      file: 'src/core/runtime.js',
      message: '只有 src/core/db.js 可以直接使用 node:sqlite。',
    }],
  );

  assert.deepEqual(
    lintSource('renderer/src/App.tsx', "import { ask } from '../../src/core/runtime.js';\n"),
    [{
      rule: 'browser-no-node-core',
      file: 'renderer/src/App.tsx',
      message: '渲染层不能直接引用 Node 内核模块，只能走本地 HTTP API。',
    }],
  );

  assert.deepEqual(
    lintSource('src/server.js', "import { createProvider } from './core/provider.js';\n"),
    [],
    '组合根允许接入 Provider',
  );

  assert.deepEqual(
    lintSource('src/core/runtime.js', "db.exec(\"UPDATE runs SET status = 'done'\");\n"),
    [{
      rule: 'state-authority-runs',
      file: 'src/core/runtime.js',
      message: 'Run 状态只能由 trace.js（或启动恢复）转换。',
    }],
    '跨模块修改 Run 状态必须被拒绝',
  );

  assert.deepEqual(
    lintSource('src/core/runtime.js', "db.exec(\"INSERT INTO memories (id) VALUES ('x')\");\n"),
    [{
      rule: 'write-authority-memories',
      file: 'src/core/runtime.js',
      message: '记忆写入必须经过 MemoryService。',
    }],
    '绕过 MemoryService 的写入必须被拒绝',
  );

  assert.deepEqual(
    lintSource('src/core/tool-registry.js', "import { readFileSync } from 'node:fs';\n"),
    [{
      rule: 'tool-registry-no-io',
      file: 'src/core/tool-registry.js',
      message: 'M5.1 Registry/Schema 只能定义与校验，不得直接读写文件、数据库、Provider 或 Runtime。',
    }],
    'Registry 不能获得文件/数据库/Provider 能力',
  );

  assert.deepEqual(
    lintSource('src/core/tool-runtime.js', "import { createDocumentService } from './document-service.js';\n"),
    [{
      rule: 'tool-runtime-no-write-service',
      file: 'src/core/tool-runtime.js',
      message: 'ToolRuntime 不得直接接入写服务、Provider 或 Agent Loop；写操作只能经 Handler。',
    }],
    'ToolRuntime 不能接入 Provider / 写服务',
  );

  assert.deepEqual(
    lintSource('src/core/tool-handlers/workspace.js', "import { createEditService } from '../edit-service.js';\n"),
    [{
      rule: 'tool-handlers-readonly-boundary',
      file: 'src/core/tool-handlers/workspace.js',
      message: '只读 Handler 不得接入写服务、Provider 或 Agent Loop。',
    }],
    '只读 Handler 不能接入 Provider / 写服务',
  );

  assert.deepEqual(
    lintSource('src/core/tool-handlers/document.js', "import { createProvider } from '../provider.js';\n"),
    [{
      rule: 'provider-only-router',
      file: 'src/core/tool-handlers/document.js',
      message: 'Provider 只能经由 ModelRouter（或组合根 server/cli）接入。',
    }, {
      rule: 'document-handler-boundary',
      file: 'src/core/tool-handlers/document.js',
      message: 'Document Handler 只能调用 EditService/DocumentService，不得接入 Provider 或 Agent Loop。',
    }],
    'Document Handler 不能接入 Provider / Agent Loop',
  );
  assert.deepEqual(
    lintSource('src/core/tool-handlers/document.js', "import { createEditService } from '../edit-service.js';\n"),
    [],
    'Document Handler 可以调用 EditService',
  );

  assert.deepEqual(
    lintSource('src/core/provider-limiter.js', "this.provider.generateToolTurn(options);\\n"),
    [],
    'ResilientProvider 可以透明委托 tool turn，但 Agent 边界仍只能经 ToolAdapter',
  );
  assert.deepEqual(
    lintSource('src/core/untrusted-wrapper.js', "this.provider.generateToolTurn(options);\\n"),
    [{
      rule: 'provider-tool-turn-entry',
      file: 'src/core/untrusted-wrapper.js',
      message: 'M5.3-A：Provider tool turn 只能经 ToolAdapter 调用，避免绕过名称映射与结果归一化。',
    }],
    '其他模块仍不能绕过 ToolAdapter 直接调用 tool turn',
  );

  assert.deepEqual(
    lintSource('src/core/agent-runtime.js', "import { createAgentRunApprovalService } from './agent-run-approval-service.js';\n"),
    [{
      rule: 'agent-run-approval-host-only',
      file: 'src/core/agent-runtime.js',
      message: 'AgentRun Approval 只能由宿主组合根签发；Runtime/Handler 不得接入。',
    }],
    'AgentRuntime 不能接入 Wait Approval 签发',
  );
  assert.deepEqual(
    lintSource('src/server.js', "import { createAgentRunApprovalService } from './core/agent-run-approval-service.js';\n"),
    [],
    '宿主组合根可以接入 Wait Approval 签发',
  );
  assert.deepEqual(
    lintSource('src/core/agent-runtime.js', "import { createAgentRunResumeService } from './agent-run-resume-service.js';\n"),
    [{
      rule: 'agent-run-resume-host-only',
      file: 'src/core/agent-runtime.js',
      message: 'AgentRun Resume 只能由宿主组合根调用；Runtime/Handler 不得接入。',
    }],
    'AgentRuntime 不能接入 Wait Resume',
  );
  assert.deepEqual(
    lintSource('src/server.js', "import { createAgentRunResumeService } from './core/agent-run-resume-service.js';\n"),
    [],
    '宿主组合根可以接入 Wait Resume',
  );

  assert.deepEqual(
    lintSource('src/core/agent-runtime.js', "approvalService.assertUsable({});\n"),
    [{
      rule: 'approval-validation-host-only',
      file: 'src/core/agent-runtime.js',
      message: 'Approval 的 assertUsable/assertBinding 只能由宿主审批组合根调用。',
    }],
    'AgentRuntime 不能直接调用 Approval 校验',
  );
  assert.deepEqual(
    lintSource('src/core/agent-run-approval-service.js', "this.approvalService.assertUsable({});\n"),
    [],
    '宿主审批组合根可以调用 Approval 校验',
  );

  assert.deepEqual(
    lintSource('src/core/agent-runtime.js', "import { createExecutionApprovalService } from './execution-approval-service.js';\n"),
    [{
      rule: 'approval-issuer-boundary',
      file: 'src/core/agent-runtime.js',
      message: 'Execution Approval 只能由受信宿主/审批组合根签发；Agent/Runtime 不得直接签发。',
    }],
    'Agent 不能直接签发执行审批',
  );
});
