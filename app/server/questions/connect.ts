// Connect from chat: `connect_propose`. The agent proposes a tool (a catalog entry, or an address it found) and an
// Admin's click connects it: the proposal is a question with two options, Connect and Not now, shown as a connect card
// in the chat (decision 0033: the Admin's click is the approval). Making one fetches nothing: the address is checked here
// by its text alone, and the browser asks the hub about it only after the click (the hub's own address and no-redirect
// checks, hub/connections/destinations.ts, run on every discovery fetch then).
//
// Who sees a card, checked when the runner defers the call (ask.ts), fail-closed:
//  - an Admin's own chat only: a Member's chat, a routine's or a long job's makes no card, and the call that runs on the
//    resume answers with a plain refusal;
//  - at most one card for each message the person sends, however many resumes follow it;
//  - an address only when it is a plain https address of a public name: no user part, no port, no query or fragment, no
//    character outside printable ASCII (an `xn--` label is shown as it is, never decoded);
//  - a one-click catalog card only for a listed entry (shared/catalog.ts `listedCatalog`, the grid's own rule): its key
//    or its exact endpoint makes a catalog card. A closed entry isn't listed, so its key is refused and its endpoint is
//    an address like any other (the connect page then refuses it `not_approved`).
import { z } from 'zod'
import { catalogEntry, catalogEntryFor, listedCatalog, slugOfName } from '../../shared/catalog.ts'
import type { CatalogEntry } from '../../shared/catalog.ts'
import type { ConnectProposal } from '../../shared/contract/questions.ts'
import { addressVerdict } from '../egress/ip.ts'

/** The tool as the runner and the BrandAgent name it. */
export const CONNECT_TOOL = 'mcp__inhouse__connect_propose'
/** The card's two answers, in this order. */
export const CONNECT = 'Connect'
export const NOT_NOW = 'Not now'
export const CONNECT_OPTIONS: readonly string[] = [CONNECT, NOT_NOW]
export const REASON_MAX_CHARS = 300

/** What `catalogKey` says to the agent: the listed tools' keys. */
export function catalogKeyWords(listed: readonly CatalogEntry[]): string {
  return `A tool Inhouse lists, by its key: ${listed.map(e => `\`${e.key}\` (${e.name})`).join(', ')}. Leave out \`address\` and \`reason\` with it. For any other tool, propose its address.`
}

/**
 * The tool's input: one catalog key, or one address with the reason it is the tool. The shape only: what the key and the
 * address name is checked by `proposalOf`, so each refusal can say what to fix.
 */
export const ConnectProposeInputSchema = z.object({
  catalogKey: z.string().max(64).optional().describe(catalogKeyWords(listedCatalog())),
  address: z.string().max(2048).optional()
    .describe("The tool's own MCP address, https only (no name or password, port, query or fragment), when it isn't one Inhouse knows. Only an address the person gave you or that the tool's own documentation names."),
  reason: z.string().trim().min(1).max(REASON_MAX_CHARS).optional()
    .describe('With `address` only: one sentence saying what the tool is and why this is its address. At most 300 characters.'),
  whoUses: z.enum(['me', 'everyone']).optional()
    .describe('Who will use the tool: `me` when the person asks for it just for themselves, else leave it out (the whole team). The card says which, so never promise it in `reason`.'),
}).superRefine((v, ctx) => {
  const key = v.catalogKey !== undefined
  const address = v.address !== undefined
  if (key === address) ctx.addIssue({ code: 'custom', message: 'Give either catalogKey, or address with reason.' })
  else if (key && v.reason !== undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'reason goes with address only.' })
  else if (address && v.reason === undefined) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'An address needs a reason.' })
})
export type ConnectProposeInput = z.output<typeof ConnectProposeInputSchema>

export type ProposalRefusal = 'unknown_tool' | 'not_ascii' | 'not_https' | 'userinfo' | 'port' | 'query' | 'not_public' | 'not_address'

/** What the agent reads when its proposal is refused: what was wrong, and that no card was shown. */
export const PROPOSAL_REFUSAL_TEXT: Record<ProposalRefusal, string> = {
  unknown_tool: `No card was shown: that isn't a tool Inhouse lists. The keys are ${listedCatalog().map(e => e.key).join(', ')}. For any other tool, propose its own address with a reason.`,
  not_ascii: "No card was shown: the address has a character that isn't plain ASCII. Give it in plain letters (a name in another script in its xn-- form).",
  not_https: 'No card was shown: only an https address can be proposed.',
  userinfo: 'No card was shown: the address has a name or password in it (before an @). Inhouse never proposes one; give the plain address.',
  port: 'No card was shown: the address names a port. Inhouse proposes only a plain https address, with no port.',
  query: 'No card was shown: leave out anything after a ? or a # in the address.',
  not_public: "No card was shown: that isn't a public internet name (a local name or an IP address). Give the tool's public https address.",
  not_address: "No card was shown: that isn't an address Inhouse can propose.",
}

/** Printable ASCII and nothing else: no space, no control character, no character from another script. */
const PLAIN = /^[\x21-\x7e]+$/
/** A path as the connect page's own address check takes it (src/screens/tools/connect/flow.ts `parseAddress`). */
const PATH = /^(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/
/**
 * A DNS name of two or more labels, letters, digits and hyphens, its last label not all digits: the hub's own `dnsName`
 * (hub/connections/destinations.ts `staticRefusal`, which every discovery fetch runs again after the click). The hub's
 * code isn't imported here (it builds under its own module rules), so the rule is written out, stricter: no address
 * literal at all.
 */
const NAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * An address the agent found, checked by its text alone (nothing is fetched). The host is the one written, lower case:
 * the parsed URL must name exactly it, so no encoding, user part or port can make the card show one host and the
 * connect go to another.
 */
export function proposedAddress(raw: string): { ok: { address: string; host: string; href: string } } | { refused: ProposalRefusal } {
  const text = raw.trim()
  if (!PLAIN.test(text)) return { refused: 'not_ascii' }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(text)?.[1]
  if (scheme === undefined || scheme.toLowerCase() !== 'https' || !/^https:\/\//i.test(text)) return { refused: 'not_https' }
  // A backslash reads as a slash in an https URL, so the host a person reads and the one the URL takes could differ.
  if (text.includes('\\')) return { refused: 'not_address' }
  const rest = text.slice('https://'.length)
  const authority = rest.slice(0, rest.search(/[/?#]|$/))
  if (authority.includes('@')) return { refused: 'userinfo' }
  if (authority.startsWith('[')) return { refused: 'not_public' }
  if (authority.includes(':')) return { refused: 'port' }
  if (/[?#]/.test(rest)) return { refused: 'query' }
  let url: URL
  try { url = new URL(text) } catch { return { refused: 'not_address' } }
  const host = authority.toLowerCase()
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.hostname !== host) return { refused: 'not_address' }
  // An address literal (even a public one) is never proposed: a card names a tool by its name.
  if (addressVerdict(host) !== null) return { refused: 'not_public' }
  const labels = host.split('.')
  if (host.length > 253 || host === 'localhost' || host.endsWith('.localhost') || labels.length < 2 || /^[0-9]+$/.test(labels.at(-1)!) || !labels.every(l => NAME_LABEL.test(l))) {
    return { refused: 'not_public' }
  }
  if (!PATH.test(url.pathname) || url.href.length > 2048) return { refused: 'not_address' }
  return { ok: { address: url.origin + (url.pathname === '/' ? '' : url.pathname), host, href: url.href } }
}

/** A checked proposal: what the card shows and the question's own words. */
export interface CheckedProposal { proposal: ConnectProposal; name: string; question: string; connectWho?: 'me' }

/**
 * The proposal a valid input makes. A catalog key must be one of the listed entries'; an address that is exactly a listed
 * entry's endpoint is that entry (its card, its one click). Any other address, a closed entry's endpoint or one not in
 * `listed` included, is a tool Inhouse doesn't know. `listed` is `listedCatalog()`; a test passes its own.
 */
export function proposalOf(input: ConnectProposeInput, listed: readonly CatalogEntry[] = listedCatalog()): { ok: CheckedProposal } | { refused: ProposalRefusal } {
  const who = input.whoUses === 'me' ? { connectWho: 'me' as const } : {}
  if (input.catalogKey !== undefined) {
    const e = listed.find(x => x.key === input.catalogKey)
    return e === undefined ? { refused: 'unknown_tool' } : { ok: { proposal: { kind: 'catalog', catalogKey: e.key }, ...who, name: e.name, question: `Connect ${e.name}?` } }
  }
  const a = proposedAddress(input.address ?? '')
  if ('refused' in a) return a
  const endpoint = catalogEntryFor(a.ok.href)
  const known = endpoint !== null && listed.some(x => x.key === endpoint.key) ? endpoint : null
  if (known !== null) return { ok: { proposal: { kind: 'catalog', catalogKey: known.key }, ...who, name: known.name, question: `Connect ${known.name}?` } }
  return { ok: { proposal: { kind: 'address', address: a.ok.address, host: a.ok.host }, ...who, name: `the tool at ${a.ok.host}`, question: input.reason ?? '' } }
}

/** The tool's name in the agent's words, from a stored proposal. */
export const proposalName = (p: ConnectProposal): string =>
  p.kind === 'catalog' ? (catalogEntry(p.catalogKey)?.name ?? p.catalogKey) : `the tool at ${p.host}`

/** How many of a connection's listed tools are in each mode, by D1's copy of the hub's tool list. */
export interface AppliedModes { read: number; write: number; ask: number; off: number }

/**
 * What the hub applied to a catalog card's connection, read from D1's copy (db/tool-connections.ts): the tools it lists to
 * the agent in each mode, or null when the copy has no live connection for it yet. A tool not yet reviewed (`new`) or left
 * out (`hidden`) counts nowhere. A card for the Admin alone reads null: that connection has its own slug, and the one
 * under the tool's name is the team's.
 */
export async function appliedModes(db: D1Database, p: ConnectProposal, connectWho: string | null): Promise<AppliedModes | null> {
  if (p.kind !== 'catalog' || connectWho === 'me') return null
  const e = catalogEntry(p.catalogKey)
  if (e === null) return null
  const id = `mcp:${slugOfName(e.name)}`
  const live = await db.prepare("SELECT 1 AS ok FROM tool_connections WHERE account_id = ? AND state = 'live' AND removed IS NULL").bind(id).first<{ ok: number }>()
  if (live === null) return null
  const rows = (await db.prepare("SELECT mode, COUNT(*) AS n FROM tool_connection_tools WHERE account_id = ? AND hidden IS NULL AND mode <> 'new' GROUP BY mode").bind(id).all<{ mode: string; n: number }>()).results
  const n = (m: string) => rows.find(r => r.mode === m)?.n ?? 0
  return { read: n('read'), write: n('write'), ask: n('ask'), off: n('off') }
}

/**
 * What the agent reads once the person chose Connect: what is on, by what the hub applied, never a guess. Reads on, or
 * tools that ask each time (a server that marks none read-only is usable all the same): it looks them up. Nothing
 * usable: it says the tools are off until an Admin turns them on. Unknown (an address card, whose connection
 * the person named on the connect page, or a copy not synced yet): only what the review left on is there.
 */
export function connectedText(name: string, m: AppliedModes | null): string {
  if (m === null) {
    return `The person connected ${name}. Only its tools that are turned on are listed to you: find them with tool search. If none show, its tools are off until an Admin turns them on in Plugins > Connectors: say so, and don't propose it again.`
  }
  const total = m.read + m.write + m.ask + m.off
  if (m.read + m.write + m.ask === 0) {
    return `The person connected ${name}, but none of its ${total} tools that read are on: they stay off until an Admin turns them on on its page in Plugins > Connectors. Tell the person that, and don't propose it again.`
  }
  const parts = [
    m.read > 0 ? `${m.read} read ${m.read === 1 ? 'tool' : 'tools'} on` : null,
    m.write > 0 ? `${m.write} that change things on` : null, m.ask > 0 ? `${m.ask} that ask each time` : null, m.off > 0 ? `${m.off} off` : null,
  ].filter(x => x !== null)
  return `Connected ${name} (${parts.join(', ')}). Find its tools with tool search and carry on with what they asked.`
}

/** An active Admin: who alone may be shown a connect card, read from D1 at the moment it's asked. */
export async function activeAdmin(db: D1Database, memberId: string): Promise<boolean> {
  const r = await db.prepare("SELECT 1 AS ok FROM members WHERE id = ? AND kind = 'person' AND status = 'active' AND role = 'admin'").bind(memberId).first<{ ok: number }>()
  return r !== null
}

/** The turn sources a card may come from: a person's message and the resumes after it (a question's, an action's). */
const PERSON_TURN_SOURCES: readonly string[] = ['person', 'question', 'action']

/**
 * Whether this deferred call may show a connect card (the BrandAgent's turn rows and D1, at the moment it's asked):
 * an active Admin's own chat, a turn that grew from their message and isn't part of a long job, and no other card since
 * that message. `cardsSince` counts the chat's connect cards from a time, this one left out.
 */
export async function mayShowConnectCard(p: {
  db: D1Database; sql: SqlStorage; chatId: string; turnId: string; ownerId: string; cardsSince: (sinceMs: number) => Promise<number>
}): Promise<boolean> {
  const turn = p.sql.exec<{ chat_id: string; source: string | null; job_id: string | null }>('SELECT chat_id, source, job_id FROM turns WHERE turn_id = ?', p.turnId).toArray()[0]
  if (turn === undefined || turn.chat_id !== p.chatId || turn.job_id !== null || !PERSON_TURN_SOURCES.includes(turn.source ?? '')) return false
  if (!(await activeAdmin(p.db, p.ownerId))) return false
  const since = p.sql.exec<{ at: number | null }>("SELECT MAX(created_at_ms) AS at FROM turns WHERE chat_id = ? AND source = 'person'", p.chatId).toArray()[0]?.at ?? null
  return since !== null && (await p.cardsSince(since)) === 0
}
