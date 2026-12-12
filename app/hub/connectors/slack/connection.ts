// The brand's Slack connection: the connection by address bound to Slack's hosted MCP server (manifests/slack.ts), which
// since open-tools T3b also carries the built-in Slack (the notices, Settings > Slack channels and `slack.channel.post`,
// through `conversations.info`, `conversations.list` and `chat.postMessage` in web.ts). There is no other Slack account.
// - Which connection: every listed one bound to Slack's endpoint is a Slack connection; the brand's is the signed-in one
//   (AccountStatus `active`, paused or not) whose login is oldest (`connectedAt`, record.ts `signedInAtMs`, then the
//   account id), else, with none signed in, the oldest of the rest (so its refusal is the one answered). Connecting a
//   second never moves the posts, a paused one keeps them (a pause stops the posts, never hands them on), and an
//   abandoned one (waiting for a sign-in, or asked to sign in again) never shadows one that works.
// - When it posts: listed, not paused, and signed in (needs_review, live or unavailable: a sign-in that is waiting
//   for a tool review, or whose tool list can't be read now, still holds the brand's own token). A tool review gates
//   the MCP tools, not the built-in post.
import type { AccountStatus, HubErrorCode, HubResult } from '../../index/contract'
import { ok } from '../../index/errors'
import type { ConnectionRecord } from '../../connections/record'
import { SLACK_MANIFEST } from '../mcp/manifests/slack'

/** A record bound to Slack's hosted MCP server (by address, exactly its endpoint). */
export const isSlackConnection = (r: Pick<ConnectionRecord, 'binding'>): boolean =>
  r.binding.transport === 'https' && r.binding.destinations !== null && r.binding.destinations.mcp === SLACK_MANIFEST.endpoint

/** Why a Slack connection can't post or list now, or null when it can. */
export function slackRefusal(r: ConnectionRecord): HubErrorCode | null {
  if (!r.listed) return 'not_configured'
  if (r.paused) return 'paused'
  if (r.state === 'sign_in_again' || r.state === 'needs_key') return 'credentials_rejected'
  if (r.state === 'waiting_signin' || r.state === 'waiting_key' || r.token === null) return 'not_configured'
  return null
}

/** The brand's Slack connection among the Slack ones (each with its status): the one connected first, or null. */
export function brandSlack<T extends { accountId: string; status: AccountStatus }>(found: readonly T[]): T | null {
  const at = (x: T) => x.status.connectedAt?.ms ?? Number.MAX_SAFE_INTEGER
  const signedIn = (x: T) => (x.status.state === 'active' ? 0 : 1)
  return [...found].sort((a, b) => signedIn(a) - signedIn(b) || at(a) - at(b) || (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))[0] ?? null
}

/**
 * The brand's Slack connection, read now: each listed connection's Slack status (null for another server's), then
 * `brandSlack`'s pick. Any listed connection that can't be read answers its error: a Slack connection that is down for
 * a moment never hands the posts to another one.
 */
export async function findBrandSlack(
  listed: () => Promise<HubResult<readonly { accountId: string }[]>>,
  slackStatus: (accountId: string) => Promise<HubResult<AccountStatus | null>>,
): Promise<HubResult<{ accountId: string; status: AccountStatus } | null>> {
  const ids = await listed()
  if (!ids.ok) return ids
  // Asked together, read in the listed order: the first that can't be read answers, as when they were asked in a row.
  const asked = await Promise.allSettled(ids.value.map(async ({ accountId }) => slackStatus(accountId)))
  const found: { accountId: string; status: AccountStatus }[] = []
  for (const [i, { accountId }] of ids.value.entries()) {
    const s = settledValue(asked[i]!)
    if (!s.ok) return s
    if (s.value !== null) found.push({ accountId, status: s.value })
  }
  return ok(brandSlack(found))
}

/** A settled ask's answer, or its throw thrown again: asks made together, read in order, fail as asks made in a row. */
export function settledValue<T>(r: PromiseSettledResult<T>): T {
  if (r.status === 'rejected') throw r.reason
  return r.value
}
