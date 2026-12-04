// The two raw-input checks on a connected tool's write arguments (Stage 2 A5 L3). Shared so the product's schema
// (server/outbox/operations/mcp-tool-call.ts) and the hub's gateway (hub/outbox-entry/gateway.ts) refuse the same
// things. Both are iterative, so a deeply nested body never overflows the call stack, and both run on the raw input:
// zod's record drops an own `__proto__` key, so a check on a parsed result can't see what was sent.

const FORMAT_CHAR = /\p{Cf}/u

/**
 * Stage 2 A5 (L3): true when any argument object key or string value at any depth contains a Unicode format character
 * (`\p{Cf}`: bidi controls, zero-width characters, soft hyphens, tag characters and similar). Iterative so a deeply
 * nested object never overflows the call stack.
 */
export function argsHaveFormatChars(args: unknown): boolean {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (FORMAT_CHAR.test(v)) return true
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (FORMAT_CHAR.test(k)) return true
        stack.push(val)
      }
    }
  }
  return false
}

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * True when any argument object key at any depth is `__proto__`, `constructor` or `prototype`. A real tool never needs
 * them, and they are the keys a parser may drop or treat specially (zod's record drops an own `__proto__`), so what the
 * schema parses would differ from what was sent. Run on the raw input, before zod parses it. Iterative, like the above.
 */
export function argsHaveReservedKeys(args: unknown): boolean {
  const stack: unknown[] = [args]
  while (stack.length > 0) {
    const v = stack.pop()
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i])
    } else if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (RESERVED_KEYS.has(k)) return true
        stack.push(val)
      }
    }
  }
  return false
}
