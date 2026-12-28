// What Tools > Slack says when linking ends and when a change is refused: one sentence each, from fixed lists only, never
// Slack's text or the address's.
import type { SlackLinkOutcome } from '../../../../shared/contract/slack'
import { NOTIFY_REASON as REASON } from '../../../../shared/contract/error-codes'

export const LINK_ENDED: Record<SlackLinkOutcome, string> = {
  linked: 'Your Slack account is linked, so you can ask Inhouse in Slack now.',
  cancelled: "You cancelled the Slack sign-in, so your account isn't linked.",
  expired: 'That Slack sign-in took too long, so start it again.',
  guest: "That's a guest account in Slack, and only full members of your workspace can link.",
  other_workspace: "That account is in another Slack workspace, so sign in to your team's workspace instead.",
  taken: 'That Slack account is already linked to someone else on your team.',
  failed: "Slack didn't finish the sign-in, so try again in a minute.",
}

/** The line for the outcome an address carries. One off the list (a mangled address) reads as a sign-in that didn't finish. */
export const linkEnded = (outcome: string): string => LINK_ENDED[Object.hasOwn(LINK_ENDED, outcome) ? outcome as SlackLinkOutcome : 'failed']

/** Whether an outcome is the one that worked. */
export const isLinked = (outcome: string): boolean => linkEnded(outcome) === LINK_ENDED.linked

/** Why a channel can't be added, by the save's reason, with its name (`#name`). */
export const CHANNEL_REFUSED: Record<string, (name: string) => string> = {
  [REASON.sharedChannel]: n => `${n} is shared with another company, so it can't be added.`,
  [REASON.archived]: n => `${n} is archived, so it can't be added.`,
  [REASON.notPublic]: n => `${n} isn't public. Only public channels can be added.`,
  [REASON.channelNotFound]: n => `${n} isn't in Slack any more.`,
}

/** What a save did, once it's saved. */
export const ADDED = (name: string): string => `Inhouse works in ${name} now.`
export const REMOVED = (name: string): string => `Inhouse doesn't work in ${name} any more.`
export const UNLINKED = 'Your Slack account is unlinked.'

export const CHANGED = 'Someone changed this just now. It shows the latest.'
export const SAVE_FAILED = "That wasn't saved. Try again in a moment."
export const NOT_CONNECTED = 'Slack turned the Inhouse app away, so nothing was saved.'
export const LINK_FAILED = "Slack's sign-in didn't open. Try again in a moment."
export const TURNED_OFF = 'Inhouse in Slack was just turned off, so you can link once an admin turns it on.'
export const UNLINK_FAILED = "Your account wasn't unlinked. Try again in a moment."
