/**
 * M5.3-B B2.2.1: trusted host composition for issuing approvals against a
 * pending AgentRun Wait.
 *
 * This service may issue approvals because it is constructed by the host
 * composition root. ToolRuntime / AgentRuntime / document handlers must never
 * import or call it. The returned token is handed to the host and is never
 * persisted in agent_run_waits, checkpoint, ToolResult or logs.
 */

import { runInTransaction } from './transaction.js';

export class AgentRunApprovalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentRunApprovalError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new AgentRunApprovalError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('APPROVAL_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function optionalString(value, label) {
  if (value != null && (typeof value !== 'string' || !value.trim())) {
    fail('APPROVAL_ARGUMENT_INVALID', `${label} 必须是非空字符串或 null。`, { field: label });
  }
  return value == null ? null : value;
}

function assertWaitUsable(wait, {
  kind,
  processInstanceId,
  identity,
  deviceId,
  now,
}) {
  if (!wait) fail('APPROVAL_WAIT_NOT_FOUND', 'Wait 不存在。');
  if (wait.status !== 'pending') {
    fail('APPROVAL_WAIT_STATE', `Wait 状态是 ${wait.status}，不能签发 Approval。`);
  }
  if (wait.approvalKind !== kind) {
    fail('APPROVAL_WAIT_KIND', `Wait 类型是 ${wait.approvalKind}，不能签发 ${kind} Approval。`);
  }
  if (wait.processInstanceId !== processInstanceId) {
    fail('APPROVAL_PROCESS_MISMATCH', 'Wait 属于其他进程实例。');
  }
  if (Number(wait.expiresAt) <= now) {
    fail('APPROVAL_WAIT_EXPIRED', 'Wait 已过期。');
  }
  if (wait.identity !== identity) {
    fail('APPROVAL_IDENTITY', 'Wait 属于其他身份。');
  }
  if ((wait.deviceId ?? null) !== (deviceId ?? null)) {
    fail('APPROVAL_DEVICE', 'Wait 属于其他设备。');
  }
  if (wait.approvalId) {
    fail('APPROVAL_ALREADY_BOUND', 'Wait 已绑定 Approval。', {
      approvalId: wait.approvalId,
    });
  }
}

export class AgentRunApprovalService {
  constructor({
    db,
    projectId,
    waitService,
    approvalIssuer,
    now = () => Date.now(),
  }) {
    if (!db) throw new Error('AgentRunApprovalService 需要数据库连接。');
    if (!projectId) throw new Error('AgentRunApprovalService 需要 projectId。');
    if (!waitService) throw new Error('AgentRunApprovalService 需要 AgentRunWaitService。');
    if (!approvalIssuer || typeof approvalIssuer.issueApplyApproval !== 'function'
      || typeof approvalIssuer.issueSaveApproval !== 'function'
      || typeof approvalIssuer.issueCommandApproval !== 'function') {
      throw new Error('AgentRunApprovalService 需要宿主 ApprovalIssuer。');
    }
    this.db = db;
    this.projectId = projectId;
    this.waitService = waitService;
    this.approvalIssuer = approvalIssuer;
    this.approvalService = approvalIssuer.service ?? null;
    this.now = now;
  }

  validateGrant({
    waitId,
    approvalId,
    token,
    modelCallId,
    tool,
    argsHash,
    kind,
    identity,
    deviceId = null,
    processInstanceId = null,
    runId = null,
    proposalHash = null,
    acceptedOperationsHash = null,
    expectedVersionId = null,
    contentHash = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(approvalId, 'approvalId');
    requiredString(token, 'token');
    requiredString(modelCallId, 'modelCallId');
    requiredString(tool, 'tool');
    requiredString(argsHash, 'argsHash');
    requiredString(identity, 'identity');
    optionalString(deviceId, 'deviceId');
    optionalString(processInstanceId, 'processInstanceId');
    optionalString(runId, 'runId');
    if (kind !== 'apply' && kind !== 'save' && kind !== 'exec') {
      fail('GRANT_ARGUMENT_INVALID', 'kind 必须是 apply、save 或 exec。', { field: 'kind' });
    }
    if (!this.approvalService
      || typeof this.approvalService.assertUsable !== 'function'
      || typeof this.approvalService.assertBinding !== 'function') {
      fail('APPROVAL_SERVICE_REQUIRED', '宿主 ApprovalService 不支持非消费校验。');
    }

    const wait = this.waitService.get(waitId);
    if (wait.status !== 'pending') {
      fail('GRANT_WAIT_STATE', `Wait 状态是 ${wait.status}，不能构造 Grant。`);
    }
    if (!wait.approvalId) {
      fail('GRANT_NOT_BOUND', 'Wait 尚未绑定 Approval。');
    }
    if (wait.approvalId !== approvalId) {
      fail('GRANT_APPROVAL_MISMATCH', 'Approval 与 Wait 绑定不一致。');
    }
    if (processInstanceId != null && wait.processInstanceId !== processInstanceId) {
      fail('GRANT_PROCESS_MISMATCH', 'Wait 属于其他进程实例。');
    }
    if (runId != null && wait.runId !== runId) {
      fail('GRANT_BINDING_MISMATCH', 'Run 不匹配。', { field: 'runId' });
    }
    if (Number(wait.expiresAt) <= this.now()) {
      fail('GRANT_EXPIRED', 'Wait 已过期。');
    }
    const checks = {
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      argsHash: wait.argsHash,
      kind: wait.approvalKind,
      identity: wait.identity,
      deviceId: wait.deviceId ?? null,
    };
    const candidates = {
      modelCallId,
      tool,
      argsHash,
      kind,
      identity,
      deviceId: deviceId ?? null,
    };
    for (const field of Object.keys(checks)) {
      if (candidates[field] !== checks[field]) {
        fail('GRANT_BINDING_MISMATCH', `Grant 绑定不匹配：${field}`, { field });
      }
    }

    this.approvalService.assertUsable({
      approvalId,
      token,
      kind,
      identity,
      deviceId,
    });
    this.approvalService.assertBinding({
      approvalId,
      kind,
      proposalId: kind === 'apply' ? wait.proposalId : null,
      transactionId: kind === 'save' ? wait.transactionId : null,
      toolName: kind === 'exec' ? tool : null,
      contentHash: kind === 'exec' ? wait.commandHash : contentHash,
      proposalHash,
      acceptedOperationsHash,
      expectedVersionId,
      contentHash,
    });

    return {
      grant: {
        waitId,
        modelCallId,
        tool,
        argsHash,
        approvalId,
        approvalKind: kind,
        identity,
        deviceId: deviceId ?? null,
      },
      wait,
    };
  }

  issueApply({
    waitId,
    acceptanceId,
    identity,
    deviceId = null,
    processInstanceId,
    ttlMs = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(acceptanceId, 'acceptanceId');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    optionalString(deviceId, 'deviceId');
    const wait = this.waitService.get(waitId);
    assertWaitUsable(wait, {
      kind: 'apply',
      processInstanceId,
      identity,
      deviceId,
      now: this.now(),
    });
    if (wait.reviewAcceptanceId && wait.reviewAcceptanceId !== acceptanceId) {
      fail('APPROVAL_ACCEPTANCE_MISMATCH', 'Acceptance 与 Wait 绑定不一致。');
    }
    return runInTransaction(this.db, () => {
      const approval = this.approvalIssuer.issueApplyApproval({
        proposalId: wait.proposalId,
        acceptanceId,
        identity,
        deviceId,
        ttlMs,
        controlGeneration: Number(wait.controlGeneration ?? 0),
      });
      const boundWait = this.waitService.bindApproval({
        waitId,
        approvalId: approval.id,
        reviewAcceptanceId: acceptanceId,
      });
      return { approval, wait: boundWait };
    });
  }

  issueCommand({
    waitId, identity, deviceId = null, processInstanceId, ttlMs = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    optionalString(deviceId, 'deviceId');
    const wait = this.waitService.get(waitId);
    assertWaitUsable(wait, { kind: 'exec', processInstanceId, identity, deviceId, now: this.now() });
    requiredString(wait.commandHash, 'wait.commandHash');
    return runInTransaction(this.db, () => {
      const approval = this.approvalIssuer.issueCommandApproval({
        toolName: wait.tool, commandHash: wait.commandHash, identity, deviceId, ttlMs,
        controlGeneration: Number(wait.controlGeneration ?? 0),
      });
      const boundWait = this.waitService.bindApproval({ waitId, approvalId: approval.id });
      return { approval, wait: boundWait };
    });
  }

  issueSave({
    waitId,
    identity,
    deviceId = null,
    processInstanceId,
    expectedVersionId = null,
    contentHash = null,
    ttlMs = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    optionalString(deviceId, 'deviceId');
    optionalString(expectedVersionId, 'expectedVersionId');
    optionalString(contentHash, 'contentHash');
    const wait = this.waitService.get(waitId);
    assertWaitUsable(wait, {
      kind: 'save',
      processInstanceId,
      identity,
      deviceId,
      now: this.now(),
    });
    return runInTransaction(this.db, () => {
      const approval = this.approvalIssuer.issueSaveApproval({
        transactionId: wait.transactionId,
        identity,
        deviceId,
        expectedVersionId,
        contentHash,
        ttlMs,
        controlGeneration: Number(wait.controlGeneration ?? 0),
      });
      const boundWait = this.waitService.bindApproval({
        waitId,
        approvalId: approval.id,
      });
      return { approval, wait: boundWait };
    });
  }
}

export function createAgentRunApprovalService(options) {
  return new AgentRunApprovalService(options);
}
