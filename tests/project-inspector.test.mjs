import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspectProject } from '../src/core/project-inspector.js';

const roots = [];
async function makeRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'starnight-inspect-'));
  roots.push(root);
  return root;
}
test.after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

test('detects Node scripts and package manager without executing them', async () => {
  const root = await makeRoot();
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'vite build', test: 'node --test', lint: 'eslint .' } }));
  await writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
  const result = await inspectProject(root);
  assert.deepEqual(result.projectTypes, ['node']);
  assert.equal(result.executed, false);
  assert.deepEqual(result.suggestedCommands.map((item) => [item.label, item.command, item.args]), [
    ['build', 'pnpm', ['run', 'build']],
    ['test', 'pnpm', ['run', 'test']],
    ['lint', 'pnpm', ['run', 'lint']],
  ]);
});

test('detects multiple ecosystems and uses wrappers when available', async () => {
  const root = await makeRoot();
  await writeFile(path.join(root, 'pom.xml'), '<project/>');
  await writeFile(path.join(root, 'mvnw.cmd'), '');
  await writeFile(path.join(root, 'Cargo.toml'), '[package]');
  await writeFile(path.join(root, 'go.mod'), 'module example');
  const result = await inspectProject(root);
  assert.deepEqual(result.projectTypes, ['java-maven', 'rust', 'go']);
  assert.ok(result.suggestedCommands.some((item) => item.command === 'mvnw.cmd' && item.args[0] === 'verify'));
  assert.ok(result.suggestedCommands.some((item) => item.command === 'cargo' && item.args[0] === 'test'));
  assert.ok(result.suggestedCommands.some((item) => item.command === 'go' && item.args[0] === 'vet'));
});

test('detects Python test and lint configuration', async () => {
  const root = await makeRoot();
  await writeFile(path.join(root, 'pyproject.toml'), '[tool.pytest.ini_options]\n[tool.ruff]\n');
  const result = await inspectProject(root);
  assert.deepEqual(result.projectTypes, ['python']);
  assert.ok(result.suggestedCommands.some((item) => item.command === 'python' && item.args[0] === '-m'));
  assert.ok(result.suggestedCommands.some((item) => item.command === 'ruff'));
});

test('ignores oversized and non-regular manifests', async () => {
  const root = await makeRoot();
  await writeFile(path.join(root, 'package.json'), 'x'.repeat(300 * 1024));
  await mkdir(path.join(root, 'go.mod'));
  const result = await inspectProject(root);
  assert.deepEqual(result.projectTypes, []);
  assert.deepEqual(result.suggestedCommands, []);
});
