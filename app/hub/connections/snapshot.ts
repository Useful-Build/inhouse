// A connection's tool snapshot: what a list stores, the bounds a tool must keep, our names for its
// tools, how fresh the list is, and the operations inside the connection's object that routes 168 and 169 run.
//
// - Only a complete list replaces the snapshot: every page. A failed or partial refresh changes no tool and marks
//   nothing `gone` (drift.ts `listFailed`); the list stays stale, so calls stay blocked (`upstream_unavailable`) and a
//   live connection shows `unavailable`. A list is never refused whole for one tool's sake: a tool past the snapshot cap
//   (CONNECTION_CAPS.snapshotTools) is left out and counted (`notStored`), a second tool under one name is left out,
//   and a tool whose name a call can't carry is kept as `rejected`.
// - Before connect a tool is `new`: never listed or called until the connect's confirm. After connect (a tool confirmed
//   under this binding) a tool the server adds takes its reviewed manifest's start when the manifest names it
//   (defaults.ts `manifestStart`: a read On, others Needs approval, as on connect, so a sign-in again that asks more
//   scopes brings their tools as connect would). Any other takes Needs approval at once (`ask`, marked `added`): it is
//   listed to the agent and every use waits for an approval, whatever its read-only hint says, since no one reviewed it.
//   An `added` tool the manifest names (added before its review did, or before a list read the review) takes the
//   manifest's start at the next list: no Admin set it, so there is no one's word to keep.
//   A confirmed tool the server updates (a new description or schema, so a new hash) keeps its mode and stays callable
//   with the new definition: its confirm moves to the new hash (decision 0033 as amended on 2026-12-10: the approval
//   follows the tool, as in Claude Code). The one exception is a read whose read mark turned write (`readStepsDown`): it
//   becomes Ask each time, never hidden. One confirmed as anything but a read stays a write when its server starts marking it
//   read-only (defaults.ts `turnsRead`). A confirm made before a binding change is `changed` until an Admin confirms again;
//   one the list no longer names is `gone` (kept only when an Admin reviewed it: a `new` or an added tool that leaves is
//   dropped); one outside the admission bounds, or that the SDK left out, is `rejected`: its text isn't stored, only why
//   (`rejectedWhy`, a closed set a reviewer reads).
// - Defaults (`withDefaults`) apply on connect only, as one confirm, each tool's start from defaults.ts. After that
//   every tool's mode is an Admin's word or its manifest's; a refresh sets one only for a tool it adds (its manifest's
//   start, else Needs approval) or a read it steps down to Ask each time.
// - A confirm is by name, hash and generation, against the `policyRev` the reviewer read (`ifRev`), and holds for the
//   connection's life (record.ts `confirmHolds`): a new sign-in, key or sign-in details keep it, and a remove and a new
//   prepare start from an empty snapshot, so a name and hash that match again don't bring a confirm back. A tool stored
//   `changed` (only a rule before this one stored it) is cleared by its next list (`recover.ts`).
// - Freshness (`ttlMs`): no floor, at most 1 hour, 5 minutes for a 2025 server; per connection and credential generation
//   (record.ts drops `list` on any new generation), never shared. A failed refresh isn't tried again for 30 s.
// - Route 168 answers the stored snapshot. When it is stale it is refreshed first, through connectionCall (so the fence,
//   pause and the destination rule hold) and drift.ts's `afterCall`, which is what stores it: the reviewer always reads
//   what is stored, which is exactly what the model reads, never a live answer.
import type { Tool } from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { ConnectionCheckChanges, ConnectionListFreshness, ConnectionState, ConnectionTool, ConnectionTools, DefaultsApplied, HubErrorCode, HubResult, ToolRefusal } from '../index/contract'
import { CONNECTION_CAPS } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { HUB_TOOL_NAME, ServerToolNameSchema, TOOL_TEXT_MAX } from '../index/schemas'
import { canonicalJson, definitionHash, sha256Hex } from './hash'
import { MCP_CALL_TIMEOUT_MS, MCP_TIMEOUT_MS } from '../oauth/http'
import type { ObjectOpContext } from './hooks'
import type { CallResult, ConnectionCallRequest } from './call'
import { confirmHolds, isWriteMode, samePolicy, withSnapshot, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { alwaysAsks, hiddenTools, isBulk, loadManifests, spendOf, withoutFixed } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { classedBy, classOf, classOn, manifestOf, manifestStart, shownOf, startsOf, turnsRead } from './defaults'

/**
 * The admission bounds. Hard caps against a pathological or hostile definition (local `$ref` only, bounded size, depth,
 * properties and hops), sized so real servers' tools fit: Slack's official server writes long tool and parameter
 * descriptions (search syntax, message formatting).
 * The whole snapshot is bounded apart (CONNECTION_CAPS.snapshotBytes, record.ts `withSnapshot`).
 *
 * `schemaBytes` is what bounds a schema's cost: the prompt and code-mode declarations it becomes, what the record stores
 * and the walk here. The property count only refuses a schema made of thousands of tiny entries. Measured on the vendors'
 * API documents: Mailchimp's campaign create and edit take 232 and 231 entries (41 segment condition types of about 4
 * fields each) in about 43 KB; Klaviyo's widest tool inside the byte and depth bounds takes 105.
 */
export const TOOL_BOUNDS = {
  /** A schema's canonical JSON, in UTF-8 bytes. */
  schemaBytes: 64 * 1024,
  /** Schema levels (the root is level 1). */
  schemaDepth: 12,
  /** Property entries across a whole schema: twice Mailchimp's widest tool (232). */
  schemaProperties: 500,
  /** How many `$ref` hops a reference may take before it reaches a schema that isn't one. */
  refHops: 8,
  /** The tool's own description and title, in characters: what the record and the wire schemas hold (schemas.ts). */
  description: TOOL_TEXT_MAX.description,
  title: TOOL_TEXT_MAX.title,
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
   * (2 x (20 s + 60 s)), and a margin.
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
   * whole list this long past its freshness, at the definition that list stored (nothing of a newer list was seen). A
   * list the hub read and refused gets no grace (`withList` marks the held one incomplete), and a modern server's
   * `HeaderMismatch` on a changed definition marks it incomplete too, which ends the grace at once.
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

/**
 * The first bound a schema breaks, or null: size, depth, property count, local references only, and a shape the walk
 * can read. A nested description has no length rule of its own: the schema's bytes bound every one of them together,
 * and a real server's parameter can carry a long one (a rule language, a query syntax).
 */
export function schemaRefusal(schema: unknown): ToolRefusal | null {
  if (!isObject(schema)) return 'schema_shape'
  let text: string
  try {
    text = canonicalJson(schema)
  } catch {
    return 'schema_shape'
  }
  if (new TextEncoder().encode(text).length > TOOL_BOUNDS.schemaBytes) return 'schema_too_large'
  let properties = 0
  /** Each schema object is walked once: a `$ref` target where it was first reached, a recursive one not again. */
  const seen = new Set<object>()
  const each = (children: readonly unknown[], level: number): ToolRefusal | null => {
    for (const child of children) {
      const why = visit(child, level)
      if (why !== null) return why
    }
    return null
  }
  const visit = (node: unknown, level: number): ToolRefusal | null => {
    if (typeof node === 'boolean') return null
    if (!isObject(node)) return 'schema_shape'
    if (seen.has(node)) return null
    seen.add(node)
    if (level > TOOL_BOUNDS.schemaDepth) return 'schema_too_deep'
    if (node.description !== undefined && typeof node.description !== 'string') return 'schema_shape'
    if (node.$ref !== undefined) {
      // Local only, and resolved within a bounded number of hops (a reference to a reference to ...).
      let target: unknown = node
      for (let hop = 0; isObject(target) && target.$ref !== undefined; hop++) {
        if (hop >= TOOL_BOUNDS.refHops || typeof target.$ref !== 'string') return 'schema_ref'
        target = pointer(schema, target.$ref)
        if (target === undefined) return 'schema_ref'
      }
      // The target is held to the bounds wherever it lives (under a key the walk doesn't know, say `x_defs`).
      const why = visit(target, level + 1)
      if (why !== null) return why
    }
    for (const k of SCHEMA_MAPS) {
      const m = node[k]
      if (m === undefined) continue
      if (!isObject(m)) return 'schema_shape'
      if (k === 'properties') properties += Object.keys(m).length
      if (properties > TOOL_BOUNDS.schemaProperties) return 'schema_too_wide'
      const why = each(Object.values(m), level + 1)
      if (why !== null) return why
    }
    // `dependencies` (draft 7): a schema, or a list of property names (not a schema), per name.
    if (node.dependencies !== undefined) {
      if (!isObject(node.dependencies)) return 'schema_shape'
      const why = each(Object.values(node.dependencies).filter(dep => !Array.isArray(dep)), level + 1)
      if (why !== null) return why
    }
    for (const k of SCHEMA_LISTS) {
      const l = node[k]
      if (l === undefined) continue
      if (!Array.isArray(l)) return 'schema_shape'
      const why = each(l, level + 1)
      if (why !== null) return why
    }
    for (const k of SCHEMA_ONES) {
      const one = node[k]
      if (one === undefined) continue
      // `items` as a list is the 2019-09 tuple form.
      const why = k === 'items' && Array.isArray(one) ? each(one, level + 1) : visit(one, level + 1)
      if (why !== null) return why
    }
    return null
  }
  return visit(schema, 1)
}

/**
 * Why a listed tool can't be stored with its text, or null. The name is checked apart (`nextTools`). A tool's
 * `outputSchema` is never judged: the hub never stores it, never shows it to the model or a reviewer, and never
 * validates an answer against it (sdk.ts), so a large one rejects no tool. It still counts in the
 * definition's hash (hash.ts).
 */
export function toolRefusal(t: Tool): ToolRefusal | null {
  if (typeof t.description !== 'string' && t.description !== undefined) return 'schema_shape'
  if ((t.description ?? '').length > TOOL_BOUNDS.description) return 'text_too_long'
  if (t.title !== undefined && typeof t.title !== 'string') return 'schema_shape'
  if (t.title !== undefined && t.title.length > TOOL_BOUNDS.title) return 'text_too_long'
  return schemaRefusal(t.inputSchema) ?? (t.inputSchema.type !== 'object' ? 'schema_shape' : null)
}

// ---------- names ----------

const NAME_LIMIT = 50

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
export type ListedTool = { tool: Tool; defHash: string; nameHash: string; rejected: boolean; why?: ToolRefusal }

/** A list read whole (drift.ts reads it from connectionCall's answer). */
export type ListRead = { tools: Tool[]; excluded: Tool[]; ttlMs: number | null; era: 'modern' | 'legacy' }

/**
 * Every listed tool hashed and judged: the SDK's excluded ones are `rejected`, as is any outside the bounds, each with
 * why (`why`).
 * `marked`: a built connector's list: each tool's read or write mark, which rides as its read-only hint, is hashed too,
 * so a mark that changes is an updated tool like a changed description (and a read whose mark turns write steps down:
 * `readStepsDown`).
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
        out.push({ tool: t, defHash, nameHash: await sha256Hex(String(def.name)), rejected: true, why: 'schema_shape' })
        continue
      }
      const why: ToolRefusal | null = excluded ? 'header_rule' : toolRefusal(t)
      out.push({ tool: t, defHash, nameHash: await sha256Hex(String(def.name)), ...(why === null ? { rejected: false } : { rejected: true, why }) })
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
 * A tool that may be called now as `kind` (drift.ts's rule, without freshness): confirmed for this hash, not hidden. A `write` is a tool On (`write`) or Ask each time (`ask`); which send it takes is drift.ts's `writeModeRefusal`.
 */
export const callable = (t: ConnectionToolRecord, kind: 'read' | 'write'): boolean =>
  (kind === 'write' ? isWriteMode(t.mode) : t.mode === kind) && t.hidden === null && t.confirmedHash === t.defHash

/** How many tools may be called now (the `live` state's test). */
export const liveTools = (r: Pick<ConnectionRecord, 'tools'>): number =>
  r.tools.filter(t => callable(t, 'read') || callable(t, 'write')).length

/** The state after the snapshot or its confirms changed: `live` with a callable tool, `needs_review` without. Other states stay. */
export function stateAfter(r: ConnectionRecord): ConnectionState {
  if (!REFRESHABLE.has(r.state)) return r.state
  return liveTools(r) > 0 ? 'live' : 'needs_review'
}

/** The nearest name the record can hold for a server's name a call can't carry, or null when nothing of it is left. */
function shownName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const shown = name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 128)
  return /[A-Za-z0-9]/.test(shown) ? shown : null
}

/** A stored tool's share of the snapshot's JSON, in UTF-8 bytes (its text and the comma after it). */
const storedBytes = (t: ConnectionToolRecord): number => new TextEncoder().encode(JSON.stringify(t)).byteLength + 1

/**
 * The tools a list stores, and how many it named past the caps (`notStored`). Pure and synchronous: it runs inside the
 * commit. One tool's fault never refuses the list:
 * - a name a call can't carry (outside `ServerToolNameSchema`) is kept `rejected` under the nearest name the record can
 *   hold, so a reviewer sees it was offered; never under a name another tool has;
 * - of two tools under one name, the first by list order is kept (a call by that name is the server's to route);
 * - past the caps (CONNECTION_CAPS: how many tools, and the bytes of their JSON), the tools the record already holds
 *   stay (a longer list never drops a reviewed tool), then the rest by name, so what is stored doesn't depend on page
 *   order. A tool too large for the room left is passed over, and a smaller one after it may still fit.
 */
export function nextTools(r: ConnectionRecord, listed: readonly ListedTool[], manifest: McpManifest | null = null): { ok: true; tools: ConnectionToolRecord[]; notStored: number } | { ok: false; code: HubErrorCode } {
  const held = new Map(r.tools.map(t => [t.name, t] as const))
  const entries = new Map<string, ListedTool>()
  for (const l of listed) {
    if (ServerToolNameSchema.safeParse(l.tool.name).success && !entries.has(l.tool.name)) entries.set(l.tool.name, l)
  }
  for (const l of listed) {
    if (ServerToolNameSchema.safeParse(l.tool.name).success) continue
    const name = shownName(l.tool.name)
    const prev = name === null ? undefined : held.get(name)
    if (name === null || entries.has(name) || (prev !== undefined && prev.rejectedWhy !== 'name')) continue
    entries.set(name, { ...l, rejected: true, why: 'name' })
  }
  const names = hubNamesFor(r.slug, [...entries].filter(([name]) => !held.has(name)).map(([name, l]) => ({ name, nameHash: l.nameHash })), r.tools)
  // Connected: an Admin confirmed a tool. Only then does a list add a tool by itself.
  const connected = r.tools.some(t => confirmHolds(t) && t.added !== true)
  const recordOf = (name: string, l: ListedTool): ConnectionToolRecord | null => {
    const prev = held.get(name)
    const hubName = prev?.hubName ?? names.get(name)
    if (hubName === undefined) return null
    // A tool no Admin has confirmed (it just arrived, or it waited as `new`), on a connected connection: the start its
    // reviewed manifest names it with, as on connect; else Needs approval, at the hash it has now, never a read, whatever
    // it says of itself. A tool still `added` is no Admin's word either, so a manifest that names it now gives its start.
    const named = manifestStart(manifest, name)
    const adds = connected && !l.rejected && (prev === undefined || (prev.mode === 'new' && prev.confirmedHash === null) || (prev.added === true && named !== null))
    const start = adds ? named : null
    const hint = l.tool.annotations?.readOnlyHint
    const readOnlyHint = typeof hint === 'boolean' ? hint : null
    const kept = { mode: prev?.mode ?? 'new', confirmedHash: prev?.confirmedHash ?? null, confirmedGen: prev?.confirmedGen ?? null, ...(prev?.added ? { added: true as const } : {}), ...(prev?.addedLate || turnsRead(r, prev, readOnlyHint) ? { addedLate: true as const } : {}) } as const
    const reviewed = adds
      ? start !== null
        ? { mode: start, confirmedHash: l.defHash, confirmedGen: r.generation } as const
        : { mode: 'ask', confirmedHash: l.defHash, confirmedGen: r.generation, added: true } as const
      // An update to a confirmed tool: the approval follows the tool, so the confirm moves to the hash it has now, in the
      // same mode (a read whose read mark turned write: Ask each time). A tool stored `changed` comes back so.
      : prev !== undefined && !l.rejected && confirmHolds(prev)
        ? { ...kept, mode: readStepsDown(r, manifest, prev, { name, readOnlyHint }) ? 'ask' as const : prev.mode, confirmedHash: l.defHash }
        : kept
    // Outside the bounds: no text from it is kept, only why, and it can't be confirmed or called.
    if (l.rejected) return { name, hubName, title: null, description: '', inputSchema: {}, readOnlyHint: null, defHash: l.defHash, ...reviewed, hidden: 'rejected', ...(l.why ? { rejectedWhy: l.why } : {}) }
    return {
      name,
      hubName,
      title: typeof l.tool.title === 'string' ? l.tool.title : null,
      description: l.tool.description ?? '',
      // What the model reads: a reviewed server's fixed arguments left out (the hash above is of the server's own).
      inputSchema: withoutFixed(manifest, name, l.tool.inputSchema as Record<string, unknown>),
      readOnlyHint,
      defHash: l.defHash,
      ...reviewed,
      hidden: null,
    }
  }
  // A held tool the list doesn't name: `gone`, as it was (its text and review kept), unless no Admin ever reviewed it
  // (a `new` tool, or one a list added): that one is dropped, so tools a server renames never fill the snapshot.
  const gone = r.tools.filter(t => !entries.has(t.name) && !(t.mode === 'new' && t.confirmedHash === null) && t.added !== true).map(({ rejectedWhy: _, ...t }): ConnectionToolRecord => ({ ...t, hidden: 'gone' }))
  let bytes = 2 + gone.reduce((n, t) => n + storedBytes(t), 0)
  const stored = new Map<string, ConnectionToolRecord>()
  // Room goes to the tools an Admin confirmed first (they are policy; one a list added carries a hash but is no one's
  // word yet), then the other held tools, then the rest; by name in each.
  const policy = (name: string) => held.get(name)?.confirmedHash != null && held.get(name)?.added !== true
  const rank = (name: string) => (policy(name) ? 0 : held.has(name) ? 1 : 2)
  const byRoom = [...entries.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
  for (const name of byRoom) {
    const t = recordOf(name, entries.get(name)!)
    if (t === null) return { ok: false, code: 'upstream_rejected' }
    if (gone.length + stored.size >= CONNECTION_CAPS.snapshotTools || bytes + storedBytes(t) > CONNECTION_CAPS.snapshotBytes) {
      // A tool an Admin confirmed is never dropped for room (they go first, so only their own growth gets here). One a
      // list added is left out and counted like any other.
      if (policy(name)) return { ok: false, code: 'result_too_large' }
      continue
    }
    bytes += storedBytes(t)
    stored.set(name, t)
  }
  // In the server's own order, then the ones that left.
  return { ok: true, tools: [...[...entries.keys()].flatMap(name => stored.get(name) ?? []), ...gone], notStored: entries.size - stored.size }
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
  // A list read whole and refused (its confirmed tools no longer fit the snapshot, or a tool in it can't be given a hub
  // name) showed what changed: the held list is marked incomplete as well, so no grace and no token lets a call out on
  // it (`listRefused`).
  const next = nextTools(r, listed, manifest)
  if (!next.ok) return listRefused(r, next.code, nowMs)
  const fresh: ConnectionListFreshness = { fetchedAtMs: nowMs, ttlMs: listTtlMs(list), complete: true }
  const stored = withSnapshot(r, next.tools, fresh)
  if (!stored.ok) return listRefused(r, 'result_too_large', nowMs)
  const { notStored: _, ...rest } = stored.record
  const withEra: ConnectionRecord = { ...rest, binding: { ...rest.binding, era: list.era }, lastError: null, ...(next.notStored > 0 ? { notStored: next.notStored } : {}) }
  // A read stepped down to Ask each time is a new policy: in-flight reads of it and writes pinned to the old revision
  // stop. An update that only moved a confirm to its new hash is the same policy (record.ts `samePolicy`).
  const revised = samePolicy(r, withEra) ? withEra : { ...withEra, policyRev: r.policyRev + 1 }
  return { ...revised, state: stateAfter(revised) }
}

const inUse = (t: ConnectionToolRecord): boolean => t.hidden === null || t.hidden === 'changed'

/**
 * What a stored list changed, as counts only, read off the tools before and after `withList`: its rules decided every
 * mode and every `hidden`, so nothing is judged again here. A tool never held (or still waiting as `new`) is `added`; one
 * held before with another definition or a lower level, or back from `gone` or `rejected`, is `updated`; one the agent can't use any more
 * (the list dropped it, or it is outside the bounds now) is `removed`.
 */
export function listChanges(before: readonly ConnectionToolRecord[], after: readonly ConnectionToolRecord[]): ConnectionCheckChanges {
  const held = new Map(before.map(t => [t.name, t] as const))
  const now = new Set(after.filter(t => t.hidden === null).map(t => t.name))
  const n: ConnectionCheckChanges = { added: 0, addedAsk: 0, updated: 0, updatedAsk: 0, removed: before.filter(t => inUse(t) && !now.has(t.name)).length }
  for (const t of after) {
    if (t.hidden !== null) continue
    const prev = held.get(t.name)
    if (prev === undefined || (prev.mode === 'new' && t.mode !== 'new')) {
      n.added++
      if (t.mode !== 'read') n.addedAsk++
      continue
    }
    // A read whose mark turned write (`readStepsDown`): its text, so its hash, may be the same as before.
    const asksNow = prev.mode === 'read' && t.mode === 'ask'
    if (asksNow) n.updatedAsk++
    if (asksNow || prev.defHash !== t.defHash || prev.hidden !== null) n.updated++
  }
  return n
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
 * never from a newer list's `ttlMs`).
 */
export type Refreshed = { fetchedAtMs: number; untilMs: number }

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
  return r.list.fetchedAtMs >= refreshed.fetchedAtMs && nowMs < refreshed.untilMs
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

/**
 * A refresh's outcome: the record as it is after, and whether this refresh stored a complete list itself.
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
  const res = await ctx.call(budget ? { kind: 'list', budget } : { kind: 'list', shared: true })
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
      defHash: t.defHash, mode: t.mode, confirmedHash: t.confirmedHash, hidden: t.hidden, readOnlyHint: t.readOnlyHint,
      class: classOn(r, manifest, t), start: starts.get(t.name) ?? null, rejectedWhy: t.hidden === 'rejected' ? t.rejectedWhy ?? null : null,
      added: t.added === true, ...(spendOf(manifest, t.name) !== null ? { spends: true as const } : {}), ...(isBulk(manifest, t.name) ? { bulk: true as const } : {}),
    })),
    notStored: r.notStored ?? 0,
  }
}

// ---------- the operations inside the connection's object (hooks.ts objectOps) ----------

const ConfirmOpSchema = z.strictObject({
  generation: z.int().min(1),
  ifRev: z.int().min(1),
  tools: z.array(z.strictObject({ name: ServerToolNameSchema, defHash: z.string().regex(/^[0-9a-f]{64}$/), mode: z.enum(['read', 'write', 'ask', 'off']) }))
    .min(1).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'each tool once'),
})
export type ConfirmOp = z.infer<typeof ConfirmOpSchema>

/**
 * Whether an update may keep a read a read (`readStepsDown`): on a built connector only one its code marks `read` (the
 * mark rides as the read-only hint), and under a manifest that classes tools only one it classes `read`.
 */
const mayBeRead = (r: Pick<ConnectionRecord, 'binding'>, manifest: McpManifest | null, t: Pick<ConnectionToolRecord, 'name' | 'readOnlyHint'>): boolean =>
  !(r.binding.transport === 'connector' && t.readOnlyHint !== true) && !(classedBy(manifest) !== null && classOf(manifest, t) !== 'read')

/**
 * Whether an update steps a read down to Ask each time: the tool is a read, and its new definition may no longer be
 * confirmed one (`mayBeRead`), or its own read mark turned write (the read-only hint was `true` and no longer is). So a
 * tool that now says it writes never keeps running as a read, and still works, on Ask each time. A reviewed manifest
 * that classes the tool a read is the authority over its hint (as at connect, defaults.ts `manifestStart`): the hint
 * counts only on a server whose manifest doesn't class it.
 */
export const readStepsDown = (r: Pick<ConnectionRecord, 'binding'>, manifest: McpManifest | null, prev: Pick<ConnectionToolRecord, 'mode' | 'readOnlyHint' | 'hidden' | 'confirmedHash' | 'defHash'>, next: Pick<ConnectionToolRecord, 'name' | 'readOnlyHint'>): boolean =>
  prev.mode === 'read' && (!mayBeRead(r, manifest, next) || (!classedRead(manifest, next) && next.readOnlyHint !== true && (prev.readOnlyHint === true || hintUnknown(prev))))

/** Whether a reviewed manifest classes the tool a read (`classOf` falls back to the hint only with no classes). */
export const classedRead = (manifest: McpManifest | null, t: Pick<ConnectionToolRecord, 'name' | 'readOnlyHint'>): boolean =>
  classedBy(manifest) !== null && classOf(manifest, t) === 'read'

/**
 * Whether a held tool's stored hint may not be the one its read was confirmed with: a `changed` one already holds the
 * new list's text and hint (stored while it was hidden), and a `rejected` one keeps none. A `gone` one was either of
 * those first when it holds no hint or another definition than the confirmed one. Coming back unmarked, it steps down as
 * a fresh flip would, since whether its mark turned can't be told.
 */
const hintUnknown = (t: Pick<ConnectionToolRecord, 'hidden' | 'readOnlyHint' | 'confirmedHash' | 'defHash'>): boolean =>
  t.hidden === 'changed' || t.hidden === 'rejected' || (t.hidden === 'gone' && (t.readOnlyHint === null || t.confirmedHash !== t.defHash))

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
    // The floor: a built connector's tool not marked `read` in code can't be confirmed `read`. The confirmed
    // mode is the authority; the mark only bounds it. A write mark may be confirmed `write`, `ask` or `off`.
    if (r.binding.transport === 'connector' && t.mode === 'read' && held.readOnlyHint !== true) return { ok: false, code: 'invalid_args', detail: 'mark' }
    // One that spends or changes many records always asks: it can't be set to Always allow, and a read held from before the review isn't kept.
    if ((t.mode === 'write' || t.mode === 'read') && alwaysAsks(manifest, t.name)) return { ok: false, code: 'invalid_args', detail: spendOf(manifest, t.name) !== null ? 'spends' : 'bulk' }
    // The same floor from the tool's class (defaults.ts `classOn`: a manifest's word, else the server's own read-only
    // hint), whatever the transport; a read already held at this hash (confirmed before this floor) is kept, not granted.
    if (t.mode === 'read' && !(held.mode === 'read' && held.confirmedHash === t.defHash) && classOn(r, manifest, held) !== 'read') return { ok: false, code: 'invalid_args', detail: 'class' }
  }
  const tools = r.tools.map((t): ConnectionToolRecord => {
    const a = asked.get(t.name)
    if (!a) return t
    // An Admin's word now: the list's own mark goes, but not that the server added it late (its hint stays untrusted).
    const { added, ...rest } = t
    return { ...rest, ...(added ? { addedLate: true as const } : {}), mode: a.mode, confirmedHash: t.defHash, confirmedGen: r.generation, hidden: null }
  })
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
  // The review saw the tools shown now (tools-read.ts `snapshotToolsOp`), so the defaults are of exactly those.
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
