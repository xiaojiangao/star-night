/**
 * Contract Test Runner for Peer-to-Peer Agent Integration (Scenario 1)
 *
 * Runs executable contract test cases against an isolated target handler
 * WITHOUT granting write access or memory sharing between agents.
 * Produces strictly sanitized structured diagnostic issues so each side
 * fixes ONLY its own codebase until all tests pass.
 */

import { sanitizeDiagnosticIssue } from './contract-session.js';

function getJsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Lightweight zero-dependency JSON Schema validator returning structured issues.
 */
export function validateAgainstSchema(value, schema, { path = '$', owner = 'local', endpoint = null } = {}) {
  const issues = [];
  if (!schema || typeof schema !== 'object') return issues;

  if (schema.enum && !schema.enum.includes(value)) {
    issues.push(
      sanitizeDiagnosticIssue({
        code: 'SCHEMA_MISMATCH',
        owner,
        endpoint,
        schemaPath: path,
        expected: `enum(${schema.enum.join('|')})`,
        actual: String(value),
      }),
    );
    return issues;
  }

  const actualType = getJsonType(value);
  if (schema.type) {
    const typeOk =
      schema.type === 'integer'
        ? typeof value === 'number' && Number.isInteger(value)
        : actualType === schema.type;
    if (!typeOk) {
      issues.push(
        sanitizeDiagnosticIssue({
          code: 'INVALID_TYPE',
          owner,
          endpoint,
          schemaPath: path,
          expected: schema.type,
          actual: actualType,
        }),
      );
      return issues;
    }
  }

  if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    for (const reqKey of schema.required ?? []) {
      if (!(reqKey in value) || value[reqKey] === undefined) {
        issues.push(
          sanitizeDiagnosticIssue({
            code: 'MISSING_FIELD',
            owner,
            endpoint,
            schemaPath: `${path}.${reqKey}`,
            expected: 'present',
            actual: 'undefined',
          }),
        );
      }
    }
    for (const [propKey, propSchema] of Object.entries(schema.properties ?? {})) {
      if (propKey in value && value[propKey] !== undefined) {
        issues.push(
          ...validateAgainstSchema(value[propKey], propSchema, {
            path: `${path}.${propKey}`,
            owner,
            endpoint,
          }),
        );
      }
    }
  }

  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((item, idx) => {
      issues.push(
        ...validateAgainstSchema(item, schema.items, {
          path: `${path}[${idx}]`,
          owner,
          endpoint,
        }),
      );
    });
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      issues.push(
        sanitizeDiagnosticIssue({
          code: 'SCHEMA_MISMATCH',
          owner,
          endpoint,
          schemaPath: path,
          expected: `minLength>=${schema.minLength}`,
          actual: String(value.length),
        }),
      );
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      issues.push(
        sanitizeDiagnosticIssue({
          code: 'SCHEMA_MISMATCH',
          owner,
          endpoint,
          schemaPath: path,
          expected: `maxLength<=${schema.maxLength}`,
          actual: String(value.length),
        }),
      );
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      issues.push(
        sanitizeDiagnosticIssue({
          code: 'SCHEMA_MISMATCH',
          owner,
          endpoint,
          schemaPath: path,
          expected: `>=${schema.minimum}`,
          actual: String(value),
        }),
      );
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      issues.push(
        sanitizeDiagnosticIssue({
          code: 'SCHEMA_MISMATCH',
          owner,
          endpoint,
          schemaPath: path,
          expected: `<=${schema.maximum}`,
          actual: String(value),
        }),
      );
    }
  }

  return issues;
}

/**
 * Execute all test cases in a contract suite and record the result directly on
 * the `ContractSessionManager`.
 */
export async function runContractSuite({
  sessionManager,
  sessionId,
  contractDigest,
  testCases,
  invokeTarget,
}) {
  if (!sessionManager || !sessionId || typeof invokeTarget !== 'function') {
    throw new TypeError('runContractSuite requires sessionManager, sessionId, and invokeTarget');
  }

  const allIssues = [];
  let passedCount = 0;

  for (const tc of testCases) {
    const owner = tc.owner === 'peer' ? 'peer' : 'local';
    const endpoint = tc.endpoint ?? null;
    const caseIssues = [];

    let resp;
    try {
      resp = await invokeTarget(tc);
    } catch (err) {
      caseIssues.push(
        sanitizeDiagnosticIssue({
          code: err?.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'CONTRACT_CONFLICT',
          owner,
          endpoint,
          schemaPath: '$',
          expected: 'response',
          actual: err?.message || 'error',
        }),
      );
      allIssues.push(...caseIssues);
      continue;
    }

    if (typeof tc.expectedStatus === 'number' && resp?.status !== tc.expectedStatus) {
      caseIssues.push(
        sanitizeDiagnosticIssue({
          code: 'HTTP_STATUS_MISMATCH',
          owner,
          endpoint,
          schemaPath: '$.status',
          expected: String(tc.expectedStatus),
          actual: String(resp?.status),
        }),
      );
    }

    if (tc.expectedErrorCode && resp?.body?.errorCode !== tc.expectedErrorCode) {
      caseIssues.push(
        sanitizeDiagnosticIssue({
          code: 'ERROR_CODE_MISMATCH',
          owner,
          endpoint,
          schemaPath: '$.errorCode',
          expected: tc.expectedErrorCode,
          actual: String(resp?.body?.errorCode),
        }),
      );
    }

    if (tc.expectedSchema) {
      caseIssues.push(
        ...validateAgainstSchema(resp?.body, tc.expectedSchema, {
          path: '$.body',
          owner,
          endpoint,
        }),
      );
    }

    if (caseIssues.length === 0) {
      passedCount += 1;
    } else {
      allIssues.push(...caseIssues);
    }
  }

  const allPassed = allIssues.length === 0 && passedCount === testCases.length;
  const recorded = sessionManager.recordTestResult(sessionId, {
    contractDigest,
    passed: allPassed,
    issues: allIssues,
  });

  return {
    ok: recorded.ok,
    reason: recorded.reason ?? null,
    passed: allPassed,
    passedCount,
    totalCount: testCases.length,
    issues: allIssues,
    session: recorded.session ?? null,
  };
}
