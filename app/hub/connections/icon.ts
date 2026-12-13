// A connection's own icon: fetched by the hub, kept on its record (record.ts `icon`), served by the product. The fetch
// (icon-fetch.ts) runs on the gateway side, where the sender with no binding lives (an icon's address is never one of
// the binding's), and only the record's own steps run inside the connection's object:
// - `iconClaim` decides whether an icon is due (record.ts `iconDue`: never tried, "none found" a week old, an icon a
//   month old; never for a bundled logo's address) and takes the connection's single-flight lease, so a second ask while
//   one runs does nothing; it hands back the MCP endpoint the fetch starts from, and the sign-in's address when there is
//   one (icon-fetch.ts looks on its host last);
// - `iconSave` keeps what was found (or "none found") when the record still names that endpoint, and frees the lease;
// - `iconRead` answers the kept icon's bytes by its hash.
// One more source needs no fetch at all: an icon the server hands over inside its handshake (a `data:` image, as GitHub's
// server does, and only to a signed-in caller). The connection's own list keeps it (`keepServerIcon`), and it then wins.
// No person waits on any of it: the product asks `refreshConnectionIcon` in the background (`ctx.waitUntil`), never in
// a list or a call. Nothing here logs an address.
import type { ConnectionIconAnswer, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { settledAnswer } from '../../shared/rpc-answer'
import { EraCache, sdkListTools } from '../connectors/mcp/sdk'
import { upstreamOver } from './check'
import { fetchIcon, ICON_LIMITS, iconCandidates, sniffIcon, type IconLimits } from './icon-fetch'
import type { MethodHookContext, ObjectOpContext } from './hooks'
import { ICON_HASH, iconDue, iconWanted, type ConnectionIcon, type ConnectionRecord } from './record'
import { endpointWithSettings } from './settings'

export const ICON_CLAIM = 'iconClaim'
export const ICON_SAVE = 'iconSave'
export const ICON_READ = 'iconRead'

/** How long a claim holds the lease: past the whole attempt's deadline, so a lost save frees it on its own. */
export const ICON_LEASE_MS = 30_000
/** The handshake that reads the server's declared icons: a share of the whole attempt, so the favicons keep the rest. */
const HANDSHAKE_MS = 4_000

/**
 * The connections whose icon is being fetched now, by account id, until when. In the object's memory: one connection's
 * object is one instance, so this is its single flight; a restart forgets it, and the worst then is one more fetch.
 */
const leases = new Map<string, number>()

/** The test kits' seam: a fresh world starts with no lease held. */
export const resetIconLeases = () => leases.clear()

type Claim = { due: false } | { due: true; mcp: string; endpoint: string; issuer?: string }

/** `iconClaim`: whether an icon is due, and if so the lease and the endpoint to start from. */
export async function iconClaimOp(ctx: ObjectOpContext): Promise<HubResult<Claim>> {
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  const now = ctx.now()
  const mcp = r.binding.destinations?.mcp
  // `iconDue` is false for a paused connection: nothing is contacted for it, an icon included.
  if (mcp === undefined || !iconDue(r, now)) return ok({ due: false })
  if ((leases.get(ctx.accountId) ?? 0) > now) return ok({ due: false })
  leases.set(ctx.accountId, now + ICON_LEASE_MS)
  // Where it signs in: the issuer, or the page a registered app's sign-in opens when no issuer is named.
  const issuer = r.binding.destinations?.issuer ?? r.binding.destinations?.authorize
  return ok({ due: true, mcp, endpoint: endpointWithSettings(mcp, r.binding.settings) ?? mcp, ...(typeof issuer === 'string' ? { issuer } : {}) })
}

const toBase64 = (b: Uint8Array) => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (s: string): Uint8Array | null => {
  try {
    return Uint8Array.from(atob(s), c => c.charCodeAt(0))
  } catch {
    return null
  }
}
const hashOf = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].slice(0, 8).map(x => x.toString(16).padStart(2, '0')).join('')

/**
 * `iconSave`: `found` (base64 bytes) or null for none found, for the endpoint the claim gave. The lease is freed whatever
 * happens. The bytes are checked again here (cap and magic numbers): the record keeps nothing its own rule wouldn't fetch.
 */
export async function iconSaveOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<{ icon: string | null; saved: boolean }>> {
  leases.delete(ctx.accountId)
  const req = typeof raw === 'object' && raw !== null ? raw as { mcp?: unknown; found?: unknown } : {}
  if (typeof req.mcp !== 'string' || (req.found !== null && typeof req.found !== 'string')) return err('invalid_args', 'req')
  let icon: ConnectionIcon
  const now = ctx.now()
  if (req.found === null) icon = { kind: 'none', atMs: now }
  else {
    const bytes = fromBase64(req.found)
    const type = bytes === null || bytes.length > ICON_LIMITS.maxBytes ? null : sniffIcon(bytes)
    if (bytes === null || type === null) return err('invalid_args', 'icon')
    icon = { kind: 'icon', type, data: toBase64(bytes), hash: await hashOf(bytes), atMs: now }
  }
  // From the read to the write: synchronous, so the record can't move between them.
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  // Rebound to another address while the fetch ran: what was found is another site's.
  // Or its own list kept the icon the server handed over while the fetch ran: that one stands.
  if (r.binding.destinations?.mcp !== req.mcp || fromServer(r)) return ok({ icon: r.icon?.kind === 'icon' ? r.icon.hash : null, saved: false })
  const saved = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, cur => ({ ...cur, icon }))
  if (!saved) return err('internal', 'icon_save')
  return ok({ icon: icon.kind === 'icon' ? icon.hash : null, saved: true })
}

const fromServer = (r: Pick<ConnectionRecord, 'icon'>) => r.icon?.kind === 'icon' && r.icon.from === 'server'

/**
 * Keeps the icon a server handed over inside its handshake (`data`: its base64 text, sdk.ts `inlineIcon`), seen on the
 * connection's own list. The same checks as a fetched one (the cap, the type from the bytes), and nothing is fetched.
 * It replaces a fetched icon or "none found" (the server's own word beats a guess at its site); the same image again
 * writes nothing. Never throws, and never fails the list it rides on: a bad image is no icon.
 */
export async function keepServerIcon(
  host: { read(): ConnectionRecord | null; now(): number; commit(fence: Pick<ConnectionRecord, 'generation' | 'policyRev' | 'state'>, change: (r: ConnectionRecord) => ConnectionRecord): ConnectionRecord | null },
  data: string,
  expect: { mcp: string; generation: number },
): Promise<void> {
  const before = host.read()
  if (!before || !iconWanted(before) || before.generation !== expect.generation || before.binding.destinations?.mcp !== expect.mcp) return
  const bytes = fromBase64(data)
  const type = bytes === null || bytes.length === 0 || bytes.length > ICON_LIMITS.maxBytes ? null : sniffIcon(bytes)
  if (bytes === null || type === null) return
  const canonical = toBase64(bytes)
  if (fromServer(before) && before.icon?.kind === 'icon' && before.icon.data === canonical) return
  const icon: ConnectionIcon = { kind: 'icon', type, data: canonical, hash: await hashOf(bytes), atMs: host.now(), from: 'server' }
  // From the read to the write: synchronous. A record that moved on meanwhile keeps what it has; the next list tries again.
  const r = host.read()
  if (!r || !iconWanted(r) || r.generation !== expect.generation || r.binding.destinations?.mcp !== expect.mcp) return
  host.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, cur => ({ ...cur, icon }))
}

/** `iconRead`: the kept icon by its hash; any other hash (an older icon's, a made-up one) is `unknown_tool`. */
export async function iconReadOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<ConnectionIconAnswer>> {
  const hash = typeof raw === 'object' && raw !== null ? (raw as { hash?: unknown }).hash : undefined
  if (typeof hash !== 'string' || !ICON_HASH.test(hash)) return err('invalid_args', 'hash')
  const icon = ctx.read()?.icon
  if (icon?.kind !== 'icon' || icon.hash !== hash) return err('unknown_tool', 'icon')
  return ok({ type: icon.type, data: icon.data })
}

/** The fetch's bounds and clock (tests shorten them). */
export type IconOptions = { limits?: IconLimits; handshakeMs?: number; now?: () => number }

/**
 * `refreshConnectionIcon`'s hub half: claim, then the server's declared icons (a handshake with no credential, through the
 * sender with no binding) and the favicons, then save. A failure anywhere is no icon; only the object's own refusals
 * (gone, not this person's) are answered as they are.
 */
export async function refreshConnectionIcon(ctx: MethodHookContext, req: { actor: { memberId: string }; accountId: string }, opts: IconOptions = {}): Promise<HubResult<{ refreshed: boolean; icon: string | null }>> {
  const object = ctx.deps.object(req.accountId)
  const claimed = await settledAnswer(object.connectionOp(req.accountId, ICON_CLAIM, {}, req.actor.memberId))
  if (!claimed.ok) return claimed
  const claim = claimed.value as Claim
  if (!claim.due) return ok({ refreshed: false, icon: null })
  const now = opts.now ?? Date.now
  const limits = opts.limits ?? ICON_LIMITS
  const started = now()
  let found: string | null = null
  try {
    const handshakeMs = Math.min(opts.handshakeMs ?? HANDSHAKE_MS, limits.totalMs)
    const listed = await sdkListTools({ upstream: upstreamOver(ctx.deps.send), now, eras: new EraCache(), timeoutMs: handshakeMs }, { endpoint: claim.endpoint, generation: 0, credential: null }, { budget: { bytes: 1024 * 1024, ms: handshakeMs } })
    const inlineBytes = listed.kind === 'ok' && listed.inlineIcon !== undefined ? fromBase64(listed.inlineIcon) : null
    if (inlineBytes !== null && inlineBytes.length > 0 && inlineBytes.length <= limits.maxBytes && sniffIcon(inlineBytes) !== null) {
      found = toBase64(inlineBytes)
    } else {
      const declared = listed.kind === 'ok' ? listed.icons ?? [] : []
      const left = Math.max(0, limits.totalMs - (now() - started))
      const icon = await fetchIcon(ctx.deps.send, iconCandidates(claim.mcp, declared, claim.issuer), { ...limits, totalMs: left })
      if (icon !== null) found = toBase64(icon.bytes)
    }
  } catch {
    log('hub_internal', { accountId: req.accountId, code: 'icon_fetch_internal' })
  }
  const saved = await settledAnswer(object.connectionOp(req.accountId, ICON_SAVE, { mcp: claim.mcp, found }, req.actor.memberId))
  if (!saved.ok) return saved
  return ok({ refreshed: true, icon: (saved.value as { icon: string | null }).icon })
}

/** `connectionIcon`'s hub half: the object's own read, acting for who asks (a personal connection answers its owner only). */
export async function connectionIcon(ctx: MethodHookContext, req: { actor: { memberId: string }; accountId: string; hash: string }): Promise<HubResult<ConnectionIconAnswer>> {
  return settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, ICON_READ, { hash: req.hash }, req.actor.memberId)) as Promise<HubResult<ConnectionIconAnswer>>
}
