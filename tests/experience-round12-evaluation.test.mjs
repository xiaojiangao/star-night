import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { ExperienceService } from '../src/core/experience-service.js';
import { READ_ONLY_TOOL_NAMES } from '../src/core/tool-runtime.js';
import { createRound12RepositoryEvaluation } from '../src/core/experience-round12-evaluation.js';

const validReceipt = {
  provider: 'deepseek',
  requestedModel: 'deepseek-flash',
  servedModel: 'deepseek-flash',
  fallbackDisabled: true,
  responseMatchesProbe: true,
  inputTokens: 20,
  outputTokens: 5,
  totalTokens: 25,
  latencyMs: 100,
};

test('evaluation assembly refuses to run without an exact-model preflight receipt', () => {
  assert.throws(
    () => createRound12RepositoryEvaluation({
      model: 'deepseek-flash',
      preflightReceipt: null,
    }),
    (error) => error.code === 'ROUND12_PROVIDER_PREFLIGHT_REQUIRED',
  );
});

test('evaluation assembly creates six arms on a strictly read-only ToolRuntime', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-round12-eval-'));
  const project = openProject(root);
  try {
    const experienceService = new ExperienceService({
      db: project.db,
      projectId: project.projectId,
    });
    const provider = {
      async generate() {
        return {
          text: 'STARNIGHT_ROUND12_PREFLIGHT_OK',
          usage: { model: 'deepseek-flash', inputTokens: 20, outputTokens: 5 },
        };
      },
      async generateToolTurn() {
        return {
          text: 'read-only model result',
          usage: { model: 'deepseek-flash', inputTokens: 20, outputTokens: 5 },
        };
      },
    };
    const evaluation = createRound12RepositoryEvaluation({
      db: project.db,
      projectId: project.projectId,
      root,
      fileDiscovery: { list: () => [] },
      experienceService,
      cases: [{ id: 'fixture', family: 'star-night-repository' }],
      provider,
      model: 'deepseek-flash',
      preflightReceipt: validReceipt,
    });
    assert.deepEqual(Object.keys(evaluation.runners).sort(), [
      'C0', 'C1', 'CAPABILITY_ONLY', 'T1', 'T2', 'T3',
    ].sort());
    assert.ok(evaluation.toolNames.length > 0);
    assert.ok(evaluation.toolNames.every((name) => READ_ONLY_TOOL_NAMES.includes(name)));
    assert.equal(evaluation.model, 'deepseek-flash');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('evaluation assembly rejects a served-model mismatch even if other receipt fields are valid', () => {
  assert.throws(
    () => createRound12RepositoryEvaluation({
      model: 'deepseek-flash',
      preflightReceipt: { ...validReceipt, servedModel: 'deepseek-v4-pro' },
    }),
    (error) => error.code === 'ROUND12_PROVIDER_PREFLIGHT_REQUIRED',
  );
});
