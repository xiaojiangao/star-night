export const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/g,
  /(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/gi,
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

export function assertNoSecret(value, label = '内容') {
  if (containsSecret(value)) {
    const error = new Error(`${label}包含疑似密钥，已拒绝。`);
    error.code = 'SECRET_REJECTED';
    throw error;
  }
  return true;
}
