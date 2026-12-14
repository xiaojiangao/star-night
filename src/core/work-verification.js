/**
 * P0: task-level Work Verification for the tool path.
 *
 * The tool loop's `succeeded` means "the model produced a final answer and no
 * tool failed". It does not mean the task succeeded. This module re-reads the
 * durable evidence (tool calls, edit transactions, verification records, save
 * receipts and post-run acceptance) and produces an explicit status/outcome.
 */

const FAILED_TRANSACTION_STATUSES = new Set([
  'failed', 'verify_failed', 'save_failed', 'recovery_required',
]);
const BUSINESS_FAILURE = /RESULT_(?:VERIFICATION|RECOVERY|UNKNOWN)|BUSINESS_VERIFICATION/i;

function check(name, ok, detail, evidenceRefs = []) {
  return { name, ok: Boolean(ok), detail, evidenceRefs };
}

function result(status, outcome, checks, evidenceRefs, now) {
  return {
    status,
    outcome,
    checks,
    evidenceRefs: [...new Set(evidenceRefs)],
    verifiedAt: now(),
  };
}

function latestVerification(db, transactionId) {
  return db.prepare(`
    SELECT * FROM edit_verifications
    WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(transactionId) ?? null;
}

function latestSaveReceipt(db, transactionId) {
  return db.prepare(`
    SELECT * FROM document_save_receipts
    WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(transactionId) ?? null;
}

function latestAcceptance(db, projectId, agentRunId) {
  return db.prepare(`
    SELECT * FROM agent_run_acceptances
    WHERE project_id = ? AND agent_run_id = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(projectId, agentRunId) ?? null;
}

function transactionsForRun(db, projectId, agentRunId) {
  return db.prepare(`
    SELECT DISTINCT et.* FROM edit_transactions et
    JOIN tool_calls tc
      ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
    WHERE tc.project_id = ? AND tc.run_id = ?
  `).all(projectId, agentRunId);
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

/**
 * @returns {{status:string,outcome:string,checks:Array,evidenceRefs:string[],verifiedAt:number}}
 */
export function verifyWork({
  db,
  projectId,
  agentRunId,
  loopStatus = 'failed',
  toolResults = [],
  now = Date.now,
} = {}) {
  if (!db) throw new Error('verifyWork 需要数据库连接。');
  if (!projectId) throw new Error('verifyWork 需要 projectId。');
  if (!agentRunId) throw new Error('verifyWork 需要 agentRunId。');
  const checks = [];
  const evidenceRefs = [`agent_run:${agentRunId}`];

  checks.push(check(
    'loop_status',
    loopStatus === 'succeeded' || loopStatus === 'partial',
    loopStatus,
    [`agent_run:${agentRunId}`],
  ));

  if (loopStatus === 'waiting_approval') {
    return result('blocked', 'blocked', checks, evidenceRefs, now);
  }
  if (loopStatus === 'cancelled') {
    return result('cancelled', 'cancelled', checks, evidenceRefs, now);
  }
  if (loopStatus === 'failed') {
    return result('failed', 'failed', checks, evidenceRefs, now);
  }

  const toolCalls = db.prepare(`
    SELECT id, tool, status, error FROM tool_calls
    WHERE project_id = ? AND run_id = ?
    ORDER BY created_at ASC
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

  // Tool results may carry verification status not persisted in tool_calls.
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

  const transactions = transactionsForRun(db, projectId, agentRunId);
  for (const transaction of transactions) {
    evidenceRefs.push(`transaction:${transaction.id}`);
  }
  const failedTransactions = transactions.filter(
    (transaction) => FAILED_TRANSACTION_STATUSES.has(transaction.status),
  );
  const savedTransactions = transactions.filter((transaction) => transaction.status === 'saved');
  const verifiedTransactions = transactions.filter(
    (transaction) => transaction.status === 'verified' || transaction.status === 'saved',
  );

  checks.push(check(
    'edit_transaction_status',
    failedTransactions.length === 0,
    failedTransactions.length
      ? `编辑事务失败：${failedTransactions.map((transaction) => `${transaction.id}:${transaction.status}`).join(', ')}`
      : transactions.length ? '编辑事务没有失败状态。' : '没有编辑事务。',
    failedTransactions.map((transaction) => `transaction:${transaction.id}`),
  ));

  const verificationFailures = [];
  for (const transaction of verifiedTransactions) {
    const record = latestVerification(db, transaction.id);
    if (!record || record.status !== 'verified') {
      verificationFailures.push({
        id: transaction.id,
        status: record?.status ?? 'missing',
      });
    } else {
      evidenceRefs.push(`edit_verification:${record.id}`);
    }
  }
  checks.push(check(
    'edit_verification_record',
    verificationFailures.length === 0,
    verificationFailures.length
      ? `缺少有效验证记录：${verificationFailures.map((item) => `${item.id}:${item.status}`).join(', ')}`
      : verifiedTransactions.length ? '独立验证记录已通过。' : '没有需要验证的编辑事务。',
    verificationFailures.map((item) => `transaction:${item.id}`),
  ));

  const receiptFailures = [];
  for (const transaction of savedTransactions) {
    const receipt = latestSaveReceipt(db, transaction.id);
    if (!receipt || receipt.status !== 'saved') {
      receiptFailures.push({ id: transaction.id, status: receipt?.status ?? 'missing' });
      continue;
    }
    if (receipt.content_hash && receipt.content_hash !== transaction.working_content_hash) {
      receiptFailures.push({ id: transaction.id, status: 'hash_mismatch' });
      continue;
    }
    evidenceRefs.push(`save_receipt:${receipt.id}`);
  }
  checks.push(check(
    'save_receipt',
    receiptFailures.length === 0,
    receiptFailures.length
      ? `保存回执不完整：${receiptFailures.map((item) => `${item.id}:${item.status}`).join(', ')}`
      : savedTransactions.length ? '保存回执与文件 hash 一致。' : '没有保存事务。',
    receiptFailures.map((item) => `transaction:${item.id}`),
  ));

  const reviewAcceptance = reviewAcceptanceForRun(db, projectId, agentRunId);
  if (reviewAcceptance) evidenceRefs.push(`review_acceptance:${reviewAcceptance.id}`);
  checks.push(check(
    'review_acceptance',
    Boolean(reviewAcceptance),
    reviewAcceptance
      ? 'Apply 前存在逐项接受记录（仅作参考，不等于任务验收）。'
      : '没有 Apply 前的逐项接受记录。',
    reviewAcceptance ? [`review_acceptance:${reviewAcceptance.id}`] : [],
  ));

  const acceptance = latestAcceptance(db, projectId, agentRunId);
  if (acceptance) evidenceRefs.push(`task_acceptance:${acceptance.id}`);
  checks.push(check(
    'task_acceptance',
    acceptance?.decision === 'accepted',
    acceptance
      ? `任务验收：${acceptance.decision}`
      : '没有任务完成后的用户验收。',
    acceptance ? [`task_acceptance:${acceptance.id}`] : [],
  ));

  if (businessFailures.length || failedTransactions.length || loopBusinessFailure) {
    return result('failed', 'failed', checks, evidenceRefs, now);
  }

  if (!transactions.length) {
    return result('unverified', 'unverified', checks, evidenceRefs, now);
  }

  const technicalVerified = savedTransactions.length > 0
    && verificationFailures.length === 0
    && receiptFailures.length === 0;

  if (technicalVerified && acceptance?.decision === 'accepted') {
    return result('verified', 'success', checks, evidenceRefs, now);
  }

  return result('partial', 'partial_success', checks, evidenceRefs, now);
}

export default verifyWork;
