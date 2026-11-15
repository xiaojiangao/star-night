/**
 * C1 transaction ownership contract.
 *
 * A service may be called standalone, in which case it owns BEGIN/COMMIT. It
 * may also be called from an outer transaction on the same DatabaseSync; in
 * that case it must join and leave commit/rollback to the outer owner.
 *
 * Do not call BEGIN on a second connection to "nest" transactions. Independent
 * connections are separate transactions and are intentionally used only for
 * concurrency tests.
 */
export function isInTransaction(db) {
  return Boolean(db && db.isTransaction === true);
}

export function runInTransaction(db, fn, { mode = 'IMMEDIATE' } = {}) {
  if (!db) throw new Error('事务需要数据库连接。');
  if (!['DEFERRED', 'IMMEDIATE', 'EXCLUSIVE'].includes(mode)) {
    throw new Error(`不支持的事务模式：${mode}`);
  }
  if (isInTransaction(db)) {
    // The caller is the transaction owner. The service must not commit or
    // rollback the caller's work.
    return fn();
  }
  db.exec(`BEGIN ${mode}`);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
}
