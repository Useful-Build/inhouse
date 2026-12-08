// A tool's class and the mode it starts in: the one place both are decided. Route 168 shows them (`class`, `start`),
// route 169's defaults apply them (snapshot.ts `withDefaults`, for the connect ladder and the chat's connect card), and
// the confirm's floor reads the class (snapshot.ts `confirmed`).
//
// - The class: a reviewed manifest's (connectors/mcp/manifests/), matched by the connection's exact endpoint; a tool the
//   manifest doesn't name is a `write`. With no manifest (an address, a chat-found server, a built connector), or one
//   whose review classed no tool yet (a catalog entry: `classedBy`), the server's own word: `readOnlyHint === true` is
//   a `read`, anything else a `write`.
// - The start: a `read` is Always allow (`read`), every other class Needs approval (`ask`), so no tool a server offers
//   starts Blocked. Reads go first, then the rest, each in name order, while the confirmed cap
//   (CONNECTION_CAPS.confirmedTools) has room; only what is past it starts Blocked (`off`).
// - Defaults apply on connect only (`withDefaults` refuses once any tool was confirmed). A tool that appears or changes
//   later is `new` or `changed` and waits for an Admin (snapshot.ts), whatever its class.
import type { ToolClass, ToolStart } from '../index/contract'
import { CONNECTION_CAPS } from '../index/contract'
import { hiddenTools, loadManifests, manifestFor } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import type { ObjectOpContext } from './hooks'
import type { ConnectionRecord, ConnectionToolRecord } from './record'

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

/** The record now, less the tools its manifest hides under the policies on now (`shownOf`); null with no record. */
export async function shownNow(ctx: Pick<ObjectOpContext, 'read' | 'policies'>): Promise<ConnectionRecord | null> {
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const r = ctx.read()
  return r ? shownOf(r, hiddenTools(manifestOf(r, manifests), policies)) : null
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
  if (classed === null) return t.readOnlyHint === true ? 'read' : 'write'
  return Object.hasOwn(classed.tools, t.name) ? classed.tools[t.name]! : 'write'
}

const START: Readonly<Record<ToolClass, ToolStart>> = { read: 'read', send: 'ask', write: 'ask', destructive: 'ask' }

/** Each confirmable tool's start (`hidden` null), by the server's name. Deterministic: name order, never list order. */
export function startsOf(tools: readonly ConnectionToolRecord[], manifest: McpManifest | null): Map<string, ToolStart> {
  const open = tools.filter(t => t.hidden === null).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const out = new Map<string, ToolStart>()
  let room = CONNECTION_CAPS.confirmedTools
  for (const want of ['read', 'ask'] as const) {
    for (const t of open) {
      if (START[classOf(manifest, t)] !== want) continue
      out.set(t.name, room > 0 ? want : 'off')
      room--
    }
  }
  for (const t of open) if (!out.has(t.name)) out.set(t.name, 'off')
  return out
}
