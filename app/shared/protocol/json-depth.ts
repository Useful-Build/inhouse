// How deep a JSON value nests, for the structured-output caps of the wire protocol (index.ts re-exports both). Kept
// apart so index.ts stays under its size cap.

/**
 * The deepest nesting (arrays and objects) a structured-output schema or value may have. The local channel refuses a
 * line nested past 256 levels (the runner's LOCAL_MAX_DEPTH), so a deeper value would fail the run `protocol` and lose
 * finished work: capped well below it.
 */
export const STRUCTURED_MAX_DEPTH = 64

/**
 * How deep a JSON value nests: 0 for a scalar, 1 for `{}` or `[]`, one more per level. Iterative, so it never throws
 * (however deep the value), and stops counting past `limit` (returns `limit + 1`).
 */
export function jsonDepth(value: unknown, limit = STRUCTURED_MAX_DEPTH): number {
  let max = 0
  const stack: [unknown, number][] = [[value, 0]]
  while (stack.length > 0) {
    const [v, d] = stack.pop()!
    if (v === null || typeof v !== 'object') continue
    const depth = d + 1
    if (depth > limit) return limit + 1
    if (depth > max) max = depth
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth])
  }
  return max
}
