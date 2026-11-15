import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeProject, openProject } from '../src/core/db.js';
import {
  DocumentService,
  detectTextFormat,
  encodeText,
} from '../src/core/document-service.js';
import { startServer } from '../src/server.js';

const roots = [];

function tempProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-document-core-'));
  roots.push(root);
  mkdirSync(root, { recursive: true });
  return { root, project: openProject(root) };
}

function serviceFor(root, project, options = {}) {
  return new DocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
    ...options,
  });
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // Windows may keep a SQLite handle briefly.
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('text format detection preserves BOM, CRLF and final-newline facts', () => {
  const utf8bom = detectTextFormat(Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('a\r\nb\r\n', 'utf8'),
  ]));
  assert.equal(utf8bom.isText, true);
  assert.equal(utf8bom.encoding, 'utf8');
  assert.equal(utf8bom.bom, true);
  assert.equal(utf8bom.lineEnding, 'CRLF');
  assert.equal(utf8bom.finalNewline, true);
  assert.equal(utf8bom.text, 'a\r\nb\r\n');

  const lf = detectTextFormat(Buffer.from('a\nb', 'utf8'));
  assert.equal(lf.lineEnding, 'LF');
  assert.equal(lf.finalNewline, false);

  const mixed = detectTextFormat(Buffer.from('a\nb\r\n', 'utf8'));
  assert.equal(mixed.lineEnding, 'mixed');

  const binary = detectTextFormat(Buffer.from([0, 1, 2, 3]));
  assert.equal(binary.isText, false);
  assert.equal(binary.encoding, 'binary');

  const utf16 = detectTextFormat(Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('hi\n', 'utf16le'),
  ]));
  assert.equal(utf16.encoding, 'utf16le');
  assert.equal(utf16.text, 'hi\n');
});

test('encodeText round-trips BOM and UTF-16 formats', () => {
  const utf8 = encodeText('hello\r\n', { encoding: 'utf8', bom: true, lineEnding: 'CRLF' });
  assert.deepEqual([...utf8.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(utf8.subarray(3).toString('utf8'), 'hello\r\n');

  const utf16 = encodeText('hi\n', { encoding: 'utf16le', bom: true });
  assert.deepEqual([...utf16.subarray(0, 2)], [0xff, 0xfe]);
  assert.equal(utf16.subarray(2).toString('utf16le'), 'hi\n');
});

test('document lifecycle: stable identity, version, session, snapshot and external change', () => {
  const { root } = tempProject();
  const content = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('# title\r\n\r\nbody\r\n', 'utf8'),
  ]);
  writeFileSync(path.join(root, 'notes.md'), content);
  const project = openProject(root);
  try {
    const service = serviceFor(root, project);
    const opened = service.open({ relPath: 'notes.md', mode: 'edit' });
    assert.equal(opened.document.relPath, 'notes.md');
    assert.equal(opened.document.kind, 'markdown');
    assert.equal(opened.document.currentVersionNumber, 1);
    assert.equal(opened.version.bom, true);
    assert.equal(opened.version.lineEnding, 'CRLF');
    assert.equal(opened.editable, true);

    const read = service.read(opened.session.sessionId);
    assert.equal(read.stale, false);
    assert.equal(read.content, '# title\r\n\r\nbody\r\n');
    assert.equal(read.format.bom, true);
    assert.equal(read.format.finalNewline, true);

    const snapshot = service.snapshot(opened.session.sessionId);
    assert.ok(snapshot.snapshotPath);
    assert.deepEqual(
      readFileSync(path.join(root, '.startnight', snapshot.snapshotPath)),
      content,
    );

    writeFileSync(path.join(root, 'notes.md'), Buffer.from('# changed\n', 'utf8'));
    const changed = service.read(opened.session.sessionId);
    assert.equal(changed.stale, true);
    assert.equal(service.versions(opened.document.documentId).length, 1);
    service.close(opened.session.sessionId);

    const reopened = service.open({ relPath: 'notes.md', mode: 'read' });
    assert.equal(reopened.document.documentId, opened.document.documentId);
    assert.equal(reopened.document.currentVersionNumber, 2);
    const versions = service.versions(opened.document.documentId);
    assert.equal(versions.length, 2);
    assert.equal(versions[0].versionNumber, 2);
    assert.equal(versions[1].versionNumber, 1);
    assert.equal(service.read(reopened.session.sessionId).content, '# changed\n');
  } finally {
    closeProject(project);
  }
});

test('document path rebinding keeps documentId and records path history', () => {
  const { root } = tempProject();
  writeFileSync(path.join(root, 'a.md'), 'same content\n');
  const project = openProject(root);
  try {
    const service = serviceFor(root, project);
    const first = service.open({ relPath: 'a.md' });
    const id = first.document.documentId;
    renameSync(path.join(root, 'a.md'), path.join(root, 'b.md'));
    const rebound = service.rebindPath(id, 'b.md');
    assert.equal(rebound.documentId, id);
    assert.equal(rebound.relPath, 'b.md');
    const history = project.db.prepare(
      'SELECT rel_path FROM document_path_history WHERE document_id = ? ORDER BY from_at',
    ).all(id).map((row) => row.rel_path);
    assert.deepEqual(history, ['a.md', 'b.md']);
    assert.equal(service.open({ relPath: 'b.md' }).document.documentId, id);
  } finally {
    closeProject(project);
  }
});

test('document path confinement, missing files and stale snapshots are rejected', () => {
  const { root } = tempProject();
  writeFileSync(path.join(root, 'a.txt'), 'a');
  const project = openProject(root);
  try {
    const service = serviceFor(root, project, { maxTextBytes: 0 });
    assert.throws(
      () => service.open({ relPath: '../outside.txt' }),
      (error) => error.code === 'PATH_OUTSIDE_WORKSPACE',
    );
    assert.throws(
      () => service.open({ relPath: 'missing.txt' }),
      (error) => error.code === 'DOCUMENT_NOT_FOUND',
    );
    assert.throws(
      () => service.open({ relPath: 'a.txt' }),
      (error) => error.code === 'DOCUMENT_TOO_LARGE',
    );
  } finally {
    closeProject(project);
  }
});

test('text save preserves BOM/CRLF/final newline, creates version and supports undo/redo', () => {
  const { root } = tempProject();
  const original = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('# title\r\n\r\nbody\r\n', 'utf8'),
  ]);
  writeFileSync(path.join(root, 'save.md'), original);
  const project = openProject(root);
  try {
    const service = serviceFor(root, project);
    const opened = service.open({ relPath: 'save.md', mode: 'edit' });
    const saved = service.save({
      sessionId: opened.session.sessionId,
      content: '# title\n\nbody changed\n',
      expectedVersionId: opened.session.baseVersionId,
      expectedHash: opened.version.contentHash,
    });
    assert.equal(saved.changed, true);
    assert.equal(saved.version.versionNumber, 2);
    assert.equal(saved.session.baseVersionId, saved.version.id);
    assert.equal(saved.session.historyCursor, 1);
    const disk = readFileSync(path.join(root, 'save.md'));
    assert.deepEqual([...disk.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(disk.subarray(3).toString('utf8'), '# title\r\n\r\nbody changed\r\n');

    const undo = service.undo(opened.session.sessionId);
    assert.equal(undo.historyCursor, 0);
    assert.equal(undo.content, '# title\r\n\r\nbody\r\n');
    assert.equal(readFileSync(path.join(root, 'save.md')).subarray(3).toString('utf8'), '# title\r\n\r\nbody changed\r\n');

    const redo = service.redo(opened.session.sessionId);
    assert.equal(redo.historyCursor, 1);
    assert.equal(redo.content, '# title\r\n\r\nbody changed\r\n');
    assert.equal(service.versions(opened.document.documentId).length, 2);
  } finally {
    closeProject(project);
  }
});

test('save rejects external changes and stale expected versions without overwriting', () => {
  const { root } = tempProject();
  writeFileSync(path.join(root, 'conflict.txt'), 'base\n');
  const project = openProject(root);
  try {
    const service = serviceFor(root, project);
    const opened = service.open({ relPath: 'conflict.txt', mode: 'edit' });
    writeFileSync(path.join(root, 'conflict.txt'), 'external\n');
    assert.throws(
      () => service.save({
        sessionId: opened.session.sessionId,
        content: 'mine\n',
        expectedVersionId: opened.session.baseVersionId,
      }),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
    assert.equal(readFileSync(path.join(root, 'conflict.txt'), 'utf8'), 'external\n');

    writeFileSync(path.join(root, 'conflict.txt'), 'base\n');
    assert.throws(
      () => service.save({
        sessionId: opened.session.sessionId,
        content: 'mine\n',
        expectedVersionId: 'not-the-base',
      }),
      (error) => error.code === 'VERSION_CONFLICT',
    );
    assert.equal(readFileSync(path.join(root, 'conflict.txt'), 'utf8'), 'base\n');
  } finally {
    closeProject(project);
  }
});

test('document API can complete open, read, versions, snapshot and close', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-document-api-'));
  roots.push(root);
  writeFileSync(path.join(root, 'api.md'), '# api\n');
  const started = await startServer({ port: 0, root, watch: false });
  try {
    const base = `http://127.0.0.1:${started.port}`;
    const openedResponse = await fetch(`${base}/api/documents/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, file: 'api.md', mode: 'edit' }),
    });
    assert.equal(openedResponse.status, 200);
    const opened = await openedResponse.json();
    assert.equal(opened.document.relPath, 'api.md');
    assert.ok(opened.session.sessionId);

    const readResponse = await fetch(
      `${base}/api/documents/read?root=${encodeURIComponent(root)}&sessionId=${encodeURIComponent(opened.session.sessionId)}`,
    );
    assert.equal(readResponse.status, 200);
    const read = await readResponse.json();
    assert.equal(read.content, '# api\n');

    const versionResponse = await fetch(
      `${base}/api/documents/versions?root=${encodeURIComponent(root)}&documentId=${encodeURIComponent(opened.document.documentId)}`,
    );
    assert.equal(versionResponse.status, 200);
    assert.equal((await versionResponse.json()).versions.length, 1);

    const saveResponse = await fetch(`${base}/api/documents/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        sessionId: opened.session.sessionId,
        content: '# api changed\n',
        expectedVersionId: opened.session.baseVersionId,
        expectedHash: opened.version.contentHash,
      }),
    });
    assert.equal(saveResponse.status, 200);
    const saved = await saveResponse.json();
    assert.equal(saved.changed, true);
    assert.equal(saved.version.versionNumber, 2);
    assert.equal(readFileSync(path.join(root, 'api.md'), 'utf8'), '# api changed\n');

    const undoResponse = await fetch(`${base}/api/documents/undo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, sessionId: opened.session.sessionId }),
    });
    assert.equal(undoResponse.status, 200);
    assert.equal((await undoResponse.json()).content, '# api\n');
    const redoResponse = await fetch(`${base}/api/documents/redo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, sessionId: opened.session.sessionId }),
    });
    assert.equal(redoResponse.status, 200);
    assert.equal((await redoResponse.json()).content, '# api changed\n');

    const snapshotResponse = await fetch(`${base}/api/documents/snapshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, sessionId: opened.session.sessionId }),
    });
    assert.equal(snapshotResponse.status, 200);
    assert.ok((await snapshotResponse.json()).version.snapshotPath);

    const closeResponse = await fetch(`${base}/api/documents/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, sessionId: opened.session.sessionId }),
    });
    assert.equal(closeResponse.status, 200);
  } finally {
    await started.shutdown();
    cleanup(root);
  }
});
