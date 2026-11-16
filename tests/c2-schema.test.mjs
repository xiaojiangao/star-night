import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { SCHEMA_VERSION, closeProject, openProject } from '../src/core/db.js';

const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c2-schema-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'a.txt'), 'alpha\n');
  return { root, project: openProject(root) };
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function insertTransaction(db, { id, status }) {
  db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at)
    VALUES (?, 'proposal', 'document', 'session', 'version',
      'base-hash', '[]', 'working-hash', 'edit-transactions/x/working.bin', ?, ?)
  `).run(id, status, Date.now());
}

function receipt(db, {
  id = randomUUID(),
  transactionId = null,
  status = 'saved',
} = {}) {
  db.prepare(`
    INSERT INTO document_save_receipts
      (id, session_id, document_id, version_id, content_hash, bytes, status, created_at, transaction_id)
    VALUES (?, 'session', 'document', 'version', 'hash', 1, ?, ?, ?)
  `).run(id, status, Date.now(), transactionId);
}

test('C2.1：Schema 35 字段、索引、触发器与重复迁移保护', () => {
  const { root, project } = setup();
  try {
    // Later migrations may exist; migration 35 must be part of the chain.
    assert.ok(SCHEMA_VERSION >= 35);
    assert.ok(project.db.prepare(
      'SELECT 1 FROM schema_migrations WHERE version = 35',
    ).get());
    const transactionColumns = columns(project.db, 'edit_transactions');
    for (const column of [
      'apply_approval_id', 'save_approval_id',
      'apply_tool_call_id', 'save_tool_call_id',
      'target_path', 'save_intent_created_at',
    ]) {
      assert.ok(transactionColumns.includes(column), `edit_transactions 缺少 ${column}`);
    }
    assert.ok(columns(project.db, 'document_save_receipts').includes('transaction_id'));
    const objects = project.db.prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('index','trigger')",
    ).all().map((row) => row.name);
    assert.ok(objects.includes('idx_save_receipt_transaction_success'));
    assert.ok(objects.includes('edit_transactions_status_insert'));
    assert.ok(objects.includes('edit_transactions_status_update'));
    assert.equal(
      project.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 35').get().count,
      1,
    );
  } finally {
    closeProject(project);
  }

  const reopened = openProject(root);
  try {
    assert.equal(
      reopened.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 35').get().count,
      1,
    );
  } finally {
    closeProject(reopened);
  }
});

test('C2.1：历史 Receipt NULL 兼容，成功 Receipt 唯一，失败 Receipt 可多条', () => {
  const { project } = setup();
  try {
    receipt(project.db);
    receipt(project.db);
    assert.equal(
      project.db.prepare("SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id IS NULL AND status = 'saved'").get().count,
      2,
    );

    receipt(project.db, { transactionId: 'tx-1', status: 'saved' });
    assert.throws(
      () => receipt(project.db, { transactionId: 'tx-1', status: 'saved' }),
      /UNIQUE|constraint/i,
    );
    receipt(project.db, { transactionId: 'tx-1', status: 'failed' });
    receipt(project.db, { transactionId: 'tx-1', status: 'failed' });
    assert.equal(
      project.db.prepare("SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = 'tx-1' AND status = 'failed'").get().count,
      2,
    );
    receipt(project.db, { transactionId: 'tx-2', status: 'saved' });
  } finally {
    closeProject(project);
  }
});

test('C2.1：EditTransaction 状态约束与转换矩阵', () => {
  const { project } = setup();
  try {
    const id = randomUUID();
    insertTransaction(project.db, { id, status: 'preparing' });
    assert.throws(
      () => project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(id),
      /invalid edit_transaction status transition/,
    );
    assert.equal(
      project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?').get(id).status,
      'preparing',
    );
    project.db.prepare("UPDATE edit_transactions SET status = 'applied' WHERE id = ?").run(id);
    project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(id);
    project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(id);
    project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(id);
    assert.throws(
      () => project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(id),
      /invalid edit_transaction status transition/,
    );
    assert.throws(
      () => insertTransaction(project.db, { id: randomUUID(), status: 'saved' }),
      /invalid edit_transaction initial status/,
    );
    assert.throws(
      () => insertTransaction(project.db, { id: randomUUID(), status: 'nonsense' }),
      /invalid edit_transaction initial status/,
    );
  } finally {
    closeProject(project);
  }
});

test('C2.1：模拟旧库升级 34 → 35，补齐字段、索引和触发器', () => {
  const { root, project } = setup();
  const dbPath = project.dbPath;
  closeProject(project);

  const old = new DatabaseSync(dbPath);
  old.exec(`
    DROP INDEX IF EXISTS idx_save_receipt_transaction_success;
    DROP TRIGGER IF EXISTS edit_transactions_status_insert;
    DROP TRIGGER IF EXISTS edit_transactions_status_update;
    DELETE FROM schema_migrations WHERE version = 35;
  `);
  for (const column of ['apply_tool_call_id', 'save_tool_call_id', 'target_path', 'save_intent_created_at']) {
    old.exec(`ALTER TABLE edit_transactions DROP COLUMN ${column}`);
  }
  old.exec('ALTER TABLE document_save_receipts DROP COLUMN transaction_id');
  old.close();

  const upgraded = openProject(root);
  try {
    assert.ok(SCHEMA_VERSION >= 35);
    assert.ok(upgraded.db.prepare(
      'SELECT 1 FROM schema_migrations WHERE version = 35',
    ).get());
    assert.ok(columns(upgraded.db, 'edit_transactions').includes('target_path'));
    assert.ok(columns(upgraded.db, 'document_save_receipts').includes('transaction_id'));
    const objects = upgraded.db.prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('index','trigger')",
    ).all().map((row) => row.name);
    assert.ok(objects.includes('idx_save_receipt_transaction_success'));
    assert.ok(objects.includes('edit_transactions_status_insert'));
    assert.ok(objects.includes('edit_transactions_status_update'));
  } finally {
    closeProject(upgraded);
  }
});
