export const DEFAULT_ROLES = {
  query: {
    name: 'query',
    label: 'Query Agent',
    maxSteps: 8,
    maxMemories: 6,
    maxToolCalls: 0,
    systemRules: '',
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
}

export function createRoleRegistry(definitions = DEFAULT_ROLES) {
  return new RoleRegistry(definitions);
}
