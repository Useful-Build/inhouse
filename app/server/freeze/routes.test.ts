// Stage 1 M7-0b (N78), the freeze: every route row (signed-in, webhook and public) and every access-matrix row, with its
// row number, byte for byte. Generated on `main` at the M7 start (43519752); a diff here is Lane 4 on its own (the M7
// plan, section 1). No regeneration script. M7-S changes only the webhook handlers' imports (N85): each row's method,
// pattern and access stay.
//
// Row numbers live in the tables' comments (`/* 91 */`), read from the two files' text (both stay where they are, N85),
// and checked to line up one to one with the tables' rows, so a row without its number fails here too.
import { describe, expect, it } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { publicRoutes, routes, webhookRoutes } from '../routes.ts'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

const SOURCES = import.meta.glob<string>(['../routes.ts', '../access-matrix.ts'], { query: '?raw', import: 'default', eager: true })
const source = (f: string): string => {
  const text = SOURCES[f]
  if (text === undefined) throw new Error(`no source ${f}`)
  return text
}

/** The numbered rows of a table file, in order: `/* n *\/ { method: 'M', pattern: 'P'`. */
const numbered = (text: string): { id: number; method: string; pattern: string }[] =>
  [...text.matchAll(/\/\* (\d+) \*\/ \{ method: '(\w+)', pattern: '([^']+)'/g)].map(m => ({ id: Number(m[1]), method: m[2]!, pattern: m[3]! }))

/** Each row with its number; throws when the numbers and the rows don't line up one to one. */
function withIds<R extends { method: string; pattern: string }>(file: string, rows: readonly R[]): ({ id: number } & R)[] {
  const ids = numbered(source(file))
  if (ids.length !== rows.length) throw new Error(`${file}: ${ids.length} numbered rows, ${rows.length} rows`)
  return rows.map((r, i) => {
    const n = ids[i]!
    if (n.method !== r.method || n.pattern !== r.pattern) throw new Error(`${file}: row ${i} is ${r.method} ${r.pattern}, numbered ${n.method} ${n.pattern}`)
    return { id: n.id, ...r }
  })
}

function render(): string {
  const table = (kind: string, rows: readonly { method: string; pattern: string }[]) => rows.map(r => ({ kind, method: r.method, pattern: r.pattern }))
  const all = [...table('signed-in', routes), ...table('webhook', webhookRoutes), ...table('public', publicRoutes)]
  const doc = {
    routes: withIds('../routes.ts', all).map(r => `${r.id} ${r.kind} ${r.method} ${r.pattern}`),
    accessMatrix: withIds('../access-matrix.ts', accessMatrix).map(r => JSON.stringify(r)),
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

describe('the routes freeze (M7-0b)', () => {
  it('every route row and access-matrix row is byte for byte the golden', async () => {
    expect(render()).toBe(golden('routes.golden.json'))
  })
})
