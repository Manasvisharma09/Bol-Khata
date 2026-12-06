export function sanitizeLogText(value, secrets = []) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    for (const variant of new Set([secret, encodeURIComponent(secret)])) {
      text = text.replaceAll(variant, "[REDACTED]");
    }
  }
  return text
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED]")
    .replace(/\bAQ\.[0-9A-Za-z_-]{20,}\b/g, "[REDACTED]")
    .replace(/\b(api[_-]?key|owner[_-]?token)\s*[:=]\s*[^&\s,;]+/gi, "$1=[REDACTED]")
    .slice(0, 500);
}

export function classifyLiveDiagnostic(value) {
  const text = String(value ?? "");
  return {
    quota: /RESOURCE_EXHAUSTED|\bquota\b|rate[\s_-]*limit|\b429\b/i.test(text),
    timeout: /timed?\s*out|\btimeout\b|ETIMEDOUT|deadline exceeded/i.test(text),
  };
}
