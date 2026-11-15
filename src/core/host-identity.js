/**
 * C1: trusted local host identity.
 *
 * HTTP request bodies may contain reviewer/appliedBy/identity/deviceId fields,
 * but those are untrusted input. The server composition root builds this
 * object once; approval and review services consume it directly.
 */
export class HostIdentityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HostIdentityError';
    this.code = code;
  }
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HostIdentityError('IDENTITY_INVALID', `${label} 必须是非空字符串。`);
  }
  return value;
}

export function createHostIdentity({
  identity = process.env.STARTNIGHT_HOST_IDENTITY || 'local-user',
  deviceId = process.env.STARTNIGHT_HOST_DEVICE_ID || null,
} = {}) {
  if (deviceId != null && (typeof deviceId !== 'string' || !deviceId.trim())) {
    throw new HostIdentityError('DEVICE_INVALID', 'deviceId 必须是非空字符串或 null。');
  }
  return Object.freeze({
    identity: requiredString(identity, 'identity'),
    deviceId: deviceId == null ? null : deviceId,
  });
}

export function assertHostIdentity(value) {
  if (!value || typeof value !== 'object') {
    throw new HostIdentityError('IDENTITY_REQUIRED', '缺少可信宿主身份。');
  }
  return createHostIdentity({ identity: value.identity, deviceId: value.deviceId ?? null });
}
