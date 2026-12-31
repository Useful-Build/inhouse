// A tool's class and the mode it starts in: the one place both are decided. Route 168 shows them (`class`, `start`),
// route 169's defaults apply them (snapshot.ts `withDefaults`, for the connect ladder and the chat's connect card), and
// the confirm's floor reads the class (snapshot.ts `confirmed`).
//
// - The class: a reviewed manifest's (connectors/mcp/manifests/), matched by the connection's exact endpoint; a tool the
//   manifest doesn't name is a `write`. With no manifest (an address, a chat-found server, a built connector), or one
//   whose review classed no tool yet (a catalog entry: `classedBy`), the server's own word: `readOnlyHint === true` is
//   a `read`, anything else a `write`.
// - The start: a `read` is Always allow (`read`), every other class Needs approval (`ask`), so no tool a server offers
//   starts Blocked (`off`): every tool the snapshot holds may be in use.
// - Defaults apply on connect only (`withDefaults` refuses once any tool was confirmed). A tool that appears later
//   takes the start its reviewed manifest names it with (`manifestStart`), as it would have on connect; one the
//   manifest doesn't name, or any on a server no review classed, takes Needs approval whatever it says of itself
//   (snapshot.ts `nextTools`).
import type { ToolClass, ToolStart } from '../index/contract'
import { alwaysAsks, hiddenTools, loadManifests, manifestFor } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import type { ObjectOpContext } from './hooks'
import { confirmHolds, type ConnectionRecord, type ConnectionToolRecord } from './record'

/** The manifest for a record's endpoint, or null: a built connector, or an address no review knows. */
export function manifestOf(r: Pick<ConnectionRecord, 'binding'>, manifests: readonly McpManifest[]): McpManifest | null {
  const mcp = r.binding.destinations?.mcp
  return mcp === undefined ? null : manifestFor(mcp, manifests)
}

/**
 * The record less the tools its manifest hides under the policies on now (manifests/index.ts `hiddenTools`): what every
 * list, the review and the prompt see. Read on every projection, never stored, so a policy turned off hides its tools
 * at once.
 */
export function shownOf<R extends Pick<ConnectionRecord, 'tools'>>(r: R, hidden: ReadonlySet<string>): R {
  return hidden.size === 0 ? r : { ...r, tools: r.tools.filter(t => !hidden.has(t.name)) }
}

/**
 * The record with each tool that always asks (manifests/types.ts `spends` and `bulk`) on Needs approval, whatever level
 * it was given before the review named it. A projection like `shownOf`, so no stored level has to be rewritten.
 */
export const alwaysAsk = <R extends Pick<ConnectionRecord, 'tools'>>(r: R, manifest: McpManifest | null): R =>
  manifest === null ? r : { ...r, tools: r.tools.map(t => ((t.mode === 'write' || t.mode === 'read') && alwaysAsks(manifest, t.name) ? { ...t, mode: 'ask' as const } : t)) }

/**
 * The record as every send, recheck and drift check judges it (call.ts, write-call.ts): the levels the lists show
 * (`alwaysAsk`), never the stored ones, so a tool shown as asking is also sent as one. Synchronous, for a last check with
 * no await before its send.
 */
export const judgedAs = (r: ConnectionRecord | null, manifests: readonly McpManifest[]): ConnectionRecord | null =>
  r === null ? null : alwaysAsk(r, manifestOf(r, manifests))

/** The record now, less the tools its manifest hides under the policies on now (`shownOf`), each tool that always asks asking (`alwaysAsk`); null with no record. */
export async function shownNow(ctx: Pick<ObjectOpContext, 'read' | 'policies'>): Promise<ConnectionRecord | null> {
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const r = ctx.read()
  if (!r) return null
  const manifest = manifestOf(r, manifests)
  return alwaysAsk(shownOf(r, hiddenTools(manifest, policies)), manifest)
}

/**
 * The manifest whose review classed tools, or null. A catalog entry's manifest names its endpoint and classes nothing
 * until its tools are reviewed: read as "every tool is a write", it locked each one out of being a read (Blocked on
 * connect, and the confirm's floor refused `read` for all of them). It says nothing about classes, so the server's own
 * word holds, as for an address no review knows.
 */
export const classedBy = (manifest: McpManifest | null): McpManifest | null =>
  manifest !== null && Object.keys(manifest.tools).length > 0 ? manifest : null

/** A tool's class (the module header). */
export function classOf(manifest: McpManifest | null, t: Pick<ConnectionToolRecord, 'name' | 'readOnlyHint'>): ToolClass {
  const classed = classedBy(manifest)
  const cls = classed !== null ? (Object.hasOwn(classed.tools, t.name) ? classed.tools[t.name]! : 'write') : t.readOnlyHint === true ? 'read' : 'write'
  // A tool that always asks is never a read, whatever its hint says; a send or a destructive one keeps its class.
  return cls === 'read' && alwaysAsks(manifest, t.name) ? 'write' : cls
}

/**
 * A tool's class on its record, what the page shows and the confirm's floor holds to. A tool the server added after
 * connect (`added`, then `addedLate`), or started marking read-only after an Admin confirmed it as something else
 * (`addedLate`), is a write whatever its hint says: the hint is the server's word alone, and only a reviewed manifest
 * classes it a read. A built connector's read mark is our own code's, so it counts there.
 */
export const classOn = (r: Pick<ConnectionRecord, 'binding'>, manifest: McpManifest | null, t: Pick<ConnectionToolRecord, 'name' | 'readOnlyHint' | 'added' | 'addedLate'>): ToolClass =>
  classOf(manifest, r.binding.transport !== 'connector' && (t.added === true || t.addedLate === true) ? { name: t.name, readOnlyHint: null } : t)

/**
 * Whether a list marks a tool read-only that an Admin confirmed as anything but a read while it carried no such mark:
 * no one reviewed the new mark, so the tool stays a write from then on (`addedLate`). A tool still in its first review
 * takes the mark it has then, the one the review shows, and one that is a read already doesn't change. An unknown old
 * mark (null, as for a tool that was outside the bounds) counts too: it can't be told from a turn.
 */
export const turnsRead = (r: Pick<ConnectionRecord, 'binding'>, prev: Pick<ConnectionToolRecord, 'mode' | 'readOnlyHint' | 'confirmedHash'> | undefined, readOnlyHint: boolean | null): boolean =>
  r.binding.transport !== 'connector' && prev !== undefined && confirmHolds(prev) && prev.mode !== 'read' && prev.readOnlyHint !== true && readOnlyHint === true

const START: Readonly<Record<ToolClass, ToolStart>> = { read: 'read', send: 'ask', write: 'ask', destructive: 'ask' }

/**
 * The start a reviewed manifest gives a tool it names (its class's, as on connect), or null: no manifest classed tools,
 * or this one isn't among them. A server's own word never counts here: an unreviewed tool that appears later asks.
 */
export function manifestStart(manifest: McpManifest | null, name: string): ToolStart | null {
  const classed = classedBy(manifest)
  return classed !== null && Object.hasOwn(classed.tools, name) ? START[classed.tools[name]!] : null
}

/** Each confirmable tool's start (`hidden` null), by the server's name. */
export const startsOf = (tools: readonly ConnectionToolRecord[], manifest: McpManifest | null): Map<string, ToolStart> =>
  new Map(tools.filter(t => t.hidden === null).map(t => [t.name, START[classOf(manifest, t)]] as const))
