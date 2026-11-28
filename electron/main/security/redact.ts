const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk[_-][A-Za-z0-9\-_]{16,}/g,
  /nvapi-[A-Za-z0-9\-_]{16,}/g,
  /ya29\.[0-9A-Za-z\-_]{16,}/g,
  /GOCSPX-[0-9A-Za-z\-_]{12,}/g,
  /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
  /(api[_-]?key\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /(client[_-]?secret\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /(refresh[_-]?token\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /(access[_-]?token\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

export function redactSecrets(input: string): string {
  if (!input) return '';
  let out = input;
  for (const rx of SECRET_PATTERNS) {
    out = out.replace(rx, (match, prefix) => {
      if (typeof prefix === 'string' && prefix.length > 0 && prefix !== match) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function maskSecret(secret: string | null | undefined): string {
  if (!secret || secret.length < 8) return secret ? '••••••••' : '';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}
