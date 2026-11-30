// What an unattended (background) call may reach (Stage 1 M5-P1a, N64). The ReadGateway builds a gate from the caller's
// `unattended` context (index.ts) and every listing and call through the ready gateway's deps obeys it (registry.ts
// `listReadyTools`, `callReadyTool`), including a script's calls: code mode reaches other tools through those same deps
// (codemode/tools-binding.ts spreads them), so the gate and the restricted connections half ride along.
//
// The unattended set, default deny:
// - Shopify's compiled reads (UNATTENDED_OWN_READS, by name: code mode's tools share Shopify's connector id and are not in it);
// - the Slack tools whose entry names a channel argument (`unattended` in connectors/mcp/slack/route.ts: read_channel and
//   read_thread), and only for a channel in the context's list that is public, unshared, unarchived and readable with the
//   pinned login when the call runs (re-checked at Slack; closed on doubt);
// - a trusted connection's confirmed read tools, each call made with `trustedOnly`, so a trust flip between the list and
//   the call is refused inside the connection's object (read.ts `readCallOp`, drift.ts's last check).
// With `tools` (a poll's allowlist), only the set's tools it names. Everything else is refused `unattended_refused` (an
// untrusted connection's tool answers `unknown_tool` from its own object, as it does for a script). No proposals.
// Stage 1 M5-P1b: with `tools`, code_run also passes this gate (never listed), for a poll's script only: code mode then
// refuses anything but a poll's server scope (codemode/poll.ts), and the script's own calls meet this same gate.
//
// The channel check is cached per gate, which is one ReadGateway call (a script's reads of one channel share it): the
// next call checks again, so a channel turned private after it was listed is refused at the next read.
import type { HubError, HubResult, SlackChannel, UnattendedOptions } from '../index/contract'
import { hubError } from '../index/errors'
import { UnattendedOptionsSchema } from '../index/schemas'
import type { ConnectionReads, ConnectionReadTool, ReadyGatewayDeps, RegisteredTool } from './registry'

/** Shopify's compiled read tools an unattended call may use (connectors/shopify/route.ts; a new one is refused until listed here). */
export const UNATTENDED_OWN_READS: ReadonlySet<string> = new Set([
  'orders_search', 'order_get', 'refunds_search', 'returns_search', 'products_search', 'inventory_levels_get',
])

/** Stage 1 M5-P1b (N60): the script tool a poll calls (codemode/route.ts), the one tool outside the set a gate may run. */
export const POLL_SCRIPT_TOOL = 'code_run'

export type UnattendedGate = {
  slackChannels: ReadonlySet<string>
  /** A poll's allowlist; null for a run (the whole set). */
  tools: ReadonlySet<string> | null
  /** Whether the channel is readable in background work now: public, unshared, unarchived, a member. Never throws. */
  channelOk(channelId: string): Promise<boolean>
}

export type ChannelInfo = (channelId: string) => Promise<HubResult<SlackChannel>>

const refused = (detail: string): HubError => hubError('unattended_refused', detail)

/** The gate for one ReadGateway call. */
export function unattendedGate(options: UnattendedOptions, channelInfo: ChannelInfo): UnattendedGate {
  const checked = new Map<string, Promise<boolean>>()
  const check = async (channelId: string): Promise<boolean> => {
    try {
      const r = await channelInfo(channelId)
      if (!r.ok) return false
      const c = r.value
      return c.id === channelId && c.private === false && c.shared === false && c.archived === false && c.isMember === true
    } catch {
      return false
    }
  }
  return {
    slackChannels: new Set(options.slackChannels),
    tools: options.tools === undefined ? null : new Set(options.tools),
    channelOk(channelId) {
      let p = checked.get(channelId)
      if (!p) {
        p = check(channelId)
        checked.set(channelId, p)
      }
      return p
    },
  }
}

/** A compiled tool in the unattended set (before the allowlist). */
export function inUnattendedSet(t: RegisteredTool): boolean {
  if (t.mode !== 'read') return false
  if (t.connector.kind === 'oauth_mcp') return t.unattendedChannelArg !== undefined
  return t.connector.id === 'shopify' && UNATTENDED_OWN_READS.has(t.name)
}

const allowed = (gate: UnattendedGate, name: string): boolean => gate.tools === null || gate.tools.has(name)

/** Whether an unattended listing shows this compiled tool. */
export const listedUnattended = (gate: UnattendedGate, t: RegisteredTool): boolean => inUnattendedSet(t) && allowed(gate, t.name)

/** Whether an unattended listing shows this connection tool: trusted, and in the allowlist when there is one. */
export const connectionListedUnattended = (gate: UnattendedGate, t: ConnectionReadTool): boolean => t.trusted && allowed(gate, t.name)

/**
 * A compiled tool's refusal before anything is asked upstream (the set, the allowlist, the channel's place in the list), or
 * the channel the live check must still pass (null when the tool reads no channel).
 */
export function unattendedStatic(gate: UnattendedGate, t: RegisteredTool, args: unknown): { refused: HubError } | { channel: string | null } {
  // Stage 1 M5-P1b (N60): a poll's script. Never listed; past here only under an allowlist, and code_run itself runs only
  // for a poll's server scope (codemode/poll.ts), its own calls under this same gate.
  if (gate.tools !== null && t.mode === 'read' && t.connector.id === 'shopify' && t.name === POLL_SCRIPT_TOOL) return { channel: null }
  if (!listedUnattended(gate, t)) return { refused: refused(t.name) }
  const arg = t.unattendedChannelArg
  if (arg === undefined) return { channel: null }
  const parsed = t.input.safeParse(args)
  if (!parsed.success) return { refused: hubError('invalid_args', t.name) }
  const channel = (parsed.data as Record<string, unknown>)[arg]
  if (typeof channel !== 'string' || !gate.slackChannels.has(channel)) return { refused: refused(t.name) }
  return { channel }
}

/** The connections half an unattended call sees: trusted tools only, every read `trustedOnly`, no writes to propose. */
export function restrictConnections(gate: UnattendedGate, inner: ConnectionReads): ConnectionReads {
  return {
    list: async name => (await inner.list(name)).filter(t => connectionListedUnattended(gate, t)),
    call: async (name, args, opts = {}) => {
      if (!allowed(gate, name)) return { ok: false, error: refused(name) }
      return inner.call(name, args, { ...opts, trustedOnly: true })
    },
  }
}

/** The ready gateway's deps under a gate: the gate itself (read by registry.ts) and the restricted connections half. */
export function restrictedDeps(deps: ReadyGatewayDeps, gate: UnattendedGate): ReadyGatewayDeps {
  const { connections, ...rest } = deps
  return { ...rest, unattended: gate, ...(connections ? { connections: restrictConnections(gate, connections) } : {}) }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** An options object that names `unattended` with a context that doesn't parse: refused as such, never read as a chat's. */
export function malformedUnattended(options: unknown): boolean {
  return isObject(options) && Object.hasOwn(options, 'unattended') && !UnattendedOptionsSchema.safeParse(options.unattended).success
}

export const UNATTENDED_CONTEXT_REFUSED: HubError = refused('context')
