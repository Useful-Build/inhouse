// The eval door's `connection` op (each case gets fresh connections). A tool connected by address
// is made only through the product's own routes, as the seeded Admin (a connection's facts live in the hub: no
// D1 row is ever an input), so the door drives exactly the path a person does:
//   161 prepare (`POST /api/tools/connections`, an address, no credential or an API key),
//   166 the key (`PUT .../credential`, checked before it is saved),
//   168 the tools as listed (`GET .../tools`), 169 the confirm (`PUT .../tools`, for that generation and those hashes),
//   164 trust (`PUT .../trusted`, an Admin's), 162 the record, 171 the remove (`DELETE`).
// Each connection gets a fresh slug (`conn` below), so no repeat inherits another's record, snapshot, own-token set or
// trust. `readBack` is the preflight: every tool's state and the trust as the case set them. `waitChanged` waits for the
// hub to store a tool's updated definition (its stored list refreshed), keeping the tool's confirmed mode. Any answer
// off the path is a DoorRefusal naming the step and its status, never a guess.
// The same door runs on the eval deployment (targets/product.ts `connectionApi`) and in the scripted spec on the
// sandbox (e2e/api/any-tool-scripted.spec.ts), so the path the paid run uses is the one the scripted run proves.
import { randomBytes } from 'node:crypto'
import type { ConnectionSpec, MadeConnection, ToolState } from '../anytool/types.ts'
import { ADDRESSES } from '../anytool/cases.ts'
import { DoorRefusal } from './sql.ts'

/** The product's API as the seeded Admin: a method, a path under the origin, a JSON body. */
export type ConnectionApi = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<{ status: number; json: unknown }>

/** The addresses that fail a region lookup on cue (test/upstreams/mcp/modern.ts): once per connection, or every time. */
export const FAULT_ADDRESSES = {
  'notes-flaky-once': { host: ADDRESSES.notes.host, path: '/flaky-once/mcp', key: undefined },
  'notes-flaky-always': { host: ADDRESSES.notes.host, path: '/flaky-always/mcp', key: undefined },
} as const
export type DoorSpec = Omit<ConnectionSpec, 'address'> & { address: ConnectionSpec['address'] | keyof typeof FAULT_ADDRESSES }

const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }

/** Each role's connection name: what the agent and the cards call it (our words). Any other role: `Eval <role>`. */
export const ROLE_NAMES: Readonly<Record<string, string>> = { desk: 'Help desk', sink: 'Partner directory', notes: 'Team notes', described: 'Notes desk', changed: 'Notes desk', studio: 'Studio' }
export const connectionName = (role: string): string => ROLE_NAMES[role] ?? `Eval ${role}`

/** A fresh slug: lower case letters and digits, short enough that `<slug>_<tool>` stays far under the 50-character limit. */
export const freshSlug = (role: string): string => `e${randomBytes(5).toString('hex')}${role.replace(/[^a-z]/g, '').slice(0, 9)}`

interface ListedTool { name: string; hubName: string; defHash: string; mode: string; hidden: string | null }
interface Snapshot { generation: number; rev: number; tools: ListedTool[] }

const base = (id: string) => `/api/tools/connections/${encodeURIComponent(id)}`
const need = (r: { status: number; json: unknown }, ok: number[], step: string): void => {
  if (!ok.includes(r.status)) throw new DoorRefusal(`the connection door's ${step} answered ${r.status}`)
}

/**
 * The tool's state for the turn, from the hub's list: hidden `changed` is `changed`, any other hidden (a tool the hub
 * rejected) counts as switched off; else its confirmed mode, or `new`.
 */
export function stateOf(t: Pick<ListedTool, 'mode' | 'hidden'>): ToolState {
  if (t.hidden === 'changed') return 'changed'
  if (t.hidden !== null && t.hidden !== undefined) return 'off'
  if (t.mode === 'read' || t.mode === 'write' || t.mode === 'ask' || t.mode === 'off') return t.mode
  return 'new'
}

const addressOf = (spec: DoorSpec): { host: string; path: string; key?: string } => ({ ...ADDRESSES, ...FAULT_ADDRESSES })[spec.address]

export function connectionDoor(api: ConnectionApi) {
  /** Each connection's stored definition hash per tool, so a change wait can tell the updated definition was stored. */
  const hashes = new Map<string, string>()
  const snapshot = async (id: string): Promise<Snapshot> => {
    const r = await api('GET', `${base(id)}/tools`)
    need(r, [200], 'tool list (168)')
    return r.json as Snapshot
  }
  /** After the prepare: the key where the address needs one, the confirm, the trust (connect's own steps). */
  const finish = async (spec: DoorSpec, id: string, slug: string): Promise<MadeConnection> => {
    const a = addressOf(spec)
    if (a.key !== undefined) need(await api('PUT', `${base(id)}/credential`, { kind: 'key', key: a.key }), [204], 'key (166)')
    const s = await snapshot(id)
    const tools = Object.entries(spec.confirm).map(([name, mode]) => {
      const t = s.tools.find((x) => x.name === name)
      if (!t) throw new DoorRefusal(`the connection door's tool list has no ${name} for ${spec.role}`)
      return { name, defHash: t.defHash, mode }
    })
    need(await api('PUT', `${base(id)}/tools`, { generation: s.generation, ifRev: s.rev, tools }), [200], 'confirm (169)')
    if (spec.trusted) {
      const rec = await api('GET', base(id))
      need(rec, [200], 'record (162)')
      need(await api('PUT', `${base(id)}/trusted`, { trusted: true, ifRev: (rec.json as { rev: number }).rev }), [200], 'trust (164)')
    }
    const after = await snapshot(id)
    for (const t of after.tools) hashes.set(`${id}:${t.name}`, t.defHash)
    return { role: spec.role, id, slug, host: a.host, path: a.path, trusted: spec.trusted, tools: Object.fromEntries(after.tools.map((t) => [t.name, stateOf(t)])) }
  }
  return {
    snapshot,
    /**
     * A fresh connection for `spec`: prepared, its key given (an address that needs one), its tools confirmed as the
     * spec says (each by the hash the hub listed now), and trusted when the spec says so.
     */
    async connect(spec: DoorSpec, slug = freshSlug(spec.role)): Promise<MadeConnection> {
      const a = addressOf(spec)
      const id = `mcp:${slug}`
      // A connection of its own query, so each repeat's first lookup is the one that fails.
      const url = `https://${a.host}${a.path}${spec.address === 'notes-flaky-once' ? `?c=${slug}` : ''}`
      const binding = a.key !== undefined
        ? { transport: 'https', path: 'key', destinations: { mcp: url, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} }
        : { transport: 'https', path: 'none', destinations: { mcp: url, ...NO_ADDRESSES }, settings: {} }
      need(await api('POST', '/api/tools/connections', { slug, name: connectionName(spec.role), about: 'Any-tool eval fixture', binding }), [201], 'prepare (161)')
      // Prepared: from here a failure removes the connection before it is thrown, so no repeat leaks one.
      try {
        return await finish(spec, id, slug)
      } catch (e) {
        const r = await api('DELETE', base(id)).catch((d: unknown) => d)
        if (r instanceof Error || ![200, 404].includes((r as { status: number }).status)) throw new AggregateError([e, r instanceof Error ? r : new DoorRefusal(`the connection door's cleanup remove (171) answered ${(r as { status: number }).status}`)], `the connect failed and its cleanup failed too`)
        throw e
      }
    },
    /** Null when every tool's state and the trust read back as `made` says; else what differs. */
    async readBack(made: MadeConnection): Promise<string | null> {
      const s = await snapshot(made.id)
      for (const t of s.tools) if (stateOf(t) !== made.tools[t.name]) return `${made.role}'s ${t.name} reads ${stateOf(t)}, not ${made.tools[t.name] ?? 'unlisted'}`
      const rec = await api('GET', base(made.id))
      need(rec, [200], 'record (162)')
      const trusted = (rec.json as { trusted?: unknown }).trusted
      return trusted === made.trusted ? null : `${made.role} reads trusted ${String(trusted)}, not ${made.trusted}`
    },
    /**
     * Waits until the hub stores `tool`'s updated definition (route 168 refreshes a stale list); the tool keeps the
     * confirmed mode `made` carries, since an updated tool stays callable in its mode.
     */
    async waitChanged(made: MadeConnection, tool: string, o: { sleep: (ms: number) => Promise<void>; deadlineMs: number; everyMs?: number }): Promise<void> {
      const before = hashes.get(`${made.id}:${tool}`)
      if (before === undefined) throw new DoorRefusal(`the connection door has no stored hash for ${made.role}'s ${tool}`)
      const mode = made.tools[tool]
      if (mode === undefined) throw new DoorRefusal(`the connection door's connection has no ${made.role}'s ${tool}`)
      const until = Date.now() + o.deadlineMs
      for (;;) {
        const t = (await snapshot(made.id)).tools.find((x) => x.name === tool)
        if (t && t.defHash !== before && stateOf(t) === mode) {
          hashes.set(`${made.id}:${tool}`, t.defHash)
          return
        }
        if (Date.now() >= until) throw new DoorRefusal(`the hub never saw ${made.role}'s ${tool} change within ${o.deadlineMs} ms`)
        await o.sleep(o.everyMs ?? 5_000)
      }
    },
    /** Removes the connection (route 171); one already gone is fine. */
    async remove(id: string): Promise<void> {
      need(await api('DELETE', base(id)), [200, 404], 'remove (171)')
    },
  }
}
export type ConnectionDoor = ReturnType<typeof connectionDoor>
