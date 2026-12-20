/**
 * Coordinator-Worker Task Scheduler (Scenario 2, A2A 1.0 + Lease-inspired)
 *
 * Keeps StarNight as the single Coordinator dispatching subtasks to registered
 * `worker-node` entries while enforcing:
 *   - A2A 1.0 task lifecycle states (terminal states are immutable)
 *   - Data-locality-aware worker selection via `registry.query(...)`
 *   - Single-writer Lease per `resourceKey` to avoid conflicting concurrent writes
 *   - Heartbeat / lease expiry reclamation for crashed or disconnected workers
 */

import crypto from 'node:crypto';

export const TASK_STATES = Object.freeze({
  SUBMITTED: 'TASK_STATE_SUBMITTED',
  WORKING: 'TASK_STATE_WORKING',
  INPUT_REQUIRED: 'TASK_STATE_INPUT_REQUIRED',
  AUTH_REQUIRED: 'TASK_STATE_AUTH_REQUIRED',
  COMPLETED: 'TASK_STATE_COMPLETED',
  FAILED: 'TASK_STATE_FAILED',
  CANCELED: 'TASK_STATE_CANCELED',
  REJECTED: 'TASK_STATE_REJECTED',
});

export const TERMINAL_TASK_STATES = new Set([
  TASK_STATES.COMPLETED,
  TASK_STATES.FAILED,
  TASK_STATES.CANCELED,
  TASK_STATES.REJECTED,
]);

export class TaskCoordinator {
  /**
   * @param {object} options
   * @param {import('./registry-store.js').LocalRegistryStore} options.registry
   * @param {number} [options.defaultLeaseMs=60000]
   * @param {() => number} [options.now]
   */
  constructor({ registry, defaultLeaseMs = 60_000, now = () => Date.now() }) {
    if (!registry) throw new TypeError('TaskCoordinator requires a registry instance');
    this.registry = registry;
    this.defaultLeaseMs = defaultLeaseMs;
    this.now = now;
    /** @type {Map<string, object>} */
    this.tasks = new Map();
    /** @type {Map<string, { taskId: string, workerId: string, expiresAt: number }>} */
    this.leases = new Map();
  }

  /**
   * Submit a new task and optionally bind it to the best matching worker node.
   */
  submitTask({
    contextId = crypto.randomUUID(),
    kind = 'subtask',
    requiredTags = [],
    preferredDataKeys = [],
    resourceKey = null,
    idempotencyKey = null,
    payloadRef = null,
    leaseMs = this.defaultLeaseMs,
  } = {}) {
    if (idempotencyKey) {
      for (const existing of this.tasks.values()) {
        if (existing.idempotencyKey === idempotencyKey) {
          return { ok: true, deduplicated: true, task: { ...existing } };
        }
      }
    }

    const ts = this.now();
    this.reclaimExpiredLeases();

    if (resourceKey && this.leases.has(resourceKey)) {
      const held = this.leases.get(resourceKey);
      return {
        ok: false,
        reason: 'resource_lease_held',
        resourceKey,
        heldByTaskId: held.taskId,
        heldByWorkerId: held.workerId,
      };
    }

    const candidates = this.registry.query({
      kind: 'worker-node',
      status: 'online',
      tags: requiredTags,
      preferredDataKeys,
    });
    const assignedWorker = candidates[0] ?? null;

    const taskId = `task_${crypto.randomUUID()}`;
    const task = {
      taskId,
      contextId,
      kind,
      state: assignedWorker ? TASK_STATES.WORKING : TASK_STATES.SUBMITTED,
      assignedWorkerId: assignedWorker?.id ?? null,
      requiredTags: [...requiredTags],
      preferredDataKeys: [...preferredDataKeys],
      resourceKey,
      idempotencyKey,
      payloadRef,
      artifacts: [],
      error: null,
      leaseExpiresAt: assignedWorker ? ts + leaseMs : null,
      createdAt: ts,
      updatedAt: ts,
    };

    this.tasks.set(taskId, task);
    if (resourceKey && assignedWorker) {
      this.leases.set(resourceKey, {
        taskId,
        workerId: assignedWorker.id,
        expiresAt: ts + leaseMs,
      });
    }

    return { ok: true, deduplicated: false, task: { ...task } };
  }

  renewLease(taskId, workerId, leaseMs = this.defaultLeaseMs) {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, reason: 'task_not_found' };
    if (TERMINAL_TASK_STATES.has(task.state)) {
      return { ok: false, reason: 'task_terminal' };
    }
    if (task.assignedWorkerId !== workerId) {
      return { ok: false, reason: 'worker_mismatch' };
    }
    const expiresAt = this.now() + leaseMs;
    task.leaseExpiresAt = expiresAt;
    task.updatedAt = this.now();
    if (task.resourceKey) {
      this.leases.set(task.resourceKey, { taskId, workerId, expiresAt });
    }
    return { ok: true, leaseExpiresAt: expiresAt };
  }

  transition(taskId, nextState, { artifacts = [], error = null } = {}) {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, reason: 'task_not_found' };

    // A2A 1.0 rule: terminal tasks cannot reopen.
    if (TERMINAL_TASK_STATES.has(task.state)) {
      return { ok: false, reason: 'terminal_task_immutable', state: task.state };
    }

    task.state = nextState;
    task.updatedAt = this.now();
    if (artifacts.length) {
      task.artifacts.push(...artifacts);
    }
    if (error !== null) {
      task.error = error;
    }

    if (TERMINAL_TASK_STATES.has(nextState) && task.resourceKey) {
      const held = this.leases.get(task.resourceKey);
      if (held?.taskId === taskId) {
        this.leases.delete(task.resourceKey);
      }
      task.leaseExpiresAt = null;
    }

    return { ok: true, task: { ...task, artifacts: [...task.artifacts] } };
  }

  reclaimExpiredLeases() {
    const ts = this.now();
    const reclaimed = [];
    for (const [resourceKey, lease] of this.leases.entries()) {
      if (lease.expiresAt <= ts) {
        this.leases.delete(resourceKey);
        const task = this.tasks.get(lease.taskId);
        if (task && !TERMINAL_TASK_STATES.has(task.state)) {
          task.assignedWorkerId = null;
          task.leaseExpiresAt = null;
          task.state = TASK_STATES.SUBMITTED;
          task.updatedAt = ts;
          reclaimed.push({ taskId: task.taskId, resourceKey });
        }
      }
    }
    return reclaimed;
  }

  getTask(taskId) {
    const task = this.tasks.get(taskId);
    return task ? { ...task, artifacts: [...task.artifacts] } : null;
  }
}
