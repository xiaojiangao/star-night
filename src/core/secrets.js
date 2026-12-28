export const SECRET_PATTERNS = [
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/g,
  /(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/gi,
  /["']?authorization["']?\s*[:=]\s*["']?[^"'\n,}]+["']?/gi,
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

const CODE_SECRET_VALUE = /(["']?\b(?:api[_-]?key|password|passwd|secret|token|authorization|credential|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key)\b["']?\s*[:=]\s*["'])([^"'\n]{3,})(["'])/gi;

/**
 * Code-aware redaction. Unlike the general redactor, this must not replace
 * ordinary assignments such as `password = new String(...)`: code evidence is
 * used for comprehension and citations, not just free text.
 */
export function redactCodeSecrets(value) {
  let text = String(value ?? '');
  for (const pattern of SECRET_PATTERNS.slice(0, 8)) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, '[REDACTED]');
  }
  text = text.replace(CODE_SECRET_VALUE, '$1[REDACTED]$3');
  return text;
}

export function redactStructuredSecrets(value, key = '') {
  if (/(?:api[_-]?key|password|passwd|secret|token|authorization|credential|private[_-]?key)/i.test(key)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(redactStructuredSecrets(parsed));
      }
    } catch {
      // Non-JSON text uses the free-text secret patterns below.
    }
    return redactSecrets(value);
  }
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
