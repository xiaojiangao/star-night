/**
 * M5.3-B B2.2.3: one-time Resume claim for a pending AgentRun Wait.
 *
 * Resume restores the original call identity/checkpoint and flips Wait/Run
 * state in one DB transaction. It does NOT execute a Handler, does NOT consume
 * an Approval, and does NOT include the token in the returned ticket.
 */

import { runInTransaction } from './transaction.js';

export class AgentRunResumeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentRunResumeError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new AgentRunResumeError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('RESUME_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function optionalString(value, label) {
  if (value != null && (typeof value !== 'string' || !value.trim())) {
    fail('RESUME_ARGUMENT_INVALID', `${label} 必须是非空字符串或 null。`, { field: label });
  }
  return value == null ? null : value;
}

function assertWait(waits, {
  waitId,
  runId,
  identity,
  deviceId,
  processInstanceId,
  now,
}) {
  let wait;
  try {
    wait = waits.get(waitId);
  } catch (error) {
    if (error?.code === 'WAIT_NOT_FOUND') {
      fail('RESUME_WAIT_NOT_FOUND', 'Wait 不存在。', { waitId });
    }
    throw error;
  }
  if (wait.status !== 'pending') {
    fail('RESUME_ALREADY_RESOLVED', `Wait 已结算为 ${wait.status}。`, {
      waitId,
      status: wait.status,
    });
  }
  if (wait.runId !== runId) {
    fail('RESUME_RUN_MISMATCH', 'Wait 不属于该 Run。');
  }
  if (wait.processInstanceId !== processInstanceId) {
    fail('RESUME_PROCESS_MISMATCH', 'Wait 属于其他进程实例。');
  }
  if (wait.identity !== identity) {
    fail('RESUME_IDENTITY', 'Wait 属于其他身份。');
  }
  if ((wait.deviceId ?? null) !== (deviceId ?? null)) {
    fail('RESUME_DEVICE', 'Wait 属于其他设备。');
  }
  if (Number(wait.expiresAt) <= now) {
    fail('RESUME_WAIT_EXPIRED', 'Wait 已过期。');
  }
  return wait;
}

function ticketFor(wait, {
  decision,
  runId,
  grant = null,
  approvalId = null,
  deniedResult = null,
}) {
  return {
    resumed: true,
    decision,
    runId,
    waitId: wait.id,
    approvalId,
    grant,
    originalCall: {
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      toolVersion: wait.toolVersion,
      argsHash: wait.argsHash,
    },
    checkpoint: wait.conversation,
    counters: wait.counters,
    ...(deniedResult ? { deniedResult } : {}),
  };
}

export class AgentRunResumeService {
  constructor({
    db,
    projectId,
    waitService,
    approvalService,
    executionControl = null,
    now = () => Date.now(),
  }) {
    if (!db) throw new Error('AgentRunResumeService 需要数据库连接。');
    if (!projectId) throw new Error('AgentRunResumeService 需要 projectId。');
    if (!waitService) throw new Error('AgentRunResumeService 需要 AgentRunWaitService。');
    if (!approvalService || typeof approvalService.validateGrant !== 'function') {
      throw new Error('AgentRunResumeService 需要 AgentRunApprovalService。');
    }
    if (executionControl != null
      && typeof executionControl.assertExecutionAllowed !== 'function') {
      throw new Error('executionControl 必须支持 assertExecutionAllowed。');
    }
    this.db = db;
    this.projectId = projectId;
    this.waitService = waitService;
    this.approvalService = approvalService;
    this.executionControl = executionControl;
    this.now = now;
  }

  resumeApproved({
    waitId,
    runId,
    approvalId,
    token,
    modelCallId,
    tool,
    argsHash,
    kind,
    identity,
    deviceId = null,
    processInstanceId,
    proposalHash = null,
    acceptedOperationsHash = null,
    expectedVersionId = null,
    contentHash = null,
    resolvedBy = 'host',
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(runId, 'runId');
    requiredString(approvalId, 'approvalId');
    requiredString(token, 'token');
    requiredString(modelCallId, 'modelCallId');
    requiredString(tool, 'tool');
    requiredString(argsHash, 'argsHash');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    requiredString(resolvedBy, 'resolvedBy');
    optionalString(deviceId, 'deviceId');

    try {
      return runInTransaction(this.db, () => {
        const before = assertWait(this.waitService, {
          waitId,
          runId,
          identity,
          deviceId,
          processInstanceId,
          now: this.now(),
        });
        this._assertExecutionAllowed(before, 'resume.approved');
        let validated;
        try {
          validated = this.approvalService.validateGrant({
            waitId,
            approvalId,
            token,
            modelCallId,
            tool,
            argsHash,
            kind,
            identity,
            deviceId,
            processInstanceId,
            runId,
            proposalHash,
            acceptedOperationsHash,
            expectedVersionId,
            contentHash,
          });
        } catch (error) {
          if (error?.code === 'GRANT_WAIT_STATE') {
            fail('RESUME_ALREADY_RESOLVED', 'Wait 已被其他恢复请求结算。', {
              waitId,
            });
          }
          throw error;
        }
        const resolved = this.waitService.resolve({
          waitId,
          resolution: 'approved',
          approvalId,
          resolvedBy,
        });
        return ticketFor(before, {
          decision: 'approved',
          runId,
          grant: validated.grant,
          approvalId,
        });
      });
    } catch (error) {
      if (error?.code === 'WAIT_NOT_PENDING') {
        fail('RESUME_ALREADY_RESOLVED', 'Wait 已被其他恢复请求结算。', {
          waitId,
        });
      }
      throw error;
    }
  }

  resumeDenied({
    waitId,
    runId,
    identity,
    deviceId = null,
    processInstanceId,
    resolvedBy = 'host',
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(runId, 'runId');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    requiredString(resolvedBy, 'resolvedBy');
    optionalString(deviceId, 'deviceId');

    try {
      return runInTransaction(this.db, () => {
        const before = assertWait(this.waitService, {
          waitId,
          runId,
          identity,
          deviceId,
          processInstanceId,
          now: this.now(),
        });
        this._assertExecutionAllowed(before, 'resume.denied');
        this.waitService.resolve({
          waitId,
          resolution: 'denied',
          resolvedBy,
        });
        return ticketFor(before, {
          decision: 'denied',
          runId,
          deniedResult: {
            status: 'denied',
            code: 'APPROVAL_DENIED',
            message: '用户拒绝审批，原始写调用不得执行。',
          },
        });
      });
    } catch (error) {
      if (error?.code === 'WAIT_NOT_PENDING'
        || error?.code === 'RESUME_ALREADY_RESOLVED') {
        fail('RESUME_ALREADY_RESOLVED', 'Wait 已被其他恢复请求结算。', {
          waitId,
        });
      }
      throw error;
    }
  }

  _assertExecutionAllowed(wait, action) {
    if (!this.executionControl) return;
    this.executionControl.assertExecutionAllowed({
      generation: Number(wait.controlGeneration ?? 0),
      action,
    });
  }
}

export function createAgentRunResumeService(options) {
  return new AgentRunResumeService(options);
}
