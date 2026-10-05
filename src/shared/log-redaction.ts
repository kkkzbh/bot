const SECRET_ENV_KEY_PATTERN = /(?:API_?KEY|TOKEN|SECRET|PASSWORD|COOKIE|CREDENTIAL)/i;
const MIN_SECRET_LENGTH = 8;

export function configuredSecretValues(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([key, value]) => SECRET_ENV_KEY_PATTERN.test(key) && (value?.length ?? 0) >= MIN_SECRET_LENGTH)
    .map(([, value]) => value as string)
    .sort((left, right) => right.length - left.length);
}

export function redactAdminLogContent(content: string, secretValues = configuredSecretValues(process.env)): string {
  let redacted = content;
  for (const secret of secretValues) redacted = redacted.split(secret).join('[REDACTED]');
  return redacted
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]')
    .replace(/([?&](?:access_token|refresh_token|api_key|token|key)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|cookie|session[_-]?secret|password)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?secret|password|token|cookie|credential|secret)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]');
}

