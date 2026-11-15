import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SchemaError,
  assertValidValue,
  validateSchema,
  validateValue,
} from '../src/core/tool-schema.js';

test('M5-01：最小 JSON Schema 接受受支持的 object 定义', () => {
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['path'],
    properties: {
      path: { type: 'string', minLength: 1, maxLength: 20 },
      limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
      mode: { enum: ['read', 'stat'] },
    },
  };
  assert.equal(validateSchema(schema), true);
  assert.equal(validateValue(schema, { path: 'a.txt', limit: 3, mode: 'read' }).valid, true);
});

test('M5-03：拒绝不支持的 schema 关键字和放宽约束', () => {
  assert.throws(
    () => validateSchema({ type: 'string', pattern: '^a' }),
    (error) => error instanceof SchemaError && error.code === 'INVALID_SCHEMA',
  );
  assert.throws(
    () => validateSchema({
      type: 'object',
      additionalProperties: true,
      properties: {},
    }),
    (error) => error instanceof SchemaError && error.code === 'INVALID_SCHEMA',
  );
  assert.throws(
    () => validateSchema({
      type: 'object',
      properties: {},
      required: ['missing'],
    }),
    (error) => error instanceof SchemaError && error.code === 'INVALID_SCHEMA',
  );
  assert.throws(
    () => validateSchema({ type: 'array' }),
    (error) => error instanceof SchemaError && error.code === 'INVALID_SCHEMA',
  );
});

test('M5-03：值校验拒绝类型、必填、额外字段、enum 和边界错误', () => {
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 4 },
      count: { type: 'integer', minimum: 1, maximum: 3 },
      kind: { enum: ['a', 'b'] },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
    },
  };

  assert.equal(validateValue(schema, { name: 'abc', count: 2, kind: 'a', tags: ['x'] }).valid, true);
  const result = validateValue(schema, {
    name: 'a',
    count: 4,
    kind: 'c',
    tags: ['x', 'y', 'z'],
    extra: true,
  });
  assert.equal(result.valid, false);
  assert.deepEqual(
    [...new Set(result.errors.map((error) => error.code))].sort(),
    ['ADDITIONAL_PROPERTY', 'ENUM', 'MAXIMUM', 'MAX_ITEMS', 'MIN_LENGTH'],
  );
  assert.throws(
    () => assertValidValue(schema, {}),
    (error) => error instanceof SchemaError && error.code === 'INVALID_VALUE',
  );
});

test('M5-03：default 必须能通过同一 schema', () => {
  assert.throws(
    () => validateSchema({
      type: 'integer',
      minimum: 1,
      maximum: 3,
      default: 9,
    }),
    (error) => error instanceof SchemaError && error.code === 'INVALID_SCHEMA',
  );
});
