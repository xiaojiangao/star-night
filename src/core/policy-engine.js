/**
 * M0-C security contracts: policy decisions and egress checks are explicit and
 * testable instead of being scattered through ToolGateway conditionals.
 */
export class PolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
  }
}

export class EgressPolicy {
  constructor({ allowNetwork = false, allowedHosts = [] } = {}) {
    this.allowNetwork = Boolean(allowNetwork);
    this.allowedHosts = new Set(allowedHosts.map((host) => String(host).toLowerCase()));
  }

  evaluate({ host = '', sensitivity = 'L1' } = {}) {
    if (sensitivity === 'L3') {
      return { allowed: false, reason: 'L3 数据零出站。', rule: 'l3-no-egress' };
    }
    if (!this.allowNetwork) {
      return { allowed: false, reason: '外部网络默认关闭。', rule: 'network-off' };
    }
    if (!this.allowedHosts.size) {
      return { allowed: false, reason: '未配置允许出站的主机。', rule: 'no-egress-hosts' };
    }
    const normalized = String(host).toLowerCase();
    if (!this.allowedHosts.has(normalized)) {
      return { allowed: false, reason: `主机不在出站白名单：${host}`, rule: 'host-not-allowed' };
    }
    return { allowed: true, reason: '主机在出站白名单内。', rule: 'host-allowed' };
  }

  assertAllowed(options) {
    const result = this.evaluate(options);
    if (!result.allowed) throw new PolicyError('EGRESS_DENIED', result.reason);
    return result;
  }
}

const DEFAULT_POLICIES = {
  'file.read': 'allow',
  'file.write': 'ask',
  'net.fetch': 'deny',
};

export class PolicyEngine {
  constructor({
    allowWrite = false,
    allowNetwork = false,
    allowedHosts = [],
    allowedTools = null,
    egress = null,
  } = {}) {
    this.allowWrite = Boolean(allowWrite);
    this.egress = egress ?? new EgressPolicy({ allowNetwork, allowedHosts });
    this.allowedTools = allowedTools ? new Set(allowedTools) : null;
  }

  evaluate({ tool, args = {}, spec = null, sensitivity = 'L1' } = {}) {
    if (this.allowedTools && !this.allowedTools.has(tool)) {
      return { policy: 'deny', reason: `工具不在白名单内：${tool}`, rule: 'tool-not-allowed' };
    }

    if (tool === 'net.fetch') {
      const egress = this.egress.evaluate({
        host: String(args.host ?? args.url ?? ''),
        sensitivity,
      });
      // SEC-05: L3 never leaves; L2 is allowed only with per-request approval.
      const needsConfirmation = egress.allowed && sensitivity === 'L2';
      return {
        policy: egress.allowed ? (needsConfirmation ? 'ask' : 'allow') : 'deny',
        reason: needsConfirmation ? 'L2 数据出站需要逐次确认。' : egress.reason,
        rule: egress.rule,
        needsConfirmation,
        risk: spec?.risk,
      };
    }

    if (tool === 'file.write' && !this.allowWrite) {
      return {
        policy: 'deny',
        reason: '文件写入默认关闭，需要显式启用与审批。',
        rule: 'write-disabled',
        risk: spec?.risk,
      };
    }

    return {
      policy: spec?.policy?.() ?? DEFAULT_POLICIES[tool] ?? 'allow',
      reason: '工作区内只读访问。',
      rule: 'workspace-read',
      risk: spec?.risk,
    };
  }
}

export function createEgressPolicy(options = {}) {
  return new EgressPolicy(options);
}

export function createPolicyEngine(options = {}) {
  return new PolicyEngine(options);
}
