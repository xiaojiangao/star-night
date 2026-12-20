/**
 * Peer-to-Peer Contract Negotiation Session (Scenario 1)
 *
 * Models two independent agents integrating their own systems WITHOUT
 * granting write access or memory sharing to the other party.
 *
 * Core loop:
 *   draft -> negotiating -> testing -> fixing_local -> retesting -> passed
 *   Any contract change while testing MUST re-freeze the SHA-256 digest.
 *   Exceeding `maxRounds` or flagging a contract conflict escalates to humans.
 */

import { createContractDigest } from './artifact-ref.js';

export const CONTRACT_STATES = Object.freeze({
  DRAFT: 'draft',
  NEGOTIATING: 'negotiating',
  TESTING: 'testing',
  FIXING_LOCAL: 'fixing_local',
  RETESTING: 'retesting',
  PASSED: 'passed',
  CONFLICT_ESCALATED: 'conflict_escalated',
});

const ALLOWED_ISSUE_CODES = new Set([
  'SCHEMA_MISMATCH',
  'MISSING_FIELD',
  'INVALID_TYPE',
  'HTTP_STATUS_MISMATCH',
  'ERROR_CODE_MISMATCH',
  'AUTH_FAILURE',
  'TIMEOUT',
  'CONTRACT_CONFLICT',
]);

/**
 * Validate and sanitize structured diagnostics received from a peer agent.
 * Rejects unknown fields and caps string lengths to reduce prompt-injection surface.
 */
export function sanitizeDiagnosticIssue(issue = {}) {
  const code = String(issue.code ?? '').trim();
  if (!ALLOWED_ISSUE_CODES.has(code)) {
    throw new TypeError(`Unsupported diagnostic issue code: ${code || '(empty)'}`);
  }
  const owner = issue.owner === 'peer' ? 'peer' : 'local';
  const clip = (val, max = 240) => (val === undefined || val === null ? null : String(val).slice(0, max));

  return Object.freeze({
    code,
    owner, // Who must modify their OWN repo (`local` or `peer`)
    endpoint: clip(issue.endpoint, 160),
    schemaPath: clip(issue.schemaPath, 160),
    expected: clip(issue.expected, 240),
    actual: clip(issue.actual, 240),
  });
}

export class ContractSessionManager {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    /** @type {Map<string, object>} */
    this.sessions = new Map();
  }

  createSession({ id, localSystem, peerAgentId, contractSchema, testCases = [], maxRounds = 5 }) {
    if (!id || !localSystem || !peerAgentId || !contractSchema) {
      throw new TypeError('createSession requires id, localSystem, peerAgentId, and contractSchema');
    }
    const digest = createContractDigest(contractSchema);
    const ts = this.now();
    const session = {
      id,
      localSystem,
      peerAgentId,
      contractSchema,
      contractDigest: digest,
      testCases: [...testCases],
      state: CONTRACT_STATES.DRAFT,
      round: 0,
      maxRounds,
      frozen: false,
      history: [],
      pendingIssues: [],
      escalationReason: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.sessions.set(id, session);
    return this._snapshot(session);
  }

  freezeContract(id, nextSchema = null) {
    const s = this._require(id);
    if (nextSchema !== null) {
      s.contractSchema = nextSchema;
      s.contractDigest = createContractDigest(nextSchema);
      s.round = 0;
      s.pendingIssues = [];
      s.escalationReason = null;
    }
    s.frozen = true;
    s.state = CONTRACT_STATES.TESTING;
    s.updatedAt = this.now();
    s.history.push({ ts: s.updatedAt, event: 'contract_frozen', digest: s.contractDigest });
    return this._snapshot(s);
  }

  proposeContractChange(id, newSchema) {
    const s = this._require(id);
    s.frozen = false;
    s.contractSchema = newSchema;
    s.contractDigest = createContractDigest(newSchema);
    s.state = CONTRACT_STATES.NEGOTIATING;
    s.updatedAt = this.now();
    s.history.push({ ts: s.updatedAt, event: 'contract_changed_unfrozen', digest: s.contractDigest });
    return this._snapshot(s);
  }

  recordTestResult(id, { contractDigest, passed, issues = [] }) {
    const s = this._require(id);
    if (!s.frozen) {
      return { ok: false, reason: 'contract_not_frozen' };
    }
    if (contractDigest !== s.contractDigest) {
      return { ok: false, reason: 'contract_digest_mismatch', expected: s.contractDigest, actual: contractDigest };
    }

    s.round += 1;
    s.updatedAt = this.now();

    if (passed) {
      s.state = CONTRACT_STATES.PASSED;
      s.pendingIssues = [];
      s.history.push({ ts: s.updatedAt, event: 'test_passed', round: s.round, digest: s.contractDigest });
      return { ok: true, session: this._snapshot(s) };
    }

    const sanitized = issues.map(sanitizeDiagnosticIssue);
    s.pendingIssues = sanitized;

    const hasContractConflict = sanitized.some((i) => i.code === 'CONTRACT_CONFLICT');
    if (hasContractConflict || s.round >= s.maxRounds) {
      s.state = CONTRACT_STATES.CONFLICT_ESCALATED;
      s.escalationReason = hasContractConflict ? 'contract_conflict' : 'max_rounds_exceeded';
      s.history.push({
        ts: s.updatedAt,
        event: 'escalated',
        round: s.round,
        reason: s.escalationReason,
        issueCount: sanitized.length,
      });
      return { ok: true, session: this._snapshot(s) };
    }

    s.state = CONTRACT_STATES.FIXING_LOCAL;
    s.history.push({
      ts: s.updatedAt,
      event: 'test_failed_awaiting_self_fix',
      round: s.round,
      issueCount: sanitized.length,
    });
    return { ok: true, session: this._snapshot(s) };
  }

  markSelfFixReady(id, { actor, patchRef = null }) {
    const s = this._require(id);
    if (s.state !== CONTRACT_STATES.FIXING_LOCAL) {
      return { ok: false, reason: 'invalid_state', state: s.state };
    }
    if (actor !== 'local' && actor !== 'peer') {
      return { ok: false, reason: 'invalid_actor' };
    }
    s.state = CONTRACT_STATES.RETESTING;
    s.updatedAt = this.now();
    s.history.push({ ts: s.updatedAt, event: 'self_fix_ready', actor, patchRef });
    return { ok: true, session: this._snapshot(s) };
  }

  get(id) {
    const s = this.sessions.get(id);
    return s ? this._snapshot(s) : null;
  }

  _require(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`ContractSession not found: ${id}`);
    return s;
  }

  _snapshot(s) {
    return {
      ...s,
      testCases: [...s.testCases],
      pendingIssues: [...s.pendingIssues],
      history: [...s.history],
    };
  }
}
