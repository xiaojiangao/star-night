function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function makeRef(sourceType, sourceRef) {
  const type = String(sourceType ?? 'evidence');
  const ref = String(sourceRef ?? '');
  if (!ref) return null;
  if (/^[a-z_]+:/.test(ref)) return ref;
  return `${type}:${ref}`;
}

function add(map, sourceType, sourceRef, sourceHash = null, metadata = {}) {
  const ref = makeRef(sourceType, sourceRef);
  if (!ref) return;
  if (!map.has(ref)) {
    map.set(ref, { sourceType, sourceRef: String(sourceRef), sourceHash, metadata });
  } else if (sourceHash || (metadata && Object.keys(metadata).length)) {
    const existing = map.get(ref);
    map.set(ref, {
      ...existing,
      // Once an Episode snapshot captured a hash, later DB projections must
      // not silently replace that immutable evidence identity.
      sourceHash: existing.sourceHash ?? sourceHash ?? null,
      metadata: { ...(existing.metadata ?? {}), ...(metadata ?? {}) },
    });
  }
  if (sourceType === 'acceptance') {
    const alias = makeRef('task_acceptance', sourceRef);
    if (alias && !map.has(alias)) {
      map.set(alias, { sourceType: 'acceptance', sourceRef: String(sourceRef), sourceHash, metadata });
    }
  }
  if (sourceType === 'edit_transaction') {
    const alias = makeRef('transaction', sourceRef);
    if (alias && !map.has(alias)) {
      map.set(alias, { sourceType: 'edit_transaction', sourceRef: String(sourceRef), sourceHash, metadata });
    }
  }
}

/**
 * Eligible evidence for an Episode: immutable snapshot entries plus late
 * DB-backed evidence (acceptance/verification/usage) tied to the same Run.
 */
export function episodeEvidenceMap(db, projectId, episodeRow) {
  const map = new Map();
  const snapshot = parseJson(episodeRow.snapshot_json, {}) ?? {};
  const agentRunId = episodeRow.agent_run_id ?? snapshot.run?.id ?? null;
  if (agentRunId) add(map, 'agent_run', agentRunId, episodeRow.snapshot_hash ?? null);
  for (const row of snapshot.toolCalls ?? []) {
    add(map, 'tool_call', row.id, row.resultHash ?? null);
  }
  for (const row of snapshot.observations ?? []) {
    add(map, 'observation', row.id, row.contentHash ?? null);
  }
  for (const row of snapshot.acceptances ?? []) {
    add(map, 'acceptance', row.id);
  }
  for (const row of snapshot.experienceUsages ?? []) {
    add(map, 'experience_usage', row.id);
  }
  for (const row of snapshot.agentToolRuns ?? []) {
    add(map, 'agent_tool_run', row.id, row.resultHash ?? null);
  }
  for (const row of snapshot.editTransactions ?? []) {
    add(map, 'edit_transaction', row.id);
  }
  for (const row of snapshot.editVerifications ?? []) {
    add(map, 'edit_verification', row.id);
  }
  for (const row of snapshot.reviewAcceptances ?? []) {
    add(map, 'review_acceptance', row.id);
  }
  for (const row of snapshot.saveReceipts ?? []) {
    add(map, 'save_receipt', row.id);
  }
  for (const ref of snapshot.evidenceRefs ?? []) {
    if (typeof ref !== 'string') continue;
    if (map.has(ref)) continue;
    const at = ref.indexOf(':');
    const sourceType = at > 0 ? ref.slice(0, at) : 'evidence';
    const sourceRef = at > 0 ? ref.slice(at + 1) : ref;
    add(map, sourceType, sourceRef);
  }
  if (agentRunId) {
    const workflowId = db.prepare(`
      SELECT workflow_id FROM agent_runs
      WHERE id = ? AND project_id = ?
    `).get(agentRunId, projectId)?.workflow_id ?? null;
    if (workflowId) {
      const settlement = db.prepare(`
        SELECT id, outcome, learning_ready, positive_learning_ready, package_hash, package_json
        FROM workflow_settlements
        WHERE project_id = ? AND workflow_id = ?
        ORDER BY version DESC LIMIT 1
      `).get(projectId, workflowId);
      const workflowPackage = parseJson(settlement?.package_json, {}) ?? {};
      const verificationRef = `work_verification:${agentRunId}`;
      const packageContainsVerification = (workflowPackage.evidenceRefs ?? []).some((item) => (
        (typeof item === 'string' ? item : item?.sourceRef) === verificationRef
      ));
      // A run ID alone is not a verification receipt. Expose this evidence
      // only when a successful, learning-ready Root Workflow settlement
      // explicitly includes the corresponding verification reference.
      if (settlement
        && settlement.outcome === 'success'
        && settlement.learning_ready === 1
        && settlement.positive_learning_ready === 1
        && packageContainsVerification) {
        add(map, 'work_verification', agentRunId, settlement.package_hash ?? null, {
          settlementId: settlement.id,
          workflowId,
          outcome: settlement.outcome,
          learningReady: true,
          positiveLearningReady: true,
        });
      }
    }
  }

  if (agentRunId) {
    for (const row of db.prepare(`
      SELECT id, result_hash FROM tool_calls
      WHERE project_id = ? AND run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'tool_call', row.id, row.result_hash ?? null);
    }
    for (const row of db.prepare(`
      SELECT id, content_hash FROM agent_tool_observations
      WHERE project_id = ? AND agent_run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'observation', row.id, row.content_hash ?? null);
    }
    for (const row of db.prepare(`
      SELECT id FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'acceptance', row.id);
    }
    for (const row of db.prepare(`
      SELECT id FROM experience_usages
      WHERE project_id = ? AND agent_run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'experience_usage', row.id);
    }
    for (const row of db.prepare(`
      SELECT id, result_json FROM agent_tool_runs
      WHERE project_id = ? AND agent_run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'agent_tool_run', row.id);
    }
    const transactions = db.prepare(`
      SELECT DISTINCT et.id FROM edit_transactions et
      JOIN tool_calls tc
        ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
      WHERE tc.project_id = ? AND tc.run_id = ?
    `).all(projectId, agentRunId);
    for (const transaction of transactions) {
      add(map, 'edit_transaction', transaction.id);
      for (const row of db.prepare(`
        SELECT id FROM edit_verifications WHERE transaction_id = ?
      `).all(transaction.id)) {
        add(map, 'edit_verification', row.id);
      }
      for (const row of db.prepare(`
        SELECT id FROM document_save_receipts WHERE transaction_id = ?
      `).all(transaction.id)) {
        add(map, 'save_receipt', row.id);
      }
    }
    for (const row of db.prepare(`
      SELECT DISTINCT era.id FROM edit_review_acceptances era
      JOIN edit_proposals ep ON ep.id = era.proposal_id
      JOIN edit_transactions et ON et.proposal_id = ep.id
      JOIN tool_calls tc
        ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
      WHERE tc.project_id = ? AND tc.run_id = ?
    `).all(projectId, agentRunId)) {
      add(map, 'review_acceptance', row.id);
    }
  }
  return map;
}

export function episodeEvidenceRefs(db, projectId, episodeRow) {
  return [...episodeEvidenceMap(db, projectId, episodeRow).keys()];
}
