export const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/g,
  /(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/gi,
  /[\"']?authorization[\"']?\s*[:=]\s*[\"']?(?:bearer\s+)?[^\"'\s,}]+[\"']?/gi,
  /[\"']?(?:credential|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key)[\"']?\s*[:=]\s*[\"']?[^\"'\s,}]+[\"']?/gi,
];

export function containsSecret(value) {
  const text = String(value ?? '');
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

/**
 * SEC-06: secrets are removed before content reaches prompts, logs or Agent
 * messages. The evidence object itself stays untouched so verbatim citation
 * verification still compares the original bytes.
 */
export function redactSecrets(value) {
  let text = String(value ?? '');
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, '[REDACTED]');
  }
  return text;
}

const CODE_SECRET_VALUE = /(\b(?:api[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*["'])([^"'\n]{3,})(["'])/gi;

/**
 * Code-aware redaction. Unlike the general redactor, this must not replace
 * ordinary assignments such as `password = new String(...)`: code evidence is
 * used for comprehension and citations, not just free text.
 */
export function redactCodeSecrets(value) {
  let text = String(value ?? '');
  text = text.replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED]');
  text = text.replace(/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/g, '[REDACTED]');
  text = text.replace(CODE_SECRET_VALUE, '$1[REDACTED]$3');
  return text;
}

export function redactStructuredSecrets(value, key = '') {
  if (/(?:api[_-]?key|password|passwd|secret|token|authorization|credential|private[_-]?key)/i.test(key)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactStructuredSecrets(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .map(([childKey, childValue]) => [
        childKey,
        redactStructuredSecrets(childValue, childKey),
      ]));
  }
  return value;
}

export function assertNoSecret(value, label = '内容') {
  if (containsSecret(value)) {
    const error = new Error(`${label}包含疑似密钥，已拒绝。`);
    error.code = 'SECRET_REJECTED';
    throw error;
  }
  return true;
}
