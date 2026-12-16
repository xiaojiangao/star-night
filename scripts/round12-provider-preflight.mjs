#!/usr/bin/env node

const baseUrl = String(
  process.env.STARTNIGHT_SERVER_URL || 'http://127.0.0.1:43117',
).replace(/\/+$/, '');
const model = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
const profileId = process.env.STARTNIGHT_DEEPSEEK_PROFILE_ID || undefined;

const response = await fetch(`${baseUrl}/api/providers/preflight`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    model,
    ...(profileId ? { profileId } : {}),
    maxTokens: 64,
  }),
  signal: AbortSignal.timeout(45_000),
});
const body = await response.json().catch(() => ({}));
if (!response.ok || body.ok !== true) {
  process.stderr.write(JSON.stringify({
    ok: false,
    status: response.status,
    code: body.code ?? null,
    requestedModel: body.requestedModel ?? model,
    servedModel: body.servedModel ?? null,
    error: body.error ?? 'Provider preflight failed.',
  }, null, 2) + '\n');
  process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify(body.preflight, null, 2) + '\n');
}
