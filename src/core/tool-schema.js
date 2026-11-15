/**
 * M5.1: a deliberately small JSON Schema subset for tool arguments/results.
 *
 * We do not ship a general JSON Schema implementation. The subset is:
 * type, properties, required, additionalProperties=false, items, enum,
 * minimum, maximum, minLength, maxLength, minItems, maxItems, default,
 * title, description.
 *
 * Unsupported keywords are rejected instead of ignored, so a typo cannot
 * silently weaken validation.
 */

const SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'default',
  'title',
  'description',
]);

const VALUE_TYPES = new Set([
  'object',
  'array',
  'string',
  'integer',
  'number',
  'boolean',
  'null',
]);

export class SchemaError extends Error {
  constructor(code, message, path = '') {
    super(message);
    this.name = 'SchemaError';
    this.code = code;
    this.path = path;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function fail(code, message, path) {
  throw new SchemaError(code, `${path}: ${message}`, path);
}

function isJsonScalar(value) {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function matchesType(type, value) {
  switch (type) {
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function enumEqual(left, right) {
  return Object.is(left, right);
}

/**
 * Validate a schema definition. Throws SchemaError on anything outside the
 * supported subset.
 */
export function validateSchema(schema, path = 'schema') {
  if (!isPlainObject(schema)) {
    fail('INVALID_SCHEMA', 'schema 必须是对象。', path);
  }

  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.has(key)) {
      fail('INVALID_SCHEMA', `不支持的 schema 关键字：${key}`, `${path}.${key}`);
    }
  }

  for (const key of ['title', 'description']) {
    if (hasOwn(schema, key) && typeof schema[key] !== 'string') {
      fail('INVALID_SCHEMA', `${key} 必须是字符串。`, `${path}.${key}`);
    }
  }

  const hasType = hasOwn(schema, 'type');
  const hasEnum = hasOwn(schema, 'enum');
  if (!hasType && !hasEnum) {
    fail('INVALID_SCHEMA', '必须声明 type 或 enum。', path);
  }

  if (hasType) {
    if (typeof schema.type !== 'string' || !VALUE_TYPES.has(schema.type)) {
      fail('INVALID_SCHEMA', `不支持的 type：${String(schema.type)}`, `${path}.type`);
    }
  }

  if (hasEnum) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      fail('INVALID_SCHEMA', 'enum 必须是非空数组。', `${path}.enum`);
    }
    for (const [index, value] of schema.enum.entries()) {
      if (!isJsonScalar(value)) {
        fail('INVALID_SCHEMA', 'enum 只能包含 JSON 标量。', `${path}.enum[${index}]`);
      }
      if (hasType && !matchesType(schema.type, value)) {
        fail('INVALID_SCHEMA', 'enum 值必须匹配 type。', `${path}.enum[${index}]`);
      }
    }
  }

  if (schema.type === 'object' || hasOwn(schema, 'properties')
    || hasOwn(schema, 'required') || hasOwn(schema, 'additionalProperties')) {
    if (schema.type !== 'object') {
      fail('INVALID_SCHEMA', 'properties/required/additionalProperties 只用于 object。', path);
    }
    if (!isPlainObject(schema.properties)) {
      fail('INVALID_SCHEMA', 'object 必须声明 properties。', `${path}.properties`);
    }
    if (hasOwn(schema, 'additionalProperties') && schema.additionalProperties !== false) {
      fail('INVALID_SCHEMA', 'M5 工具 schema 必须 additionalProperties=false。',
        `${path}.additionalProperties`);
    }
    if (hasOwn(schema, 'required')) {
      if (!Array.isArray(schema.required)) {
        fail('INVALID_SCHEMA', 'required 必须是数组。', `${path}.required`);
      }
      const seen = new Set();
      for (const [index, key] of schema.required.entries()) {
        if (typeof key !== 'string' || !key) {
          fail('INVALID_SCHEMA', 'required 必须是非空字符串。',
            `${path}.required[${index}]`);
        }
        if (seen.has(key)) {
          fail('INVALID_SCHEMA', `required 重复：${key}`, `${path}.required[${index}]`);
        }
        if (!hasOwn(schema.properties, key)) {
          fail('INVALID_SCHEMA', `required 字段未在 properties 中定义：${key}`,
            `${path}.required[${index}]`);
        }
        seen.add(key);
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      validateSchema(child, `${path}.properties.${key}`);
    }
  }

  if (schema.type === 'array' || hasOwn(schema, 'items')
    || hasOwn(schema, 'minItems') || hasOwn(schema, 'maxItems')) {
    if (schema.type !== 'array') {
      fail('INVALID_SCHEMA', 'items/minItems/maxItems 只用于 array。', path);
    }
    if (!hasOwn(schema, 'items')) {
      fail('INVALID_SCHEMA', 'array 必须声明 items。', `${path}.items`);
    }
    validateSchema(schema.items, `${path}.items`);
    for (const key of ['minItems', 'maxItems']) {
      if (hasOwn(schema, key) && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
        fail('INVALID_SCHEMA', `${key} 必须是非负整数。`, `${path}.${key}`);
      }
    }
    if (hasOwn(schema, 'minItems') && hasOwn(schema, 'maxItems')
      && schema.minItems > schema.maxItems) {
      fail('INVALID_SCHEMA', 'minItems 不能大于 maxItems。', path);
    }
  }

  if (schema.type === 'string' || hasOwn(schema, 'minLength')
    || hasOwn(schema, 'maxLength')) {
    if (schema.type !== 'string') {
      fail('INVALID_SCHEMA', 'minLength/maxLength 只用于 string。', path);
    }
    for (const key of ['minLength', 'maxLength']) {
      if (hasOwn(schema, key) && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
        fail('INVALID_SCHEMA', `${key} 必须是非负整数。`, `${path}.${key}`);
      }
    }
    if (hasOwn(schema, 'minLength') && hasOwn(schema, 'maxLength')
      && schema.minLength > schema.maxLength) {
      fail('INVALID_SCHEMA', 'minLength 不能大于 maxLength。', path);
    }
  }

  if (schema.type === 'number' || schema.type === 'integer'
    || hasOwn(schema, 'minimum') || hasOwn(schema, 'maximum')) {
    if (schema.type !== 'number' && schema.type !== 'integer') {
      fail('INVALID_SCHEMA', 'minimum/maximum 只用于 number/integer。', path);
    }
    for (const key of ['minimum', 'maximum']) {
      if (hasOwn(schema, key)
        && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) {
        fail('INVALID_SCHEMA', `${key} 必须是有限数字。`, `${path}.${key}`);
      }
    }
    if (hasOwn(schema, 'minimum') && hasOwn(schema, 'maximum')
      && schema.minimum > schema.maximum) {
      fail('INVALID_SCHEMA', 'minimum 不能大于 maximum。', path);
    }
  }

  if (hasOwn(schema, 'default')) {
    const result = validateValue(schema, schema.default, `${path}.default`);
    if (!result.valid) {
      fail('INVALID_SCHEMA', `default 不合法：${result.errors[0].message}`,
        `${path}.default`);
    }
  }

  return true;
}

function collectErrors(schema, value, path, errors) {
  if (hasOwn(schema, 'enum')) {
    const matched = schema.enum.some((candidate) => enumEqual(candidate, value));
    if (!matched) {
      errors.push({
        path,
        code: 'ENUM',
        message: `值不在 enum 中：${JSON.stringify(value)}`,
      });
      return;
    }
  }

  if (!hasOwn(schema, 'type')) return;

  if (!matchesType(schema.type, value)) {
    errors.push({
      path,
      code: 'TYPE',
      message: `期望 ${schema.type}，实际 ${value === null ? 'null' : typeof value}`,
    });
    return;
  }

  if (schema.type === 'object') {
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!hasOwn(value, key)) {
        errors.push({
          path: `${path}.${key}`,
          code: 'REQUIRED',
          message: `缺少必填字段：${key}`,
        });
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (!hasOwn(properties, key)) {
        errors.push({
          path: `${path}.${key}`,
          code: 'ADDITIONAL_PROPERTY',
          message: `不允许的字段：${key}`,
        });
        continue;
      }
      collectErrors(properties[key], child, `${path}.${key}`, errors);
    }
  } else if (schema.type === 'array') {
    if (hasOwn(schema, 'minItems') && value.length < schema.minItems) {
      errors.push({
        path,
        code: 'MIN_ITEMS',
        message: `至少需要 ${schema.minItems} 项。`,
      });
    }
    if (hasOwn(schema, 'maxItems') && value.length > schema.maxItems) {
      errors.push({
        path,
        code: 'MAX_ITEMS',
        message: `最多允许 ${schema.maxItems} 项。`,
      });
    }
    for (const [index, item] of value.entries()) {
      collectErrors(schema.items, item, `${path}[${index}]`, errors);
    }
  } else if (schema.type === 'string') {
    if (hasOwn(schema, 'minLength') && value.length < schema.minLength) {
      errors.push({
        path,
        code: 'MIN_LENGTH',
        message: `长度不能小于 ${schema.minLength}。`,
      });
    }
    if (hasOwn(schema, 'maxLength') && value.length > schema.maxLength) {
      errors.push({
        path,
        code: 'MAX_LENGTH',
        message: `长度不能大于 ${schema.maxLength}。`,
      });
    }
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (hasOwn(schema, 'minimum') && value < schema.minimum) {
      errors.push({
        path,
        code: 'MINIMUM',
        message: `不能小于 ${schema.minimum}。`,
      });
    }
    if (hasOwn(schema, 'maximum') && value > schema.maximum) {
      errors.push({
        path,
        code: 'MAXIMUM',
        message: `不能大于 ${schema.maximum}。`,
      });
    }
  }
}

/**
 * Validate a value against an already-validated schema. Returns all errors;
 * callers decide whether to throw a domain-specific error.
 */
export function validateValue(schema, value, path = 'value') {
  const errors = [];
  collectErrors(schema, value, path, errors);
  return { valid: errors.length === 0, errors };
}

export function assertValidValue(schema, value, path = 'value') {
  const result = validateValue(schema, value, path);
  if (!result.valid) {
    const first = result.errors[0];
    throw new SchemaError('INVALID_VALUE', first.message, first.path);
  }
  return true;
}

export function isPlainJsonObject(value) {
  return isPlainObject(value);
}
