// A connection's tool snapshot: what a list stores, the bounds a tool must keep, our names for its
// tools, how fresh the list is, and the operations inside the connection's object that routes 168 and 169 run.
//
// - Only a complete list replaces the snapshot: every page, within the caps (200 tools in a snapshot, 100 confirmed). A
//   failed or partial refresh changes no tool and marks nothing `gone` (drift.ts `listFailed`); the list stays stale, so
//   calls stay blocked (`upstream_unavailable`) and a live connection shows `unavailable`.
// - A tool the snapshot hasn't held is `new` and is never listed or called until an Admin confirms it. A tool
//   whose hash isn't the confirmed one is `changed`; one the list no longer names is `gone` (kept only when it was
//   reviewed: a `new` tool that leaves is dropped); one outside the admission bounds, or that the SDK left out, is
//   `rejected` and its text isn't stored.
// - Defaults (`withDefaults`) apply on connect only, as one confirm, each tool's start from defaults.ts. After that
//   every tool's mode is an Admin's word: a refresh never sets one.
// - A confirm is by name, hash and generation, against the `policyRev` the reviewer read (`ifRev`), and holds only in the
//   generation it was made in (`confirmedGen`, record.ts): a new generation (a credential or binding change) needs a new
//   one, and a remove and a new prepare start from an empty snapshot, so a name and hash that match again don't bring a
//   confirm back.
// - Freshness (`ttlMs`): no floor, at most 1 hour, 5 minutes for a 2025 server; per connection and credential generation
//   (record.ts drops `list` on any new generation), never shared. A failed refresh isn't tried again for 30 s.
// - Route 168 answers the stored snapshot. When it is stale it is refreshed first, through connectionCall (so the fence,
//   pause and the destination rule hold) and drift.ts's `afterCall`, which is what stores it: the reviewer always reads
//   what is stored, which is exactly what the model reads, never a live answer.
import type { Tool } from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { ConnectionListFreshness, ConnectionState, ConnectionTool, ConnectionTools, DefaultsApplied, HubErrorCode, HubResult } from '../index/contract'
import { CONNECTION_CAPS } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { HUB_TOOL_NAME, ServerToolNameSchema, TOOL_TEXT_MAX } from '../index/schemas'
import { canonicalJson, definitionHash } from './hash'
import { MCP_CALL_TIMEOUT_MS, MCP_TIMEOUT_MS } from '../oauth/http'
import type { ObjectOpContext } from './hooks'
import type { CallResult, ConnectionCallRequest } from './call'
import { confirmedCount, hiddenNow, isWriteMode, withSnapshot, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { hiddenTools, loadManifests, withoutFixed } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { classedBy, classOf, manifestOf, shownOf, startsOf } from './defaults'

/**
 * The admission bounds. Hard caps against a pathological or hostile definition (local `$ref` only, bounded size, depth,
 * properties and hops), sized so real servers' tools fit: Slack's official server writes long tool and parameter
 * descriptions (search syntax, message formatting), and the old 1024 and 200 rejected 13 of its 16 tools.
 * The whole snapshot is bounded apart (CONNECTION_CAPS.snapshotBytes, record.ts `withSnapshot`).
 */
export const TOOL_BOUNDS = {
  /** A schema's canonical JSON, in UTF-8 bytes. */
  schemaBytes: 64 * 1024,
  /** Schema levels (the root is level 1). */
  schemaDepth: 12,
  /** Property entries across a whole schema. */
  schemaProperties: 200,
  /** How many `$ref` hops a reference may take before it reaches a schema that isn't one. */
  refHops: 8,
  /** The tool's own description and title, in characters: what the record and the wire schemas hold (schemas.ts). */
  description: TOOL_TEXT_MAX.description,
  title: TOOL_TEXT_MAX.title,
  /** A description inside the schema (a parameter's, a `$defs` entry's), in characters. */
  nestedDescription: 2048,
} as const

/** The freshness rules. */
export const LIST_TTL = {
  maxMs: 3_600_000,
  legacyMs: 300_000,
  retryAfterFailureMs: 30_000,
  /**
   * How long a refresh made for one call lets that call out, whatever the list's own `ttlMs` (a server with no
   * cache hint lists `ttlMs: 0`, and a short one may lapse during the call's own awaits). A `tools/call` may take
   * MCP_CALL_TIMEOUT_MS (60 s) and the answer is checked against this when it lands, so the grace covers a read's
   * longest path: a handshake and a call, then on a session the server lost a new handshake and the call once more
   * (2 x (20 s + 60 s)), and a margin. It was 30 s, under the 20 s request timeout.
   */
  callGraceMs: 2 * (MCP_TIMEOUT_MS + MCP_CALL_TIMEOUT_MS) + 10_000,
  /** Route 168 lists again at most this often, even for a list that is never fresh (a `ttlMs` of 0). */
  readFloorMs: 30_000,
  /**
   * A call takes a whole list as fresh for at least this long after it was fetched, whatever its `ttlMs` (a server with
   * no cache hint lists `ttlMs: 0`, and would otherwise be listed again before every call).
   */
  callFloorMs: 60_000,
  /**
   * After a refresh that couldn't reach the server (`GRACE_CODES`), a confirmed tool may still be called on the last
   * whole list this long past its freshness. The tool's hash is pinned, and a changed list never lands in it. A list the
   * hub read and refused gets no grace (`withList` marks the held one incomplete), and a modern server's `HeaderMismatch`
   * on a changed definition marks it incomplete too, which ends the grace at once.
   */
  failedGraceMs: 600_000,
} as const

/** The states a connection's list may be refreshed in: a credential that works (or none needed). */
const REFRESHABLE: ReadonlySet<ConnectionState> = new Set(['needs_review', 'live', 'unavailable'])

// ---------- admission ----------

/** Where a JSON Schema keeps subschemas: a map of them, a list of them, or one. */
const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'] as const
const SCHEMA_LISTS = ['prefixItems', 'anyOf', 'oneOf', 'allOf'] as const
const SCHEMA_ONES = ['items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'propertyNames', 'not', 'if', 'then', 'else', 'contentSchema'] as const

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A local JSON pointer (`#`, `#/a/b`), read in the document, or undefined when it names nothing. */
function pointer(root: unknown, ref: string): unknown {
  if (ref === '#') return root
  if (!ref.startsWith('#/')) return undefined
  let node: unknown = root
  for (const raw of ref.slice(2).split('/')) {
    let part: string
    try {
      part = decodeURIComponent(raw).replaceAll('~1', '/').replaceAll('~0', '~')
    } catch {
      // Not a valid escape (`%ZZ`): it names nothing.
      return undefined
    }
    if (Array.isArray(node) && /^(0|[1-9][0-9]*)$/.test(part)) node = node[Number(part)]
    else if (isObject(node) && Object.hasOwn(node, part)) node = node[part]
    else return undefined
  }
  return node
}

/** Whether a schema keeps the bounds: size, depth, property count, nested descriptions, local references only. */
export function schemaWithinBounds(schema: unknown): boolean {
  if (!isObject(schema)) return false
  let text: string
  try {
    text = canonicalJson(schema)
  } catch {
    return false
  }
  if (new TextEncoder().encode(text).length > TOOL_BOUNDS.schemaBytes) return false
  let properties = 0
  /** Each schema object is walked once: a `$ref` target where it was first reached, a recursive one not again. */
  const seen = new Set<object>()
  const visit = (node: unknown, level: number): boolean => {
    if (typeof node === 'boolean') return true
    if (!isObject(node)) return false
    if (seen.has(node)) return true
    seen.add(node)
    if (level > TOOL_BOUNDS.schemaDepth) return false
    if (node.description !== undefined && (typeof node.description !== 'string' || node.description.length > TOOL_BOUNDS.nestedDescription)) return false
    if (node.$ref !== undefined) {
      // Local only, and resolved within a bounded number of hops (a reference to a reference to ...).
      let target: unknown = node
      for (let hop = 0; isObject(target) && target.$ref !== undefined; hop++) {
        if (hop >= TOOL_BOUNDS.refHops || typeof target.$ref !== 'string') return false
        target = pointer(schema, target.$ref)
        if (target === undefined) return false
      }
      // The target is held to the bounds wherever it lives (under a key the walk doesn't know, say `x_defs`).
      if (!visit(target, level + 1)) return false
    }
    for (const k of SCHEMA_MAPS) {
      const m = node[k]
      if (m === undefined) continue
      if (!isObject(m)) return false
      if (k === 'properties') properties += Object.keys(m).length
      if (properties > TOOL_BOUNDS.schemaProperties) return false
      for (const child of Object.values(m)) if (!visit(child, level + 1)) return false
    }
    // `dependencies` (draft 7): a schema, or a list of property names (not a schema), per name.
    if (node.dependencies !== undefined) {
      if (!isObject(node.dependencies)) return false
      for (const dep of Object.values(node.dependencies)) {
        if (Array.isArray(dep)) continue
        if (!visit(dep, level + 1)) return false
      }
    }
    for (const k of SCHEMA_LISTS) {
      const l = node[k]
      if (l === undefined) continue
      if (!Array.isArray(l)) return false
      for (const child of l) if (!visit(child, level + 1)) return false
    }
    for (const k of SCHEMA_ONES) {
      const one = node[k]
      if (one === undefined) continue
      // `items` as a list is the 2019-09 tuple form.
      if (k === 'items' && Array.isArray(one)) {
        for (const child of one) if (!visit(child, level + 1)) return false
      } else if (!visit(one, level + 1)) return false
    }
    return true
  }
  return visit(schema, 1)
}

/**
 * Whether a listed tool may be stored with its text. The name is checked apart: a name the record can't hold isn't
 * stored at all. A tool's `outputSchema` is never judged: the hub never stores it, never shows it to the model or a
 * reviewer, and never validates an answer against it (sdk.ts), so a large one no longer rejects a real tool. It still
 * counts in the definition's hash (hash.ts), so confirms made before this stay valid.
 */
export function toolWithinBounds(t: Tool): boolean {
  if (typeof t.description !== 'string' && t.description !== undefined) return false
  if ((t.description ?? '').length > TOOL_BOUNDS.description) return false
  if (t.title !== undefined && (typeof t.title !== 'string' || t.title.length > TOOL_BOUNDS.title)) return false
  if (!schemaWithinBounds(t.inputSchema) || t.inputSchema.type !== 'object') return false
  return true
}

// ---------- names ----------

const NAME_LIMIT = 50

async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** `<slug>_<tool>`, lower case, anything outside `[a-z0-9]` an underscore (before any cut). */
export const baseHubName = (slug: string, tool: string): string => `${slug}_${tool.toLowerCase().replace(/[^a-z0-9]/g, '_')}`

/**
 * Our names for the tools a list adds: the base name when it fits in 50 and no other tool (held or listed) shares
 * it; else cut, ending in `_` and 6 hex characters of the server name's hash (more if even that is taken). Which tools
 * clash is read from the whole list and the record at once, so a name doesn't depend on page order. A name the record
 * already holds is never given again, even a `gone` tool's.
 */
export function hubNamesFor(slug: string, adding: readonly { name: string; nameHash: string }[], held: readonly ConnectionToolRecord[]): Map<string, string> {
  const taken = new Set(held.map(t => t.hubName))
  const bases = new Map<string, number>()
  for (const a of adding) bases.set(baseHubName(slug, a.name), (bases.get(baseHubName(slug, a.name)) ?? 0) + 1)
  const out = new Map<string, string>()
  const plain: { name: string; base: string }[] = []
  const hashed: { name: string; base: string; nameHash: string }[] = []
  for (const a of adding) {
    const base = baseHubName(slug, a.name)
    if (base.length <= NAME_LIMIT && bases.get(base) === 1 && !taken.has(base)) plain.push({ name: a.name, base })
    else hashed.push({ ...a, base })
  }
  for (const p of plain) {
    out.set(p.name, p.base)
    taken.add(p.base)
  }
  // Hashed names in the order of their server names, so which one takes a longer suffix doesn't depend on page order.
  for (const h of [...hashed].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    for (let n = 6; n <= 24; n += 2) {
      const suffix = `_${h.nameHash.slice(0, n)}`
      const name = `${h.base.slice(0, NAME_LIMIT - suffix.length).replace(/_+$/, '')}${suffix}`
      if (!taken.has(name) && HUB_TOOL_NAME.test(name)) {
        out.set(h.name, name)
        taken.add(name)
        break
      }
    }
  }
  return out
}

// ---------- the snapshot ----------

/** One listed tool, hashed and judged before the synchronous commit (hashing is async; the commit isn't). */
export type ListedTool = { tool: Tool; defHash: string; nameHash: string; rejected: boolean }

/** A list read whole (drift.ts reads it from connectionCall's answer). */
export type ListRead = { tools: Tool[]; excluded: Tool[]; ttlMs: number | null; era: 'modern' | 'legacy' }

/**
 * Every listed tool hashed and judged: the SDK's excluded ones are `rejected`, as is any outside the bounds.
 * `marked`: a built connector's list: each tool's read or write mark, which rides as its read-only hint, is hashed too,
 * so a mark that changes is a changed tool (`changed`, confirmed again) like a changed description.
 */
export async function readList(list: ListRead, marked = false): Promise<ListedTool[]> {
  const out: ListedTool[] = []
  for (const [tools, excluded] of [[list.tools, false], [list.excluded, true]] as const) {
    for (const t of tools) {
      const def = t as Tool & { outputSchema?: unknown }
      let defHash: string
      try {
        const mark = marked ? (def.annotations?.readOnlyHint === true ? 'read' : 'write') : undefined
        defHash = await definitionHash({ name: def.name, title: def.title, description: def.description, inputSchema: def.inputSchema, outputSchema: def.outputSchema }, mark)
      } catch {
        // A definition JSON can't hold (it came from JSON, so this is defence only): rejected, with its name's hash.
        defHash = await sha256Hex(`unhashable:${String(def.name)}`)
        out.push({ tool: t, defHash, nameHash: await sha256Hex(String(def.name)), rejected: true })
        continue
      }
      let within: boolean
      try {
        within = toolWithinBounds(t)
      } catch {
        // Anything the walk can't read is outside the bounds, never a failed list.
        within = false
      }
      out.push({ tool: t, defHash, nameHash: await sha256Hex(String(def.name)), rejected: excluded || !within })
    }
  }
  return out
}

/** How long a list stays fresh: the server's word (no floor, at most an hour); a 2025 server's lists, 5 minutes. */
export const listTtlMs = (list: Pick<ListRead, 'era' | 'ttlMs'>): number =>
  list.era === 'legacy' ? LIST_TTL.legacyMs : Math.min(Math.max(0, list.ttlMs ?? 0), LIST_TTL.maxMs)

/** Whether the stored list is fresh now: complete, and inside its `ttlMs` (a `ttlMs` of 0 is never fresh). */
export const isFresh = (r: Pick<ConnectionRecord, 'list'>, nowMs: number): boolean =>
  r.list !== null && r.list.complete && nowMs < r.list.fetchedAtMs + r.list.ttlMs

/**
 * A tool that may be called now as `kind` (drift.ts's rule, without freshness): confirmed for this hash and generation, not
 * hidden. A `write` is a tool On (`write`) or Ask each time (`ask`); which send it takes is drift.ts's `writeModeRefusal`.
 */
export const callable = (r: Pick<ConnectionRecord, 'generation'>, t: ConnectionToolRecord, kind: 'read' | 'write'): boolean =>
  (kind === 'write' ? isWriteMode(t.mode) : t.mode === kind) && t.hidden === null && t.confirmedHash !== null && t.confirmedHash === t.defHash && t.confirmedGen === r.generation

/** How many tools may be called now (the `live` state's test). */
export const liveTools = (r: Pick<ConnectionRecord, 'generation' | 'tools'>): number =>
  r.tools.filter(t => callable(r, t, 'read') || callable(r, t, 'write')).length

/** The state after the snapshot or its confirms changed: `live` with a callable tool, `needs_review` without. Other states stay. */
export function stateAfter(r: ConnectionRecord): ConnectionState {
  if (!REFRESHABLE.has(r.state)) return r.state
  return liveTools(r) > 0 ? 'live' : 'needs_review'
}

/** Why a list can't be stored, or the tools it stores. Pure and synchronous: it runs inside the commit. */
export function nextTools(r: ConnectionRecord, listed: readonly ListedTool[], manifest: McpManifest | null = null): { ok: true; tools: ConnectionToolRecord[] } | { ok: false; code: HubErrorCode } {
  // A name the record can't hold isn't stored (and can't be called); the rest must be one each.
  const storable = listed.filter(l => ServerToolNameSchema.safeParse(l.tool.name).success)
  if (new Set(storable.map(l => l.tool.name)).size !== storable.length) return { ok: false, code: 'upstream_rejected' }
  if (storable.length > CONNECTION_CAPS.snapshotTools) return { ok: false, code: 'result_too_large' }
  const held = new Map(r.tools.map(t => [t.name, t] as const))
  const names = hubNamesFor(r.slug, storable.filter(l => !held.has(l.tool.name)).map(l => ({ name: l.tool.name, nameHash: l.nameHash })), r.tools)
  const tools: ConnectionToolRecord[] = []
  for (const l of storable) {
    const prev = held.get(l.tool.name)
    const hubName = prev?.hubName ?? names.get(l.tool.name)
    if (hubName === undefined) return { ok: false, code: 'upstream_rejected' }
    const reviewed = { mode: prev?.mode ?? 'new', confirmedHash: prev?.confirmedHash ?? null, confirmedGen: prev?.confirmedGen ?? null } as const
    if (l.rejected) {
      // Outside the bounds: no text from it is kept, and it can't be confirmed or called.
      tools.push({ name: l.tool.name, hubName, title: null, description: '', inputSchema: {}, readOnlyHint: null, defHash: l.defHash, ...reviewed, hidden: 'rejected' })
      continue
    }
    // Changed since its confirm: another hash, or a confirm from an older generation (it holds only in its own,
    // so the screens, the copy and the line say so rather than calling the tool live).
    const changed = reviewed.confirmedHash !== null && (reviewed.confirmedHash !== l.defHash || reviewed.confirmedGen !== r.generation)
    const hint = l.tool.annotations?.readOnlyHint
    tools.push({
      name: l.tool.name,
      hubName,
      title: typeof l.tool.title === 'string' ? l.tool.title : null,
      description: l.tool.description ?? '',
      // What the model reads: a reviewed server's fixed arguments left out (the hash above is of the server's own).
      inputSchema: withoutFixed(manifest, l.tool.name, l.tool.inputSchema as Record<string, unknown>),
      readOnlyHint: typeof hint === 'boolean' ? hint : null,
      defHash: l.defHash,
      ...reviewed,
      hidden: changed ? 'changed' : null,
    })
  }
  // A held tool the list doesn't name: `gone`, as it was (its text and review kept), unless it was never reviewed.
  const named = new Set(storable.map(l => l.tool.name))
  for (const t of r.tools) {
    if (named.has(t.name)) continue
    if (t.mode === 'new' && t.confirmedHash === null) continue
    tools.push({ ...t, hidden: 'gone' })
  }
  if (tools.length > CONNECTION_CAPS.snapshotTools) return { ok: false, code: 'result_too_large' }
  return { ok: true, tools }
}

/**
 * The record with a complete list stored: the tools, its freshness, the era it answered in, no last error, and the state
 * the tools now give. A list that can't be stored is recorded as a failed refresh instead (nothing else changes). `nowMs`
 * is when the list answered (afterCall's clock, before the hashing).
 */
export function withList(r: ConnectionRecord, listed: readonly ListedTool[], list: Pick<ListRead, 'era' | 'ttlMs'>, nowMs: number, manifest: McpManifest | null = null): ConnectionRecord {
  // A list read before the one stored now (its answer hashed while a newer one was stored): the newer one stays, its
  // tools and time with it. The list time never goes back.
  if (r.list !== null && nowMs < r.list.fetchedAtMs) return r
  // A list read whole and refused (a duplicate name, past the caps) showed what changed: the held list is marked
  // incomplete as well, so no grace and no token lets a call out on it (`listRefused`).
  const next = nextTools(r, listed, manifest)
  if (!next.ok) return listRefused(r, next.code, nowMs)
  const fresh: ConnectionListFreshness = { fetchedAtMs: nowMs, ttlMs: listTtlMs(list), complete: true }
  const stored = withSnapshot(r, next.tools, fresh)
  if (!stored.ok) return listRefused(r, 'result_too_large', nowMs)
  const withEra: ConnectionRecord = { ...stored.record, binding: { ...stored.record.binding, era: list.era }, lastError: null }
  return { ...withEra, state: stateAfter(withEra) }
}

/**
 * A refresh that failed (or a list that couldn't be stored): no tool changes and nothing is marked `gone`. The failure
 * is recorded (so it isn't tried again for 30 s), and a live connection whose list is stale and past its grace
 * (`failedGraceMs`) now shows `unavailable`.
 */
export function listFailed(r: ConnectionRecord, code: HubErrorCode, nowMs: number): ConnectionRecord {
  // A live connection whose last whole list is still in its grace stays live: its confirmed tools still run (freshForCall).
  const state: ConnectionState = r.state === 'live' && !isFresh(r, nowMs) && !inFailedGrace(r, code, nowMs) ? 'unavailable' : r.state
  return { ...r, lastError: { code, atMs: nowMs }, state }
}

/** A list the hub read and refused: a failed refresh whose held list is marked incomplete (`markedStale`), so no grace. */
export const listRefused = (r: ConnectionRecord, code: HubErrorCode, nowMs: number): ConnectionRecord => listFailed(markedStale(r), code, nowMs)

/**
 * The stored list marked no longer whole for later calls (a `HeaderMismatch` answer): the next call refreshes
 * first, and no list token a call holds (`refreshed`) matches an incomplete list. Its fetch time stays (the copy orders
 * by it), and so do the tools.
 */
export const markedStale = (r: ConnectionRecord): ConnectionRecord => (r.list === null || !r.list.complete ? r : { ...r, list: { ...r.list, complete: false } })

/** Whether a call may take the stored list as fresh: whole, and within its `ttlMs` or `callFloorMs`, the longer. */
export const isFreshForCall = (r: Pick<ConnectionRecord, 'list'>, nowMs: number): boolean =>
  r.list !== null && r.list.complete && nowMs < r.list.fetchedAtMs + Math.max(r.list.ttlMs, LIST_TTL.callFloorMs)

/** Until when a whole list still lets a confirmed tool's call out after a failed refresh (`failedGraceMs`). */
const graceUntil = (list: ConnectionListFreshness): number => list.fetchedAtMs + Math.max(list.ttlMs, LIST_TTL.callFloorMs) + LIST_TTL.failedGraceMs

/**
 * The failures a grace covers: the server couldn't be reached or asked us to wait, so nothing of a new list was seen.
 * A server's refusal, a list read and refused, or a credential the server turned down gets none.
 */
const GRACE_CODES: ReadonlySet<HubErrorCode> = new Set(['upstream_unavailable', 'rate_limited'])

/** Whether a failure (`code`) leaves the stored list in its grace: one `GRACE_CODES` covers, on a whole list within `failedGraceMs` of its freshness. */
export const inFailedGrace = (r: Pick<ConnectionRecord, 'list'>, code: HubErrorCode, nowMs: number): boolean =>
  GRACE_CODES.has(code) && r.list !== null && r.list.complete && nowMs < graceUntil(r.list)

/** Whether a refresh should go out now: stale, refreshable, not paused, and no failure in the last 30 s (an address or a built connector). */
export function shouldRefresh(r: ConnectionRecord, nowMs: number): boolean {
  if (isFresh(r, nowMs) || r.paused || !REFRESHABLE.has(r.state)) return false
  return r.lastError === null || nowMs >= r.lastError.atMs + LIST_TTL.retryAfterFailureMs
}

/** A read of route 168 lists again only when there is no list or it is `readFloorMs` old (a `ttlMs` of 0). */
export const shouldRefreshForRead = (r: ConnectionRecord, nowMs: number): boolean =>
  shouldRefresh(r, nowMs) && (r.list === null || !r.list.complete || nowMs >= r.list.fetchedAtMs + LIST_TTL.readFloorMs)

/**
 * The list a call started on: one a refresh made for it stored, or one usable when it began, by its fetch time.
 * `untilMs`: how long it lets this call out, fixed when the call started (from that list's own freshness,
 * never from a newer list's `ttlMs`). Absent on a token made before it existed: the stored list's `ttlMs` then.
 */
export type Refreshed = { fetchedAtMs: number; untilMs?: number }

/**
 * Whether a call may use the stored list: fresh for a call (`isFreshForCall`), or the list the call started on (one a
 * refresh made for it stored, or one fresh when it began) or a newer one, with no failure since, until `callGraceMs` past
 * that list's freshness, so a call isn't stopped by its own awaits. After a failed refresh, the last whole list for
 * `failedGraceMs` (the caller's tool is a confirmed one: drift.ts checks its hash against it). A list marked incomplete
 * (`markedStale`) ends each of these.
 */
export function freshForCall(r: Pick<ConnectionRecord, 'list' | 'lastError'>, refreshed: Refreshed | undefined, nowMs: number): boolean {
  if (isFreshForCall(r, nowMs)) return true
  if (r.lastError !== null && inFailedGrace(r, r.lastError.code, nowMs)) return true
  if (!refreshed || r.list === null || !r.list.complete || r.lastError !== null) return false
  // The stored list is the one the call started on or a newer one (another call's refresh may store one while
  // this call is in flight); the hash checks run against it. Until the deadline the call started with.
  const until = refreshed.untilMs ?? refreshed.fetchedAtMs + r.list.ttlMs + LIST_TTL.callGraceMs
  return r.list.fetchedAtMs >= refreshed.fetchedAtMs && nowMs < until
}

/** A call's token for the list it starts on, its deadline fixed now from that list's own freshness. */
const tokenOf = (list: ConnectionListFreshness): Refreshed => ({ fetchedAtMs: list.fetchedAtMs, untilMs: list.fetchedAtMs + Math.max(list.ttlMs, LIST_TTL.callFloorMs) + LIST_TTL.callGraceMs })

type RefreshCtx = Pick<ObjectOpContext, 'read' | 'call' | 'now' | 'commit'>

/**
 * The codes a list stopped before it was sent answers when the reason is the connection's own (no usable credential, a
 * refused destination): recorded as a failed refresh, so it backs off. A list stopped by a change (a confirm, a pause, a
 * new generation or state: `definition_changed`, `paused`, the state codes) is no failure: nothing is recorded.
 */
const STOPPED_FAILURES: ReadonlySet<HubErrorCode> = new Set(['needs_key', 'credentials_rejected', 'key_unavailable', 'scope_mismatch', 'invalid_args'])

/** A refresh's outcome: the record as it is after, and whether this refresh stored a complete list itself. */
/**
 * `bytes`: what a script's refresh read, stored or not. `tooLarge`: the refresh was refused as too large for the
 * script's budget (its answer may have been refused unread, by its Content-Length, so `bytes` can be 0).
 */
export type Refresh = { record: ConnectionRecord | null; stored: boolean; bytes?: number; tooLarge?: true; rejected?: true }

/** A script's budget: what its read may still read, and for how long. */
type Budget = { bytes: number; ms: number }

/**
 * One list, through connectionCall: drift.ts's `afterCall` stores it (answering ok only when it did) or records an
 * upstream failure. A list stopped before it was sent never reaches `afterCall`: its failure is recorded here only for
 * the connection's own reasons (`STOPPED_FAILURES`), and only under the fence read when it started, so a record that
 * moved meanwhile (recovered, a new generation) is never put back into `unavailable`.
 */
async function refreshNow(ctx: RefreshCtx, budget?: Budget): Promise<Refresh> {
  const start = ctx.read()
  if (!start) return { record: null, stored: false }
  const res = await ctx.call(budget ? { kind: 'list', budget } : { kind: 'list' })
  if (budget) {
    // A script's refresh: its bytes are reported, and a failure is never recorded (it may be the script's own budget).
    const bytes = res.ok ? (res.value.kind === 'list' ? (res.value.bytes ?? 0) : 0) : (res.bytes ?? 0)
    return {
      record: ctx.read(), stored: res.ok, bytes,
      ...(!res.ok && res.error.code === 'result_too_large' ? { tooLarge: true as const } : {}),
      // A list read whole that the snapshot couldn't hold (drift.ts): the script's call is refused for that, not spent.
      ...(!res.ok && res.error.code === 'upstream_rejected' && res.sent === 'no' ? { rejected: true as const } : {}),
    }
  }
  if (res.ok) return { record: ctx.read(), stored: true }
  if (res.sent === 'no' && STOPPED_FAILURES.has(res.error.code) && (start.lastError === null || ctx.read()?.lastError?.atMs === start.lastError.atMs)) {
    // Only on the list it started from: a newer list another call stored meanwhile isn't this failure's.
    ctx.commit({ generation: start.generation, policyRev: start.policyRev, state: start.state }, x => (x.lastError?.atMs === start.lastError?.atMs && (x.list?.fetchedAtMs ?? null) === (start.list?.fetchedAtMs ?? null) ? listFailed(x, res.error.code, ctx.now()) : x))
  }
  return { record: ctx.read(), stored: false }
}

/** A stale list refreshed through connectionCall. `forRead`: route 168's floor applies. */
export async function refreshIfStale(ctx: RefreshCtx, opts: { forRead?: boolean; budget?: Budget } = {}): Promise<Refresh> {
  const r = ctx.read()
  if (!r || !(opts.forRead ? shouldRefreshForRead(r, ctx.now()) : shouldRefresh(r, ctx.now()))) return { record: r, stored: false }
  return refreshNow(ctx, opts.budget)
}

/**
 * A read or write as the call path makes it ("a call on a stale list refreshes first"): when the list is stale it
 * is refreshed, and only a refresh that stored a complete list itself lets this call out (`refreshed`) even when the
 * list's own `ttlMs` says it is stale already. A refresh that failed, or whose store a change overtook, gives no token,
 * so the call is refused as stale and sends nothing.
 */
export async function callFresh(ctx: RefreshCtx, req: Exclude<ConnectionCallRequest, { kind: 'list' }>): Promise<CallResult> {
  const before = ctx.read()
  if (!before) return ctx.call(req)
  // Fresh when it begins (for a call: `callFloorMs` at least): the call keeps that list (or a newer one) through its own awaits.
  if (isFreshForCall(before, ctx.now())) return ctx.call({ ...req, refreshed: tokenOf(before.list!) })
  const budget = req.kind === 'read' ? req.budget : undefined
  if (budget) return scriptCallFresh(ctx, req as Extract<ConnectionCallRequest, { kind: 'read' }>, budget)
  const r = await refreshIfStale(ctx)
  const list = r.record?.list
  return ctx.call(r.stored && list ? { ...req, refreshed: tokenOf(list) } : req)
}

/**
 * A script's read on a stale list: the refresh is held to the script's budget and charged to the read
 * (what it read is added to the call's `bytes`, stored or not, refused or not), and the read gets only what is left.
 */
async function scriptCallFresh(ctx: RefreshCtx, req: Extract<ConnectionCallRequest, { kind: 'read' }>, budget: Budget): Promise<CallResult> {
  const startedMs = ctx.now()
  const r = await refreshIfStale(ctx, { budget })
  const listBytes = r.bytes ?? 0
  const left: Budget = { bytes: budget.bytes - listBytes, ms: budget.ms - (ctx.now() - startedMs) }
  if (r.tooLarge || left.bytes <= 0) return { ok: false, error: hubError('result_too_large'), sent: 'no', bytes: listBytes }
  if (r.rejected) return { ok: false, error: hubError('upstream_rejected'), sent: 'no', bytes: listBytes }
  if (left.ms <= 0) return { ok: false, error: hubError('upstream_unavailable'), sent: 'no', bytes: listBytes }
  const list = r.record?.list
  const res = await ctx.call({ ...req, budget: left, ...(r.stored && list ? { refreshed: tokenOf(list) } : {}) })
  if (res.ok) return res.value.kind === 'read' ? { ok: true, value: { ...res.value, bytes: (res.value.bytes ?? 0) + listBytes } } : res
  return { ...res, bytes: (res.bytes ?? 0) + listBytes }
}

/** Route 168's answer: the stored snapshot, exactly the text the model reads, with each tool's class and start (defaults.ts). */
export function toolsOf(r: ConnectionRecord, manifest: McpManifest | null): ConnectionTools {
  const starts = startsOf(r.tools, manifest)
  return {
    generation: r.generation,
    policyRev: r.policyRev,
    list: r.list ? { ...r.list } : null,
    manifest: classedBy(manifest) !== null,
    tools: r.tools.map((t): ConnectionTool => ({
      name: t.name, hubName: t.hubName, title: t.title, description: t.description, inputSchema: structuredClone(t.inputSchema),
      defHash: t.defHash, mode: t.mode, confirmedHash: t.confirmedHash, hidden: hiddenNow(r, t), readOnlyHint: t.readOnlyHint,
      class: classOf(manifest, t), start: starts.get(t.name) ?? null,
    })),
  }
}

// ---------- the operations inside the connection's object (hooks.ts objectOps) ----------

/**
 * Route 168 (inside the object): refreshed first when stale, then the stored snapshot, less the tools the manifest
 * hides under the policies on now (a tool stored while a policy showed it is gone the moment the policy is off).
 */
export async function snapshotToolsOp(ctx: ObjectOpContext): Promise<HubResult<ConnectionTools>> {
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const { record: r } = await refreshIfStale(ctx, { forRead: true })
  if (!r) return err('unknown_tool')
  const manifest = manifestOf(r, manifests)
  return ok(toolsOf(shownOf(r, hiddenTools(manifest, policies)), manifest))
}

const ConfirmOpSchema = z.strictObject({
  generation: z.int().min(1),
  ifRev: z.int().min(1),
  tools: z.array(z.strictObject({ name: ServerToolNameSchema, defHash: z.string().regex(/^[0-9a-f]{64}$/), mode: z.enum(['read', 'write', 'ask', 'off']) }))
    .min(1).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'each tool once'),
})
export type ConfirmOp = z.infer<typeof ConfirmOpSchema>

/** The confirm applied to a record, or why it's refused. Pure: it runs inside the commit. `manifest`: the record's (defaults.ts `manifestOf`). */
export function confirmed(r: ConnectionRecord, req: ConfirmOp, manifest: McpManifest | null, hiddenNow: ReadonlySet<string> = new Set()): { ok: true; record: ConnectionRecord } | { ok: false; code: HubErrorCode; detail: string } {
  if (req.generation !== r.generation) return { ok: false, code: 'connect_stale', detail: 'generation' }
  if (req.ifRev !== r.policyRev) return { ok: false, code: 'connect_stale', detail: 'rev' }
  const asked = new Map(req.tools.map(t => [t.name, t] as const))
  for (const t of req.tools) {
    const held = r.tools.find(x => x.name === t.name)
    // A tool the manifest hides now is listed to no one, so no reviewer saw it.
    if (!held || hiddenNow.has(t.name)) return { ok: false, code: 'invalid_args', detail: 'tool' }
    // The reviewer saw another definition than the one held now.
    if (held.defHash !== t.defHash) return { ok: false, code: 'connect_stale', detail: 'hash' }
    if (held.hidden === 'gone' || held.hidden === 'rejected') return { ok: false, code: 'invalid_args', detail: `tool_${held.hidden}` }
    // The floor: a built connector's tool not marked `read` in code can't be confirmed `read` (the mark rides as the
    // read-only hint). The confirmed mode is the authority; the mark only bounds it. A write mark may be confirmed `write`,
    // `ask` or `off`.
    if (r.binding.transport === 'connector' && t.mode === 'read' && held.readOnlyHint !== true) return { ok: false, code: 'invalid_args', detail: 'mark' }
    // The same floor from a manifest that classes tools: a tool it classes otherwise, or doesn't name, is never a read.
    if (classedBy(manifest) !== null && t.mode === 'read' && classOf(manifest, held) !== 'read') return { ok: false, code: 'invalid_args', detail: 'class' }
  }
  const tools = r.tools.map(t => {
    const a = asked.get(t.name)
    return a ? { ...t, mode: a.mode, confirmedHash: t.defHash, confirmedGen: r.generation, hidden: null } : t
  })
  if (confirmedCount(tools) > CONNECTION_CAPS.confirmedTools) return { ok: false, code: 'invalid_args', detail: 'confirmed_cap' }
  const next: ConnectionRecord = { ...r, tools, policyRev: r.policyRev + 1 }
  // An `unavailable` connection stays so until a list recovers it (withList): a confirm doesn't make a stale list usable.
  return { ok: true, record: { ...next, state: r.state === 'unavailable' ? 'unavailable' : stateAfter(next) } }
}

/**
 * Route 169 (inside the object): each tool `read`, `write`, `ask` or `off`, by name and hash, for this generation, against
 * `ifRev`. One synchronous step under the fence read here, so a call racing it either finished under the old confirm or
 * is stopped by the new `policyRev` (call.ts); never a mix.
 */
export async function confirmToolsOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<{ policyRev: number }>> {
  const parsed = ConfirmOpSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  const manifest = manifestOf(r, manifests)
  const judged = confirmed(r, parsed.data, manifest, hiddenTools(manifest, policies))
  if (!judged.ok) return err(judged.code, judged.detail)
  const written = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, () => judged.record)
  if (!written) return err('connect_stale', 'moved')
  return ok({ policyRev: written.policyRev })
}

const DefaultsOpSchema = ConfirmOpSchema.extend({
  tools: z.array(z.strictObject({ name: ServerToolNameSchema, defHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    .min(1).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'each tool once'),
})
export type DefaultsOp = z.infer<typeof DefaultsOpSchema>

/**
 * The defaults applied to a record (defaults.ts `startsOf`), or why they're refused. Pure: it runs inside the commit.
 * Only on connect, and only on exactly the tools the reviewer saw, each at the hash it saw (a list refresh keeps the
 * revision, so the hashes are what pin the text); then it is one confirm, with the confirm's floor and cap.
 */
export function withDefaults(r: ConnectionRecord, req: DefaultsOp, manifest: McpManifest | null, hiddenNow: ReadonlySet<string> = new Set()): { ok: true; record: ConnectionRecord; applied: Omit<DefaultsApplied, 'policyRev'> } | { ok: false; code: HubErrorCode; detail: string } {
  if (req.generation !== r.generation) return { ok: false, code: 'connect_stale', detail: 'generation' }
  if (req.ifRev !== r.policyRev) return { ok: false, code: 'connect_stale', detail: 'rev' }
  if (r.tools.some(t => t.confirmedHash !== null)) return { ok: false, code: 'invalid_args', detail: 'confirmed' }
  // The review saw the tools shown now (snapshot.ts `snapshotToolsOp`), so the defaults are of exactly those.
  const starts = startsOf(shownOf(r, hiddenNow).tools, manifest)
  // A tool that came or went since the review: the list is read again.
  if (starts.size !== req.tools.length || req.tools.some(t => !starts.has(t.name))) return { ok: false, code: 'connect_stale', detail: 'tools' }
  const tools = req.tools.map(t => ({ ...t, mode: starts.get(t.name)! }))
  const judged = confirmed(r, { generation: req.generation, ifRev: req.ifRev, tools }, manifest, hiddenNow)
  if (!judged.ok) return judged
  const count = (mode: string) => tools.filter(t => t.mode === mode).length
  return { ok: true, record: judged.record, applied: { read: count('read'), ask: count('ask'), off: count('off') } }
}

/** Route 169's defaults (inside the object): `withDefaults` in one synchronous step under the fence read here, as a confirm. */
export async function applyDefaultsOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<DefaultsApplied>> {
  const parsed = DefaultsOpSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  const manifest = manifestOf(r, manifests)
  const judged = withDefaults(r, parsed.data, manifest, hiddenTools(manifest, policies))
  if (!judged.ok) return err(judged.code, judged.detail)
  const written = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, () => judged.record)
  if (!written) return err('connect_stale', 'moved')
  return ok({ policyRev: written.policyRev, ...judged.applied })
}
