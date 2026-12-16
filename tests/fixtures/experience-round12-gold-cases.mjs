export const ROUND12_SYNTHETIC_FIXTURE_VERSION = 'synthetic-gold-v1';
export const ROUND12_FIXTURE_PROJECT = 'round12-fixture-project';
export const ROUND12_FIXTURE_NOW = 1_800_000_000_000;

const cases = [
  {
    id: 'd1-file-inspection',
    difficulty: 'D1',
    family: 'workspace',
    taskFingerprint: {
      target: ['inspect file contents'],
      object: ['text file'],
      relations: ['path identifies file content'],
      mechanism: ['bounded file read'],
      constraints: ['project scope'],
      capabilities: ['tool:file.read'],
      outcomes: ['content hash present'],
    },
    goldExperienceIds: ['exp-file-read'],
  },
  {
    id: 'd2-spreadsheet-formula',
    difficulty: 'D2',
    family: 'spreadsheet',
    taskFingerprint: {
      target: ['inspect spreadsheet totals'],
      object: ['xlsx workbook'],
      relations: ['formula cells feed total row'],
      mechanism: ['formula reference'],
      constraints: ['preserve formulas'],
      capabilities: ['tool:file.read'],
      outcomes: ['reopened workbook totals validated'],
    },
    goldExperienceIds: ['exp-spreadsheet-inspect'],
  },
  {
    id: 'd3-document-recovery',
    difficulty: 'D3',
    family: 'document',
    taskFingerprint: {
      target: ['recover document edit'],
      object: ['word document'],
      relations: ['proposal session binds document version'],
      mechanism: ['stale session detection'],
      constraints: ['approval before apply'],
      capabilities: ['tool:document.propose_edit'],
      outcomes: ['document reopened and verified'],
    },
    goldExperienceIds: ['exp-document-recovery'],
  },
  {
    id: 'd4-code-investigation',
    difficulty: 'D4',
    family: 'development',
    taskFingerprint: {
      target: ['inspect code path'],
      object: ['javascript module'],
      relations: ['call chain reaches handler'],
      mechanism: ['static call trace'],
      constraints: ['read only'],
      capabilities: ['tool:file.search', 'tool:file.read'],
      outcomes: ['source references cited'],
    },
    goldExperienceIds: ['exp-code-investigation'],
  },
  {
    id: 'd5-cross-report-comparison',
    difficulty: 'D5',
    family: 'data-analysis',
    taskFingerprint: {
      target: ['compare two reports'],
      object: ['csv reports'],
      relations: ['same columns compare corresponding rows'],
      mechanism: ['keyed row diff'],
      constraints: ['same schema'],
      capabilities: ['tool:file.read'],
      outcomes: ['differences independently verified'],
    },
    goldExperienceIds: ['exp-report-comparison'],
  },
];

const fingerprint = (taskFingerprint) => ({
  schemaVersion: 1,
  ...Object.fromEntries(Object.entries(taskFingerprint).map(([key, values]) => [
    key,
    [...values].sort(),
  ])),
});

export const ROUND12_SYNTHETIC_CASES = Object.freeze(cases.map((item) => Object.freeze({
  ...item,
  taskFingerprint: fingerprint(item.taskFingerprint),
})));

export const ROUND12_SYNTHETIC_EXPERIENCES = Object.freeze([
  {
    id: 'exp-file-read',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[0].taskFingerprint),
  },
  {
    id: 'exp-spreadsheet-inspect',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[1].taskFingerprint),
    requiredConstraints: ['preserve formulas'],
  },
  {
    id: 'exp-document-recovery',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[2].taskFingerprint),
    requiredConstraints: ['approval before apply'],
  },
  {
    id: 'exp-code-investigation',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[3].taskFingerprint),
  },
  {
    id: 'exp-report-comparison',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[4].taskFingerprint),
    requiredConstraints: ['same schema'],
  },
  {
    id: 'exp-negative-transfer',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[1].taskFingerprint),
    excludedConstraints: ['preserve formulas'],
  },
  {
    id: 'exp-contested',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'contested',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[1].taskFingerprint),
  },
  {
    id: 'exp-stale',
    projectId: ROUND12_FIXTURE_PROJECT,
    status: 'verified',
    updatedAt: 1,
    fingerprint: fingerprint(cases[1].taskFingerprint),
  },
  {
    id: 'exp-other-project',
    projectId: 'other-project',
    status: 'verified',
    updatedAt: ROUND12_FIXTURE_NOW,
    fingerprint: fingerprint(cases[1].taskFingerprint),
  },
]);
