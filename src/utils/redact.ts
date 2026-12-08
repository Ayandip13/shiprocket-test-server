const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'access_token',
  'authorization',
  'x-api-key',
  'secret',
  'webhook_secret',
  'jwt_secret',
  'shiprocket_password',
  'shiprocket_webhook_secret',
]);

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

