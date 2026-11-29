// Our names for a connection's tools (Stage 1 M4-T, N45): `<slug>_<tool>`, lower case, anything outside `[a-z0-9]` an
// underscore, at most 50 characters; a name that is cut or clashes ends in 6 hex characters (or more) of the server name's
// hash. Names are given at the first snapshot (snapshot.ts `hubNamesFor`, `nextTools`) and the read path finds a tool's
// one connection from its name (read.ts `slugOfName`). The properties, over hostile server names (every character the
// record takes, long ones, ones that differ only in case or punctuation) and every slug shape:
//  - each name is ours: at most 50, `HUB_TOOL_NAME`'s shape, starting `<slug>_`, and its slug reads back (so the per-call
//    check asks exactly that connection's object);
//  - names are unique within a connection, against every name it already holds, and across connections;
//  - names don't depend on page order, and a held tool keeps its name on every later list (never renamed or rebound);
//  - no reserved slug ever comes back from a name.
import { createHash } from 'node:crypto'
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { HUB_TOOL_NAME, RESERVED_CONNECTION_SLUGS } from '../index/schemas'
import { slugOfName } from './read'
import type { ConnectionRecord, ConnectionToolRecord } from './record'
import { hubNamesFor, nextTools, type ListedTool } from './snapshot'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const slugArb = fc.stringMatching(/^[a-z][a-z0-9]{1,23}$/).filter(s => !(RESERVED_CONNECTION_SLUGS as readonly string[]).includes(s))
/** Server names the record takes (`ServerToolNameSchema`): hostile ones, long ones, and clashing families. */
const serverNameArb = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9_.-]{1,128}$/),
  fc.constantFrom('search', 'Search', 'SEARCH', 's.e.a.r.c.h', 's-e-a-r-c-h', 's_e_a_r_c_h', 'search.', '.search', '__', '-', '.', 'a'.repeat(128), `${'x'.repeat(60)}1`, `${'x'.repeat(60)}2`),
)
const namesArb = fc.uniqueArray(serverNameArb, { minLength: 1, maxLength: 40 })

const listed = (name: string): ListedTool => ({ tool: { name, description: '', inputSchema: { type: 'object' } } as ListedTool['tool'], defHash: sha(`def:${name}`), nameHash: sha(name), rejected: false })
const recordOf = (slug: string, tools: ConnectionToolRecord[] = []): ConnectionRecord => ({
  v: 3, kind: 'mcp_runtime', accountId: `mcp:${slug}`, slug, removed: false, generation: 1, policyRev: 1,
  binding: { transport: 'https', path: 'none', connector: null, destinations: null, key: null, era: null, settings: {} },
  key: null, client: null, token: null, refresh: null, tools, list: null, trusted: false, adminMaySignIn: false, paused: false,
  state: 'needs_review', preparedBy: 'm', preparedAtMs: 0, lastError: null, listed: true,
})

function assertOurs(slug: string, names: Iterable<string>) {
  for (const n of names) {
    expect(n.length, n).toBeLessThanOrEqual(50)
    expect(n, n).toMatch(HUB_TOOL_NAME)
    expect(n.startsWith(`${slug}_`), n).toBe(true)
    expect(slugOfName(n), n).toBe(slug)
  }
}

describe('N45: names', () => {
  test.prop([slugArb, namesArb])('each name is ours, at most 50, unique, and reads back to its slug', (slug, names) => {
    const out = hubNamesFor(slug, names.map(n => ({ name: n, nameHash: sha(n) })), [])
    expect(out.size).toBe(names.length)
    assertOurs(slug, out.values())
    expect(new Set(out.values()).size).toBe(out.size)
  })

  test.prop([slugArb, namesArb.chain(n => fc.tuple(fc.constant(n), fc.shuffledSubarray(n, { minLength: n.length, maxLength: n.length })))])(
    'page order never changes a name',
    (slug, [names, shuffled]) => {
      const a = hubNamesFor(slug, names.map(n => ({ name: n, nameHash: sha(n) })), [])
      const b = hubNamesFor(slug, shuffled.map(n => ({ name: n, nameHash: sha(n) })), [])
      expect(Object.fromEntries([...b].sort())).toEqual(Object.fromEntries([...a].sort()))
    },
  )

  test.prop([slugArb, namesArb, namesArb])('a held tool keeps its name on every later list; a new one never takes a held name', (slug, first, second) => {
    const one = nextTools(recordOf(slug), first.map(listed))
    expect(one.ok).toBe(true)
    if (!one.ok) return
    const held = new Map(one.tools.map(t => [t.name, t.hubName] as const))
    const two = nextTools(recordOf(slug, one.tools), second.map(listed))
    expect(two.ok).toBe(true)
    if (!two.ok) return
    for (const t of two.tools) if (held.has(t.name)) expect(t.hubName, t.name).toBe(held.get(t.name))
    // Unique across what the record holds now (gone tools included): no name is ever given twice.
    expect(new Set(two.tools.map(t => t.hubName)).size).toBe(two.tools.length)
    assertOurs(slug, two.tools.map(t => t.hubName))
  })

  test.prop([fc.uniqueArray(slugArb, { minLength: 2, maxLength: 4 }), namesArb])('two connections never share a name', (slugs, names) => {
    const all = slugs.flatMap(slug => [...hubNamesFor(slug, names.map(n => ({ name: n, nameHash: sha(n) })), []).values()])
    expect(new Set(all).size).toBe(all.length)
  })

  test.prop([fc.constantFrom(...RESERVED_CONNECTION_SLUGS), serverNameArb])('a name starting with a reserved slug never names a connection', (reserved, name) => {
    expect(slugOfName(`${reserved}_${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`.slice(0, 50))).toBeNull()
  })
})
