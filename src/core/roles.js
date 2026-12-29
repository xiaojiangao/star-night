const READ_ONLY = {
  read: true, write: false, execute: false, spawn: false,
};

export const DEFAULT_ROLES = {
  query: {
    name: 'query',
    label: 'Query Agent',
    maxSteps: 8,
    maxMemories: 6,
    maxToolCalls: 0,
    systemRules: '',
    capabilities: READ_ONLY,
    tools: ['file.read'],
  },
  supervisor: {
    name: 'supervisor',
    label: 'Supervisor',
    maxSteps: 8,
    maxMemories: 6,
    maxToolCalls: 0,
    systemRules: '你是主管：拆分任务、控制预算、仲裁分歧，只输出最终结论。',
    capabilities: { read: true, write: false, execute: false, spawn: true },
    tools: [],
  },
  researcher: {
    name: 'researcher',
    label: 'Researcher',
    maxSteps: 6,
    maxMemories: 6,
    maxToolCalls: 0,
    systemRules: '你是研究员：只检索与整理证据，不写入、不执行命令。',
    capabilities: READ_ONLY,
    tools: ['file.read'],
  },
  operator: {
    name: 'operator',
    label: 'Operator',
    maxSteps: 6,
    maxMemories: 4,
    maxToolCalls: 2,
    systemRules: '你是操作员：可以提出文件修改，但写入必须经用户审批；不执行命令。',
    capabilities: { read: true, write: true, execute: false, spawn: false },
    tools: ['file.read', 'file.write'],
  },
  developer: {
    name: 'developer',
    label: 'Developer Agent',
    maxSteps: 12,
    maxMemories: 6,
    maxToolCalls: 20,
    systemRules: '你是开发代理：可以检查项目、读取代码、创建和批量修改文件，并提出构建/测试/Lint 命令。所有文件写入和命令执行必须经过用户逐次审批；不调用任意 Shell，不启动子代理。',
    capabilities: { read: true, write: true, execute: true, spawn: false },
    tools: [
      'workspace.list', 'file.stat', 'file.read', 'file.search', 'knowledge.search',
      'project.status', 'project.inspect', 'project.command', 'project.file_create',
      'project.file_update', 'project.files_update',
      'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides',
    ],
  },
  reviewer: {
    name: 'reviewer',
    label: 'Reviewer',
    maxSteps: 4,
    maxMemories: 0,
    maxToolCalls: 0,
    systemRules: '你是审核员：只检查结论与证据，不生成新内容，不调用工具修改任何东西。',
    capabilities: READ_ONLY,
    tools: ['file.read'],
  },
};

export class RoleRegistry {
  constructor(definitions = DEFAULT_ROLES) {
    this.roles = new Map();
    for (const [name, definition] of Object.entries(definitions)) {
      this.register({ name, ...definition });
    }
    this.defaultRole = this.roles.has('query') ? 'query' : this.roles.keys().next().value;
  }

  register(definition) {
    if (!definition?.name) throw new Error('角色必须有 name。');
    this.roles.set(definition.name, {
      name: definition.name,
      label: definition.label || definition.name,
      maxSteps: Number(definition.maxSteps) || 8,
      maxMemories: Number(definition.maxMemories) || 6,
      maxToolCalls: Number(definition.maxToolCalls) || 0,
      systemRules: String(definition.systemRules || ''),
      capabilities: {
        read: definition.capabilities?.read === true,
        write: definition.capabilities?.write === true,
        execute: definition.capabilities?.execute === true,
        spawn: definition.capabilities?.spawn === true,
      },
      tools: Array.isArray(definition.tools) ? definition.tools.map(String) : [],
    });
    return this.get(definition.name);
  }

  get(name) {
    const role = this.roles.get(name);
    if (!role) {
      throw new Error(`未知角色：${name}。已注册：${[...this.roles.keys()].join(', ')}`);
    }
    return role;
  }

  list() {
    return [...this.roles.values()];
  }

  assertCapability(name, capability) {
    const role = this.get(name);
    if (!role.capabilities[capability]) {
      throw new Error(`角色 ${name} 没有 ${capability} 能力。`);
    }
    return true;
  }
}

export function createRoleRegistry(definitions = DEFAULT_ROLES) {
  return new RoleRegistry(definitions);
}
