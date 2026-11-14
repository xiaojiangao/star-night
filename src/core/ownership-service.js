import { createHash, randomBytes, randomUUID } from 'node:crypto';

export class OwnershipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OwnershipError';
    this.code = code;
  }
}

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

function leaseRow(row) {
  if (!row) return null;
  return {
    projectId: row.project_id,
    ownerDeviceId: row.owner_device_id,
    fencingToken: row.fencing_token,
    status: row.status,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

/**
 * M0-B ownership ticket skeleton. A project has one active owner at a time.
 * Transfer is explicit: source freezes, creates a ticket, target accepts, and
 * the fencing token increments so the source's old token is rejected.
 */
export class OwnershipService {
  constructor({ db, projectId }) {
    if (!db) throw new Error('OwnershipService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
  }

  current() {
    return leaseRow(this.db.prepare(
      'SELECT * FROM ownership_leases WHERE project_id = ?',
    ).get(this.projectId));
  }

  acquire({ deviceId, ttlMs = 60_000 } = {}) {
    if (!deviceId) throw new OwnershipError('DEVICE_REQUIRED', '需要 deviceId。');
    const now = Date.now();
    const current = this.current();
    const active = current
      && current.status === 'active'
      && current.expiresAt > now;

    if (active && current.ownerDeviceId !== deviceId) {
      throw new OwnershipError(
        'OWNERSHIP_LOCKED',
        `项目由 ${current.ownerDeviceId} 持有所有权（fencing ${current.fencingToken}）。`,
      );
    }
    if (current?.status === 'frozen') {
      throw new OwnershipError('FROZEN', '所有权已冻结；交接 ticket 未解决前不能重新接管。');
    }

    const token = active ? current.fencingToken : (current?.fencingToken ?? 0) + 1;
    this.db.prepare(`
      INSERT INTO ownership_leases
        (project_id, owner_device_id, fencing_token, status, expires_at, updated_at)
      VALUES (?, ?, ?, 'active', ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        owner_device_id = excluded.owner_device_id,
        fencing_token = excluded.fencing_token,
        status = 'active',
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
    `).run(this.projectId, deviceId, token, now + ttlMs, now);
    this._event('acquire', deviceId, token);
    return this.current();
  }

  renew({ deviceId, token, ttlMs = 60_000 } = {}) {
    this._assertFencing({ deviceId, token, allowFrozen: false });
    const now = Date.now();
    this.db.prepare(`
      UPDATE ownership_leases SET expires_at = ?, updated_at = ?
      WHERE project_id = ? AND owner_device_id = ? AND fencing_token = ?
    `).run(now + ttlMs, now, this.projectId, deviceId, token);
    this._event('renew', deviceId, token);
    return this.current();
  }

  freeze({ deviceId, token } = {}) {
    this._assertFencing({ deviceId, token, allowFrozen: false });
    this.db.prepare(`
      UPDATE ownership_leases SET status = 'frozen', updated_at = ?
      WHERE project_id = ? AND owner_device_id = ? AND fencing_token = ?
    `).run(Date.now(), this.projectId, deviceId, token);
    this._event('freeze', deviceId, token);
    return this.current();
  }

  release({ deviceId, token } = {}) {
    this._assertFencing({ deviceId, token, allowFrozen: true });
    this.db.prepare(`
      UPDATE ownership_leases SET status = 'released', updated_at = ?
      WHERE project_id = ? AND owner_device_id = ? AND fencing_token = ?
    `).run(Date.now(), this.projectId, deviceId, token);
    this._event('release', deviceId, token);
    return this.current();
  }

  createTicket({
    sourceDeviceId,
    targetDeviceId,
    token,
    ttlMs = 5 * 60_000,
  } = {}) {
    if (!sourceDeviceId || !targetDeviceId) {
      throw new OwnershipError('DEVICE_REQUIRED', '需要 source/target deviceId。');
    }
    const lease = this._assertFencing({
      deviceId: sourceDeviceId,
      token,
      allowFrozen: true,
      requireFrozen: true,
    });
    const ticketToken = randomBytes(24).toString('hex');
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO transfer_tickets
        (id, project_id, source_device_id, target_device_id, status,
         ticket_hash, fencing_token, created_at, expires_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      sourceDeviceId,
      targetDeviceId,
      hash(ticketToken),
      lease.fencingToken,
      now,
      now + ttlMs,
    );
    this._event('ticket_created', sourceDeviceId, lease.fencingToken, id);
    return { id, token: ticketToken, expiresAt: now + ttlMs };
  }

  acceptTicket({ ticketId, targetDeviceId, token } = {}) {
    const ticket = this._ticket(ticketId);
    if (ticket.status === 'accepted' && ticket.target_device_id === targetDeviceId) {
      return { ticket: ticketView(ticket), lease: this.current(), idempotent: true };
    }
    this._assertTicket(ticket, targetDeviceId, token, 'pending');
    if (ticket.expires_at <= Date.now()) {
      this.db.prepare("UPDATE transfer_tickets SET status = 'expired' WHERE id = ?").run(ticketId);
      throw new OwnershipError('TICKET_EXPIRED', '交接 ticket 已过期。');
    }

    const lease = this.current();
    if (!lease || lease.ownerDeviceId !== ticket.source_device_id) {
      throw new OwnershipError('OWNERSHIP_MISMATCH', '源设备已不再持有所有权。');
    }
    if (lease.fencingToken !== ticket.fencing_token) {
      throw new OwnershipError('FENCING_MISMATCH', 'ticket 的 fencing token 已失效。');
    }

    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`
        UPDATE ownership_leases
        SET owner_device_id = ?, fencing_token = fencing_token + 1,
            status = 'active', updated_at = ?
        WHERE project_id = ?
      `).run(targetDeviceId, now, this.projectId);
      this.db.prepare(`
        UPDATE transfer_tickets SET status = 'accepted', accepted_at = ? WHERE id = ?
      `).run(now, ticketId);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    this._event('transfer_accepted', targetDeviceId, lease.fencingToken + 1, ticketId);
    return {
      ticket: ticketView(this._ticket(ticketId)),
      lease: this.current(),
      idempotent: false,
    };
  }

  /** Source side of an offline handoff: freeze, then mint a target ticket. */
  prepareHandoff({
    deviceId,
    token,
    targetDeviceId,
    ttlMs = 10 * 60_000,
  } = {}) {
    const inFlight = this.db.prepare(`
      SELECT COUNT(*) AS count FROM tool_calls
      WHERE project_id = ? AND status = 'executing'
    `).get(this.projectId).count;
    if (inFlight > 0) {
      throw new OwnershipError(
        'TOOL_IN_FLIGHT',
        `有 ${inFlight} 个工具正在执行，完成或取消后才能安全交接。`,
      );
    }
    this.freeze({ deviceId, token });
    const ticket = this.createTicket({
      sourceDeviceId: deviceId,
      targetDeviceId,
      token,
      ttlMs,
    });
    return {
      sourceDeviceId: deviceId,
      targetDeviceId,
      ticketId: ticket.id,
      ticketToken: ticket.token,
      fencingToken: this.current().fencingToken,
      expiresAt: ticket.expiresAt,
    };
  }

  /**
   * Target side: recreate the source lease/ticket in this database, then
   * accept. The source database stays frozen until the handoff is resolved.
   */
  acceptHandoff({ handoff, deviceId } = {}) {
    if (!handoff?.ticketId || !handoff?.ticketToken) {
      throw new OwnershipError('HANDOFF_INVALID', '交接包缺少 ticket。');
    }
    if (handoff.targetDeviceId !== deviceId) {
      throw new OwnershipError('TICKET_TARGET', '这个交接包不是给当前设备的。');
    }
    const revoked = this.db.prepare(`
      SELECT status FROM sync_devices WHERE project_id = ? AND device_id = ?
    `).get(this.projectId, deviceId);
    if (revoked?.status === 'revoked') {
      throw new OwnershipError('DEVICE_REVOKED', '目标设备已被吊销，不能接受交接。');
    }
    const existing = this.db.prepare(
      'SELECT * FROM transfer_tickets WHERE id = ? AND project_id = ?',
    ).get(handoff.ticketId, this.projectId);
    if (existing?.status === 'accepted' && existing.target_device_id === deviceId) {
      return { ticket: ticketView(existing), lease: this.current(), idempotent: true };
    }
    this.importHandoff(handoff);
    return this.acceptTicket({
      ticketId: handoff.ticketId,
      targetDeviceId: deviceId,
      token: handoff.ticketToken,
    });
  }

  importHandoff(handoff) {
    const now = Date.now();
    const current = this.current();
    if (
      current
      && current.status === 'active'
      && current.expiresAt > now
      && current.ownerDeviceId !== handoff.sourceDeviceId
    ) {
      throw new OwnershipError('OWNERSHIP_LOCKED', '当前数据库已有其他活跃所有者。');
    }
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`
        INSERT INTO ownership_leases
          (project_id, owner_device_id, fencing_token, status, expires_at, updated_at)
        VALUES (?, ?, ?, 'frozen', ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          owner_device_id = excluded.owner_device_id,
          fencing_token = excluded.fencing_token,
          status = 'frozen',
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at
      `).run(
        this.projectId,
        handoff.sourceDeviceId,
        handoff.fencingToken,
        handoff.expiresAt ?? now + 10 * 60_000,
        now,
      );
      this.db.prepare(`
        INSERT OR IGNORE INTO transfer_tickets
          (id, project_id, source_device_id, target_device_id, status,
           ticket_hash, fencing_token, created_at, expires_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `).run(
        handoff.ticketId,
        this.projectId,
        handoff.sourceDeviceId,
        handoff.targetDeviceId,
        hash(handoff.ticketToken),
        handoff.fencingToken,
        now,
        handoff.expiresAt ?? now + 10 * 60_000,
      );
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
    this._event('handoff_imported', handoff.sourceDeviceId, handoff.fencingToken, handoff.ticketId);
    return this._ticket(handoff.ticketId);
  }

  tickets(limit = 20) {
    return this.db.prepare(`
      SELECT * FROM transfer_tickets WHERE project_id = ?
      ORDER BY created_at DESC LIMIT ?
    `).all(this.projectId, limit).map(ticketView);
  }

  rejectTicket({ ticketId, targetDeviceId, token } = {}) {
    const ticket = this._ticket(ticketId);
    this._assertTicket(ticket, targetDeviceId, token, 'pending');
    this.db.prepare(`
      UPDATE transfer_tickets SET status = 'rejected', released_at = ? WHERE id = ?
    `).run(Date.now(), ticketId);
    this.db.prepare(`
      UPDATE ownership_leases
      SET status = 'active', updated_at = ?
      WHERE project_id = ? AND owner_device_id = ? AND status = 'frozen'
    `).run(Date.now(), this.projectId, ticket.source_device_id);
    this._event('ticket_rejected', targetDeviceId, ticket.fencing_token, ticketId);
    return { ticket: ticketView(this._ticket(ticketId)), lease: this.current() };
  }

  assertFencing({ deviceId, token } = {}) {
    this._assertFencing({ deviceId, token, allowFrozen: false });
    return true;
  }

  events(limit = 50) {
    return this.db.prepare(`
      SELECT * FROM ownership_events WHERE project_id = ? ORDER BY id ASC LIMIT ?
    `).all(this.projectId, limit);
  }

  _assertFencing({
    deviceId,
    token,
    allowFrozen = false,
    requireFrozen = false,
  }) {
    const lease = this.current();
    if (!lease) throw new OwnershipError('NO_OWNERSHIP', '项目还没有所有权记录。');
    if (lease.ownerDeviceId !== deviceId) {
      throw new OwnershipError('OWNER_MISMATCH', '当前设备不是所有者。');
    }
    if (Number(lease.fencingToken) !== Number(token)) {
      throw new OwnershipError('FENCING_MISMATCH', 'fencing token 已失效。');
    }
    if (lease.expiresAt <= Date.now()) {
      throw new OwnershipError('LEASE_EXPIRED', '所有权租约已过期。');
    }
    if (requireFrozen && lease.status !== 'frozen') {
      throw new OwnershipError('NOT_FROZEN', '交接前必须先冻结所有权。');
    }
    if (!allowFrozen && lease.status === 'frozen') {
      throw new OwnershipError('FROZEN', '所有权已冻结，不能继续写入。');
    }
    if (lease.status === 'released') {
      throw new OwnershipError('RELEASED', '所有权已释放。');
    }
    return lease;
  }

  _ticket(id) {
    const row = this.db.prepare(
      'SELECT * FROM transfer_tickets WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (!row) throw new OwnershipError('TICKET_NOT_FOUND', '找不到交接 ticket。');
    return row;
  }

  _assertTicket(ticket, targetDeviceId, token, expectedStatus) {
    if (ticket.target_device_id !== targetDeviceId) {
      throw new OwnershipError('TICKET_TARGET', 'ticket 不属于目标设备。');
    }
    if (ticket.status !== expectedStatus) {
      throw new OwnershipError('TICKET_STATE', `ticket 状态是 ${ticket.status}。`);
    }
    if (ticket.ticket_hash !== hash(String(token ?? ''))) {
      throw new OwnershipError('TICKET_TOKEN', 'ticket 令牌不匹配。');
    }
  }

  _event(action, deviceId = null, fencingToken = null, detail = null) {
    this.db.prepare(`
      INSERT INTO ownership_events
        (project_id, action, device_id, fencing_token, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(this.projectId, action, deviceId, fencingToken, detail, Date.now());
  }
}

function ticketView(row) {
  return {
    id: row.id,
    sourceDeviceId: row.source_device_id,
    targetDeviceId: row.target_device_id,
    status: row.status,
    fencingToken: row.fencing_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
  };
}
