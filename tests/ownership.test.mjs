import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { OwnershipError, OwnershipService } from '../src/core/ownership-service.js';

function withProject(fn) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-ownership-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  try {
    return fn({ root, project });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const expectCode = (code) => (err) => err instanceof OwnershipError && err.code === code;

test('OWN-01/02/03：所有权 lease、冻结、ticket 交接与 fencing', () => {
  withProject(({ project }) => {
    const ownership = new OwnershipService({
      db: project.db,
      projectId: project.projectId,
    });

    const lease = ownership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });
    assert.equal(lease.ownerDeviceId, 'device-a');
    assert.equal(lease.fencingToken, 1);

    assert.throws(
      () => ownership.acquire({ deviceId: 'device-b' }),
      expectCode('OWNERSHIP_LOCKED'),
    );
    assert.throws(
      () => ownership.renew({ deviceId: 'device-a', token: 99 }),
      expectCode('FENCING_MISMATCH'),
    );
    ownership.renew({ deviceId: 'device-a', token: 1 });

    // 未冻结不能创建 ticket。
    assert.throws(
      () => ownership.createTicket({
        sourceDeviceId: 'device-a',
        targetDeviceId: 'device-b',
        token: 1,
      }),
      expectCode('NOT_FROZEN'),
    );

    ownership.freeze({ deviceId: 'device-a', token: 1 });
    // 冻结后源设备不能再写入。
    assert.throws(
      () => ownership.assertFencing({ deviceId: 'device-a', token: 1 }),
      expectCode('FROZEN'),
    );

    const ticket = ownership.createTicket({
      sourceDeviceId: 'device-a',
      targetDeviceId: 'device-b',
      token: 1,
    });
    assert.throws(
      () => ownership.acceptTicket({
        ticketId: ticket.id,
        targetDeviceId: 'device-b',
        token: 'wrong',
      }),
      expectCode('TICKET_TOKEN'),
    );

    const accepted = ownership.acceptTicket({
      ticketId: ticket.id,
      targetDeviceId: 'device-b',
      token: ticket.token,
    });
    assert.equal(accepted.lease.ownerDeviceId, 'device-b');
    assert.equal(accepted.lease.fencingToken, 2);

    // 旧设备与旧 token 均被拒绝。
    assert.throws(
      () => ownership.assertFencing({ deviceId: 'device-a', token: 1 }),
      expectCode('OWNER_MISMATCH'),
    );
    assert.throws(
      () => ownership.assertFencing({ deviceId: 'device-b', token: 1 }),
      expectCode('FENCING_MISMATCH'),
    );
    assert.equal(ownership.assertFencing({ deviceId: 'device-b', token: 2 }), true);

    // 重复 accept 幂等。
    const again = ownership.acceptTicket({
      ticketId: ticket.id,
      targetDeviceId: 'device-b',
      token: ticket.token,
    });
    assert.equal(again.idempotent, true);

    // 事件可追溯。
    const actions = ownership.events().map((event) => event.action);
    for (const action of ['acquire', 'freeze', 'ticket_created', 'transfer_accepted']) {
      assert.ok(actions.includes(action), `缺少事件 ${action}`);
    }
  });
});

test('OWN-02：ticket 过期与所有权释放', () => {
  withProject(({ project }) => {
    const ownership = new OwnershipService({
      db: project.db,
      projectId: project.projectId,
    });
    ownership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });
    ownership.freeze({ deviceId: 'device-a', token: 1 });
    const ticket = ownership.createTicket({
      sourceDeviceId: 'device-a',
      targetDeviceId: 'device-b',
      token: 1,
      ttlMs: 1,
    });
    project.db.prepare(
      'UPDATE transfer_tickets SET expires_at = ? WHERE id = ?',
    ).run(Date.now() - 1, ticket.id);
    assert.throws(
      () => ownership.acceptTicket({
        ticketId: ticket.id,
        targetDeviceId: 'device-b',
        token: ticket.token,
      }),
      expectCode('TICKET_EXPIRED'),
    );

    // 释放后另一个设备可以接管，fencing token 继续递增。
    ownership.release({ deviceId: 'device-a', token: 1 });
    const next = ownership.acquire({ deviceId: 'device-b', ttlMs: 60_000 });
    assert.equal(next.ownerDeviceId, 'device-b');
    assert.equal(next.fencingToken, 2);
  });
});
