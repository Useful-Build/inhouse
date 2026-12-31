// The permission rules' fixed numbers (N9, N10, decision D3). `POLICY_REV` is raised whenever the rules or an operation
// entry change shape: every grant and every action carries the revision it was made under, and one made under another
// revision covers nothing.
// Revision 2 (N23's limits; `shopify.order.tag_add` takes a list of orders, M3-S1). No grant lives outside
// tests, so nothing real lapses with it.
// Revision 3 (both tag operations' scope is `{ shop, tags }`, one exact tag set). Every grant made under 2
// (store-wide) and every action approved under 2 and not yet sent covers nothing, by the rule in `covers` and the claim
// guard. No real brand holds a grant (house has never had the write app), so nothing real lapses.
// Revision 4 ("Always allow for this routine": a grant may be made for one routine, and decide's step 6
// lets a routine's call run under its own routine's grant). Raised so code on revision 3 (an older Worker during a
// deploy) never uses a grant made under 4: its `covers` doesn't know a routine grant and would let a chat use one. Every
// grant made under 3 and every approval under 3 not yet sent covers nothing, as with revision 3; still no real brand
// holds one.

import { RevokeReasonSchema } from '../../shared/contract/audit.ts'
import type { RevokeReason } from '../../shared/contract/audit.ts'

export const POLICY_REV = 4

/**
 * `outbox_actions.approved_by` of a switch row (decision 0033): a connected tool's write run on its switch, approved at
 * its insert. Never a member id (those start `m_`) and never a grant's (`grant:<id>`).
 */
export const SWITCH_APPROVER = 'switch'

/** The account an action that stays in Inhouse is made on: always there, and never made anew, so its generation never moves. */
export const OWN_ACCOUNT = { accountId: 'inhouse', accountGen: 1, label: 'Inhouse' } as const

/** "Always allow" is offered first after this many "Allow once" answers for the same operation and scope... */
export const NUDGE_AFTER = 3
/** ...within this window. */
export const NUDGE_WINDOW_MS = 30 * 86_400_000

/**
 * The scope key of an Admin's Always allow for a built-in change (route 151): a grant the brand holds on every scope of
 * the operation, so the level holds for the whole workspace, routines included, as a tool server's does. No operation has
 * a scope named `scope`, so it never equals a real call's key: code from before it asks, so it needed no new `POLICY_REV`,
 * which would have ended every person's own Always allow.
 */
export const ANY_SCOPE = 'scope=any'

/** Why a live grant was revoked (`permission_grants.revoke_reason`, the `permission.revoked` line): the audit contract's list. */
export const REVOKE_REASONS = RevokeReasonSchema.options
export type { RevokeReason }

/** Why a reserved use was released (`permission_uses.release_reason`). */
export const RELEASE_REASONS = ['undone', 'lapsed', 'failed', 'not_sent'] as const
export type ReleaseReason = (typeof RELEASE_REASONS)[number]

/** Why one batch item's units were given back (`permission_item_releases.reason`). */
export const ITEM_RELEASE_REASONS = ['failed', 'moved', 'withdrawn'] as const
export type ItemReleaseReason = (typeof ITEM_RELEASE_REASONS)[number]
