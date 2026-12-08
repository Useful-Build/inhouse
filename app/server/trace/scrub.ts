// Placeholder with the shared contract's signatures so the exporter can build and test before the real scrubber
// lands. It only catches the Worker's exact secret values and Anthropic keys; the real module replaces this file whole.
const MIN_KNOWN = 8
const ANTHROPIC_KEY = /sk-ant-[A-Za-z0-9_-]+/g

export function scrubSecrets(text: string, known: readonly string[]): string {
  let out = text.replace(ANTHROPIC_KEY, '[secret:anthropic]')
  for (const secret of known) if (secret.length >= MIN_KNOWN) out = out.split(secret).join('[secret:known]')
  return out
}

export function scrubDeep(value: unknown, known: readonly string[]): unknown {
  if (typeof value === 'string') return scrubSecrets(value, known)
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, known))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubDeep(item, known)]))
  }
  return value
}
