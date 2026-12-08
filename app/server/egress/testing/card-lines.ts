// What a connected write's card must show of its arguments (server/egress/mcp-writes.test.ts). Never imported by the Worker.
import { expect } from 'vitest'
import { argumentLines } from '../../outbox/operations/mcp-tool-call.ts'

/**
 * The card shows every value, each on its own line, nothing cut. Each leaf (an empty container counts as one) must end
 * its line exactly as the card spells it (`: ` then its JSON, or `[]` / `{}`), so `1.0` can't pass for `1` or `[ ]` for
 * `[]` (round 1, Opus 7). That exact tail, read back, must also be the leaf as a value of its own type, so a text
 * "[]" can't pass for an empty list. Only the line's end is read: a `: ` inside the path or a string can't match.
 */
export function expectCardShows(args: Record<string, unknown>) {
  const lines = argumentLines(args)
  const leaves: unknown[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) { if (v.length === 0) leaves.push([]); v.forEach(walk) }
    else if (v !== null && typeof v === 'object') { const e = Object.values(v); if (e.length === 0) leaves.push({}); e.forEach(walk) }
    // As JSON carries it (the arguments arrive as JSON): -0 is 0 there.
    else leaves.push(JSON.parse(JSON.stringify(v)) as unknown)
  }
  Object.values(args).forEach(walk)
  expect(lines).toHaveLength(Math.max(1, leaves.length))
  const spelled = (leaf: unknown) => (Array.isArray(leaf) ? '[]' : leaf !== null && typeof leaf === 'object' ? '{}' : JSON.stringify(leaf))
  leaves.forEach((leaf, k) => {
    const line = lines[k]!
    const tail = spelled(leaf)
    expect(line.endsWith(`: ${tail}`), `${line} ends with ": ${tail}"`).toBe(true)
    expect(JSON.parse(line.slice(line.length - tail.length)) as unknown, line).toStrictEqual(leaf)
  })
  for (const l of lines) expect(l).not.toMatch(/[\n\r]/)
}
