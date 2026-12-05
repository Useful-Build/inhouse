// Scoring for the dictation accuracy eval: word error rate over normalised words, and exact match on the entities.
// Pure code, so each rule has a test.

/** Lower case, with the punctuation a reader ignores gone, but `$`, `#`, `-`, `.` and `,` kept where they are part of a number, id or price. */
export function words(text: string): string[] {
  return text.toLowerCase()
    .replace(/[^a-z0-9$#.,\-\s]/g, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^[.,\-]+|[.,\-]+$/g, ''))
    .filter(w => w !== '')
}

/** Word error rate: (substitutions + deletions + insertions) / reference words. 0 is perfect; it can pass 1. */
export function wer(reference: string, hypothesis: string): number {
  const r = words(reference)
  const h = words(hypothesis)
  if (r.length === 0) return h.length === 0 ? 0 : 1
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j)
  for (let i = 1; i <= r.length; i++) {
    const cur = [i]
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[h.length]! / r.length
}

/** Whether `entity` is in `text` whole: same characters (case aside), not inside a longer number or word. Spaces in the text around it don't matter. */
export function hasEntity(text: string, entity: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ')
  const t = norm(text)
  const e = norm(entity)
  const edge = /[a-z0-9]/
  for (let at = t.indexOf(e); at !== -1; at = t.indexOf(e, at + 1)) {
    const before = t[at - 1]
    const after = t[at + e.length]
    // A trailing `.` or `,` is sentence punctuation unless a digit follows it ("$12.50" is not "$12").
    const afterOk = after === undefined || !(edge.test(after) || ((after === '.' || after === ',') && /[0-9]/.test(t[at + e.length + 1] ?? '')))
    const beforeOk = before === undefined || !edge.test(before) || !edge.test(e[0]!)
    if (beforeOk && afterOk) return true
  }
  return false
}

export interface Scored { id: string; kind: string; reference: string; hypothesis: string; wer: number; entities: { entity: string; ok: boolean }[] }

export function summarise(rows: readonly Scored[]) {
  const kinds = [...new Set(rows.map(r => r.kind))]
  const part = (list: readonly Scored[]) => {
    const ents = list.flatMap(r => r.entities)
    return { phrases: list.length, wer: list.reduce((s, r) => s + r.wer, 0) / Math.max(1, list.length), entities: ents.length, entityExact: ents.filter(e => e.ok).length / Math.max(1, ents.length) }
  }
  return { all: part(rows), byKind: Object.fromEntries(kinds.map(k => [k, part(rows.filter(r => r.kind === k))])) }
}
