/**
 * P0: task-level Work Verification for the tool path.
 *
 * Technical verification and user acceptance are independent:
 * - verifyTechnicalWork() looks only at durable execution evidence.
 * - combineOutcome() composes loop status, technical verification and the
 *   latest user acceptance.
 * - verifyWork() is the compatibility orchestrator returning both parts.
 */

const FAILED_TRANSACTION_STATUSES = new Set([
  'failed', 'verify_failed', 'save_failed', 'recovery_required',
]);
const BUSINESS_FAILURE = /RESULT_(?:VERIFICATION|RECOVERY|UNKNOWN)|BUSINESS_VERIFICATION/i;

function check(name, ok, detail, evidenceRefs = []) {
  return { name, ok: Boolean(ok), detail, evidenceRefs };
}

function technicalResult(status, checks, evidenceRefs, transactions, now) {
  return {
    status,
    checks,
    evidenceRefs: [...new Set(evidenceRefs)],
    verifiedAt: now(),
    transactions,
  };
}

function latestVerification(db, transactionId) {
  return db.prepare(`
    SELECT * FROM edit_verifications
    WHERE transaction_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(transactionId) ?? null;
}

function latestSaveReceipt(db, transactionId) {
  return db.prepare(`
    SELECT * FROM document_save_receipts
    WHERE transaction_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(transactionId) ?? null;
}

function latestAcceptance(db, projectId, agentRunId) {
  return db.prepare(`
    SELECT * FROM agent_run_acceptances
    WHERE project_id = ? AND agent_run_id = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(projectId, agentRunId) ?? null;
}

function acceptanceView(row) {
  if (!row) return null;
  return {
    id: row.id,
    agentRunId: row.agent_run_id,
    agentToolRunId: row.agent_tool_run_id,
    decision: row.decision,
    reviewerIdentity: row.reviewer_identity,
    deviceId: row.device_id,
    note: row.note,
    evidenceRefs: row.evidence_refs ? JSON.parse(row.evidence_refs) : [],
    createdAt: row.created_at,
  };
}

function transactionsForRun(db, projectId, agentRunId) {
  const rows = db.prepare(`
    SELECT et.*, et.rowid AS _rowid FROM edit_transactions et
    JOIN tool_calls tc
      ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
    WHERE tc.project_id = ? AND tc.run_id = ?
    ORDER BY et.created_at ASC, et.rowid ASC
  `).all(projectId, agentRunId);
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()];
}

/**
 * Delivery transactions: one per document, keeping the latest transaction.
 * Earlier transactions for the same document are failed/abandoned attempts and
 * remain available as Episode evidence, but do not define the final delivery.
 */
function deliveryTransactionsForRun(db, projectId, agentRunId) {
  const all = transactionsForRun(db, projectId, agentRunId);
  const byDocument = new Map();
  for (const transaction of all) {
    const key = transaction.document_id || `transaction:${transaction.id}`;
    byDocument.set(key, transaction);
  }
  return [...byDocument.values()];
}

function reviewAcceptanceForRun(db, projectId, agentRunId) {
  return db.prepare(`
    SELECT DISTINCT era.* FROM edit_review_acceptances era
    JOIN edit_proposals ep ON ep.id = era.proposal_id
    JOIN edit_transactions et ON et.proposal_id = ep.id
    JOIN tool_calls tc
      ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
    WHERE tc.project_id = ? AND tc.run_id = ?
    ORDER BY era.created_at DESC LIMIT 1
  `).get(projectId, agentRunId) ?? null;
}

function evaluateTransaction(db, transaction) {
  const evidenceRefs = [`transaction:${transaction.id}`];
  const verification = latestVerification(db, transaction.id);
  const receipt = latestSaveReceipt(db, transaction.id);
  if (verification) evidenceRefs.push(`edit_verification:${verification.id}`);
  if (receipt) evidenceRefs.push(`save_receipt:${receipt.id}`);

  let outcome = 'ok';
  let reason = 'saved + verified + receipt';
  if (FAILED_TRANSACTION_STATUSES.has(transaction.status)) {
    outcome = 'failed';
    reason = `transaction_${transaction.status}`;
  } else if (transaction.status !== 'saved') {
    outcome = 'incomplete';
    reason = `transaction_${transaction.status}`;
  } else if (!verification) {
    outcome = 'incomplete';
    reason = 'verification_record_missing';
  } else if (verification.status !== 'verified') {
    outcome = 'failed';
    reason = `verification_${verification.status}`;
  } else if (!receipt) {
    outcome = 'incomplete';
    reason = 'save_receipt_missing';
  } else if (receipt.status !== 'saved') {
    outcome = 'failed';
    reason = `receipt_${receipt.status}`;
  } else if (receipt.content_hash && receipt.content_hash !== transaction.working_content_hash) {
    outcome = 'failed';
    reason = 'receipt_hash_mismatch';
  }

  return {
    id: transaction.id,
    documentId: transaction.document_id ?? null,
    proposalId: transaction.proposal_id ?? null,
    status: transaction.status,
    verificationStatus: verification?.status ?? null,
    receiptStatus: receipt?.status ?? null,
    ok: outcome === 'ok',
    outcome,
    reason,
    evidenceRefs,
  };
}

/**
 * Pure technical verification. It never reads user acceptance.
 */
export function verifyTechnicalWork({
  db,
  projectId,
  agentRunId,
  loopStatus = 'failed',
  toolResults = [],
  now = Date.now,
} = {}) {
  if (!db) throw new Error('verifyTechnicalWork 需要数据库连接。');
  if (!projectId) throw new Error('verifyTechnicalWork 需要 projectId。');
  if (!agentRunId) throw new Error('verifyTechnicalWork 需要 agentRunId。');
  const checks = [];
  const evidenceRefs = [`agent_run:${agentRunId}`];

  checks.push(check(
    'loop_status',
    loopStatus === 'succeeded' || loopStatus === 'partial',
    loopStatus,
    [`agent_run:${agentRunId}`],
  ));

  if (loopStatus === 'waiting_approval') {
    return technicalResult('blocked', checks, evidenceRefs, [], now);
  }
  if (loopStatus === 'cancelled') {
    return technicalResult('cancelled', checks, evidenceRefs, [], now);
  }
  if (loopStatus === 'failed') {
    return technicalResult('failed', checks, evidenceRefs, [], now);
  }

  const toolCalls = db.prepare(`
    SELECT id, tool, status, error FROM tool_calls
    WHERE project_id = ? AND run_id = ?
    ORDER BY created_at ASC, rowid ASC
  `).all(projectId, agentRunId);
  const businessFailures = toolCalls.filter(
    (call) => call.status === 'failed' && BUSINESS_FAILURE.test(String(call.error ?? '')),
  );
  const genericFailures = toolCalls.filter(
    (call) => call.status === 'failed' && !BUSINESS_FAILURE.test(String(call.error ?? '')),
  );
  for (const call of toolCalls) evidenceRefs.push(`tool_call:${call.id}`);
  checks.push(check(
    'tool_business_verification',
    businessFailures.length === 0,
    businessFailures.length
      ? `业务验证失败：${businessFailures.map((call) => call.tool).join(', ')}`
      : '没有业务验证失败。',
    businessFailures.map((call) => `tool_call:${call.id}`),
  ));
  checks.push(check(
    'tool_execution_failures',
    genericFailures.length === 0,
    genericFailures.length
      ? `工具失败：${genericFailures.map((call) => call.tool).join(', ')}`
      : '没有工具执行失败。',
    genericFailures.map((call) => `tool_call:${call.id}`),
  ));

  const loopBusinessFailure = toolResults.some((entry) => {
    const business = entry?.verification?.business;
    return business && !['not_applicable', 'passed', 'verified'].includes(business);
  });
  if (loopBusinessFailure) {
    checks.push(check(
      'loop_business_verification',
      false,
      '本轮工具结果包含未通过的业务验证。',
    ));
  }

  const transactions = deliveryTransactionsForRun(db, projectId, agentRunId);
  const evaluated = transactions.map((transaction) => evaluateTransaction(db, transaction));
  for (const item of evaluated) {
    for (const ref of item.evidenceRefs) evidenceRefs.push(ref);
  }
  const failed = evaluated.filter((item) => item.outcome === 'failed');
  const incomplete = evaluated.filter((item) => item.outcome === 'incomplete');
  const ok = evaluated.filter((item) => item.outcome === 'ok');

  const readOnlyContentTools = new Set([
    'csv.read',
    'table.read_range',
    'doc.read_sections',
    'ppt.read_slides',
  ]);
  const readOnlyTools = new Set([
    ...readOnlyContentTools,
    'workspace.list',
    'project.status',
  ]);
  const readOnlyDelivery = evaluated.length === 0
    && toolCalls.length > 0
    && toolCalls.some((call) => readOnlyContentTools.has(call.tool))
    && toolCalls.every((call) => (
      call.status === 'succeeded' && readOnlyTools.has(call.tool)
    ));

  checks.push(check(
    'edit_transactions',
    readOnlyDelivery || (evaluated.length > 0 && ok.length === evaluated.length),
    readOnlyDelivery
      ? '只读任务：无需创建编辑事务。'
      : evaluated.length === 0
        ? '没有可验证的编辑事务或受支持的只读交付证据。'
        : `交付事务：${ok.length}/${evaluated.length} 通过${incomplete.length ? `，${incomplete.length} 未完成` : ''}${failed.length ? `，${failed.length} 失败` : ''}`,
    evaluated.flatMap((item) => item.evidenceRefs),
  ));

  const reviewAcceptance = reviewAcceptanceForRun(db, projectId, agentRunId);
  if (reviewAcceptance) evidenceRefs.push(`review_acceptance:${reviewAcceptance.id}`);
  checks.push(check(
    'review_acceptance',
    readOnlyDelivery || Boolean(reviewAcceptance),
    readOnlyDelivery
      ? '只读任务：不涉及 Apply，无需 Apply 前审阅。'
      : reviewAcceptance
        ? 'Apply 前存在逐项接受记录（仅作参考，不等于任务验收）。'
        : '没有 Apply 前的逐项接受记录。',
    reviewAcceptance ? [`review_acceptance:${reviewAcceptance.id}`] : [],
  ));

  if (businessFailures.length || loopBusinessFailure || failed.length) {
    return technicalResult('failed', checks, evidenceRefs, evaluated, now);
  }
  if (!evaluated.length && !readOnlyDelivery) {
    return technicalResult('unverified', checks, evidenceRefs, evaluated, now);
  }
  if (incomplete.length) {
    return technicalResult('partial', checks, evidenceRefs, evaluated, now);
  }
  return technicalResult('verified', checks, evidenceRefs, evaluated, now);
}

/**
 * Compose the user-visible outcome from loop status, technical verification
 * and the latest user acceptance. Acceptance never overrides failed/unverified
 * technical evidence.
 */
export function combineOutcome({ loopStatus, technical, acceptance } = {}) {
  if (loopStatus === 'waiting_approval') return 'blocked';
  if (loopStatus === 'cancelled') return 'cancelled';
  if (loopStatus === 'failed') return 'failed';
  const technicalStatus = technical?.status;
  if (technicalStatus === 'failed') return 'failed';
  if (technicalStatus === 'blocked') return 'blocked';
  if (technicalStatus === 'cancelled') return 'cancelled';
  if (technicalStatus === 'unverified') return 'unverified';
  if (technicalStatus === 'verified') {
    return acceptance?.decision === 'accepted' ? 'success' : 'partial_success';
  }
  if (technicalStatus === 'partial') return 'partial_success';
  return 'failed';
}

/**
 * Compatibility orchestrator: technical + acceptance + outcome.
 */
export function verifyWork({
  db,
  projectId,
  agentRunId,
  loopStatus = 'failed',
  toolResults = [],
  now = Date.now,
} = {}) {
  const technical = verifyTechnicalWork({
    db,
    projectId,
    agentRunId,
    loopStatus,
    toolResults,
    now,
  });
  const acceptance = acceptanceView(latestAcceptance(db, projectId, agentRunId));
  const outcome = combineOutcome({ loopStatus, technical, acceptance });
  return {
    technical,
    acceptance,
    outcome,
    status: technical.status,
    checks: technical.checks,
    evidenceRefs: technical.evidenceRefs,
    verifiedAt: technical.verifiedAt,
  };
}

export default verifyWork;
