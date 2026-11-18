// Independent test-only reference implementation used as a differential
// oracle for RFC 8785 canonicalization rules. It is not an independently
// certified RFC 8785 implementation and shares ECMAScript number
// serialization with the runtime. This module MUST NOT import or call the
// implementation under test (tests/p2-contract/harness.mjs).

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function rejectLoneSurrogate(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) throw new Error('lone high surrogate');
      index += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      throw new Error('lone low surrogate');
    }
  }
}

function escapeString(text) {
  rejectLoneSurrogate(text);
  let escaped = '';
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint === 0x22) escaped += '\\"';
    else if (codePoint === 0x5C) escaped += '\\\\';
    else if (codePoint === 0x08) escaped += '\\b';
    else if (codePoint === 0x09) escaped += '\\t';
    else if (codePoint === 0x0A) escaped += '\\n';
    else if (codePoint === 0x0C) escaped += '\\f';
    else if (codePoint === 0x0D) escaped += '\\r';
    else if (codePoint < 0x20) escaped += `\\u${codePoint.toString(16).padStart(4, '0')}`;
    else escaped += character;
  }
  return `"${escaped}"`;
}

function serializeArray(value, stack) {
  const length = value.length;
  const allowed = new Set(['length']);
  for (let index = 0; index < length; index += 1) allowed.add(String(index));

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') throw new Error('symbol property');
    if (!allowed.has(key)) throw new Error(`unsupported array property: ${key}`);
  }

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!lengthDescriptor || !('value' in lengthDescriptor)) {
    throw new Error('length must be a data property');
  }

  const items = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor) throw new Error(`sparse array hole at ${index}`);
    if (!descriptor.enumerable || !('value' in descriptor)) {
      throw new Error(`array index ${index} must be an enumerable data property`);
    }
    items.push(serialize(descriptor.value, stack));
  }
  return `[${items.join(',')}]`;
}

function serializeObject(value, stack) {
  const ownKeys = Reflect.ownKeys(value);
  for (const key of ownKeys) {
    if (typeof key === 'symbol') throw new Error('symbol property');
  }
  for (const key of ownKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error(`property ${key} must be an enumerable data property`);
    }
  }
  const keys = ownKeys.sort((left, right) => {
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  });
  const members = keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return `${escapeString(key)}:${serialize(descriptor.value, stack)}`;
  });
  return `{${members.join(',')}}`;
}

function serialize(value, stack) {
  if (value === null) return 'null';
  if (typeof value === 'string') return escapeString(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number');
    return String(value);
  }
  if (typeof value !== 'object') throw new Error(`unsupported type: ${typeof value}`);
  if (stack.has(value)) throw new Error('cycle');
  stack.add(value);
  try {
    if (Array.isArray(value)) return serializeArray(value, stack);
    if (!isPlainObject(value)) throw new Error('non-plain object');
    return serializeObject(value, stack);
  } finally {
    stack.delete(value);
  }
}

export function referenceCanonicalize(value) {
  return serialize(value, new Set());
}
