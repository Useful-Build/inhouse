// What the connect screens say when something is refused. Every refusal is one sentence of ours: a reason from
// the fixed list (shared/connect-reasons.ts) or the refusal's code, never text from the server or the tool, an address or a key.
// Plain words, no dashes, no exclamation marks.
import { REASON_NO_CLIENT, connectReasonText, isConnectReasonCode } from '../../../../shared/connect-reasons'
import type { ConnectReasonCode } from '../../../../shared/connect-reasons'
import { CONNECTION_TOOLS_MAX } from '../../../../shared/contract/connection-limits'
import type { ToolRefusal } from '../../../../shared/contract/connections'
import type { ErrorReason } from '../../../../shared/contract/common'
import { CONNECT_REFUSAL, NOT_FOUND } from '../../../../shared/contract/error-codes'
import { AgentError } from '../../../agent/types'
export { adminNames, askAdmins } from '../../../lib/admins'

/** Where in the flow a call was made: the same code reads differently at each. */
export type Where = 'detect' | 'prepare' | 'signin' | 'credential' | 'confirm' | 'load' | 'tools' | 'connector'

/** A refusal as the screen shows it: the title, one sentence, what to do, and the short reason name for the team (the fixed code only). */
export interface Notice {
  title: string; text: string; advice: string | null; reason: ConnectReasonCode | null
  /** Nothing went wrong (a connector Inhouse hasn't opened yet): told in the calm style, not as a failure. */
  calm?: true
  /** The login server's own bounded error ("<name> said: <code> (<description>)"), for Copy details only, never on the page. */
  said?: string
}

const CHECK_ADDRESS = "Check the address against the tool's docs, or ask its team for its connection address."
const LATER = 'Try again in a moment.'

/**
 * What to try when the list fails once the person has signed in (the sign-in's return, the review, a confirm, opening a
 * connection): the address was right, so checking it is no help there. Before a sign-in these keep `ADVICE`'s.
 */
const ADVICE_SIGNED_IN: Partial<Record<ConnectReasonCode, string>> = {
  list_unreadable: "Try again in a moment. If it keeps failing, the tool's team needs to fix its list.",
  server_refused: 'Check that your account at the tool may connect to Inhouse (some tools need an admin to turn it on), then try again.',
  version_unsupported: "There's nothing to change on your side. Try again once the tool or Inhouse is updated.",
}

const ADVICE: Partial<Record<ConnectReasonCode, string | null>> = {
  address_not_https: CHECK_ADDRESS, address_not_public: CHECK_ADDRESS, address_unresolved: CHECK_ADDRESS, firewall_page: CHECK_ADDRESS, redirected: CHECK_ADDRESS,
  not_mcp: CHECK_ADDRESS, metadata_address_refused: CHECK_ADDRESS, metadata_unreadable: CHECK_ADDRESS, metadata_mismatch: CHECK_ADDRESS, list_unreadable: CHECK_ADDRESS,
  version_unsupported: CHECK_ADDRESS, server_refused: CHECK_ADDRESS, destination_refused: CHECK_ADDRESS,
  address_secret_query: 'Take that part out of the address, and add the key in the next step instead.',
  timed_out: LATER, unreachable: LATER, answer_too_large: LATER, rate_limited: LATER,
  credential_rejected: 'Check you copied all of it, then try again.',
  no_client: "Register an app on the tool's login server, then paste its ID and secret here.",
  client_not_accepted: "Ask the tool's team to allow Inhouse, or check its docs for another way to connect.",
  not_approved: "It's on our list for later. You can add any other connector now.",
  signin_refused: 'Try signing in again.',
  signin_changed: 'Review the new sign-in details, then sign in again.',
  issuer_mismatch: 'Start again from the address.',
  settings_invalid: null,
}

/** The steps a list is read at once the person has signed in: the sign-in's return reads `ADVICE_SIGNED_IN` too. */
const SIGNED_IN: ReadonlySet<Where> = new Set<Where>(['tools', 'confirm', 'load'])
/** The steps that only read: a timeout or a 5xx there saved nothing, so the client's "We couldn't save that" would be wrong. */
const READS: ReadonlySet<Where> = new Set<Where>(['detect', 'tools', 'load'])
const NOT_REACHED = "We couldn't reach Inhouse. Try again in a moment."
export const adviceOf = (reason: ConnectReasonCode, signedIn: boolean): string | null =>
  (signedIn ? ADVICE_SIGNED_IN[reason] : undefined) ?? ADVICE[reason] ?? null

/**
 * The refusals the same address would get again. Every other one can pass: a tool that's down can answer with an HTML error
 * page, which reads as a security page, and a name lookup that fails or times out reads as an address that wasn't found
 * (or, for a sign-in address, as an unsafe one).
 */
const FINAL_FOR_ADDRESS: Partial<Record<ConnectReasonCode, true>> = {
  address_not_https: true, address_not_public: true, address_secret_query: true, redirected: true, not_mcp: true, metadata_mismatch: true,
  version_unsupported: true, destination_refused: true, settings_invalid: true, not_approved: true,
}
export const addressRefused = (n: Notice): boolean => n.reason !== null && FINAL_FOR_ADDRESS[n.reason] === true

const TITLE: Record<Where, string> = {
  detect: "We couldn't check that address", prepare: "We couldn't set it up", signin: "We couldn't start the sign-in", credential: "We couldn't save that",
  confirm: "We couldn't save its actions", tools: "We couldn't read its actions", load: "We couldn't open this connection", connector: "We couldn't start the connector",
}

/** The refusals that are no failure (the connector isn't open in Inhouse yet): their own heading, in the calm style, wherever they come. */
const CALM_TITLE: Partial<Record<ConnectReasonCode, string>> = { not_approved: "This connector isn't available yet" }
const ofReason = (reason: ConnectReasonCode, at: Where): Notice => {
  const calm = CALM_TITLE[reason]
  return { title: calm ?? TITLE[at], text: connectReasonText(reason) ?? '', advice: adviceOf(reason, SIGNED_IN.has(at)), reason, ...(calm !== undefined ? { calm: true as const } : {}) }
}

const ASK_TEAM = "Ask the tool's team, or check its docs for another way to connect."
/**
 * A hub refusal no plain reason says, named by the hub's own code (the server's `connectionFailure`): one sentence and what
 * to do (wait and try again, fix something, or ask the tool's team). An older server sends none of these, and the code's
 * own line shows.
 */
const HUB_REASON: Partial<Record<ErrorReason, { text: string, advice: string }>> = {
  paused: { text: 'This connector is paused.', advice: 'Resume it on its page, then try again.' },
  not_configured: { text: "This connector isn't fully set up in Inhouse yet.", advice: 'Ask the Inhouse team to finish setting it up.' },
  definition_changed: { text: 'This connector changed while you were working on it.', advice: 'Read it again and try once more.' },
  scope_mismatch: { text: "The tool didn't give Inhouse all the permissions it needs.", advice: 'Sign in again and allow everything it asks for.' },
  key_unavailable: { text: "Inhouse couldn't open the tool's saved sign-in just now.", advice: LATER },
  write_refused: { text: "Changes to this connector can't be made right now.", advice: LATER },
  state_invalid: { text: 'That sign-in expired before it finished.', advice: 'Sign in again.' },
  workspace_mismatch: { text: "That's a different workspace from the one this connector is connected to.", advice: 'Sign in again with the right workspace.' },
  needs_key: { text: 'The tool needs a new key.', advice: 'Add a new key on its page.' },
  needs_input: { text: "The tool asked for something Inhouse can't give it.", advice: ASK_TEAM },
  leak: { text: "We stopped this so one connector's data wouldn't go to another.", advice: "Check the tool's address, or ask the Inhouse team." },
  client_fault: { text: "The tool's login server turned Inhouse away.", advice: ASK_TEAM },
}

/** One fixed sentence for the codes that carry no reason. */
function byCode(e: AgentError, at: Where): string {
  switch (e.code) {
    case 'forbidden': return 'Only admins can add connectors.'
    case NOT_FOUND: return "We can't find that connection. It may have been removed."
    case 'conflict': return at === 'confirm' ? "Its actions changed while you were reviewing them. They've been read again." : 'Someone changed this first. Read it again and try once more.'
    case 'invalid': return at === 'connector'
      ? "We couldn't set that up. Check the name, then try again."
      : at === 'prepare'
        ? "We couldn't set that up. Check the name and the address, then try again."
        : "That isn't allowed. Check it and try again."
    case 'unavailable': return READS.has(at) ? NOT_REACHED : e.message
    default: return e.message // offline, unavailable, rate limited, signed out, unknown: the client's own fixed words
  }
}

/** The notice for a refusal of `at`. Anything that isn't an `AgentError` reads as a plain failure; nothing it carries is shown. */
export function noticeOf(error: unknown, at: Where): Notice {
  const title = TITLE[at]
  if (!(error instanceof AgentError)) return { title, text: 'Something went wrong. Try again.', advice: null, reason: null }
  const reason = error.reason
  if (reason !== undefined && isConnectReasonCode(reason)) return ofReason(reason, at)
  if (reason === CONNECT_REFUSAL.notBuilt) {
    const text = at === 'signin' ? "Signing in from here isn't ready yet." : at === 'connector' ? "This deployment doesn't carry that connector." : "That part isn't ready yet."
    return { title, text, advice: null, reason: null }
  }
  const hub = reason !== undefined ? HUB_REASON[reason] : undefined
  if (hub !== undefined) return { title, ...hub, reason: null }
  return { title, text: byCode(error, at), advice: null, reason: null }
}

/** The notice for a refusal that came as an answer, not an error (detect's `blocked`): its reason from the fixed list, or a plain line when it names none. */
export function noticeOfReason(reason: string | null, at: Where): Notice {
  if (reason !== null && isConnectReasonCode(reason)) return ofReason(reason, at)
  return { title: TITLE[at], text: "We couldn't reach the tool.", advice: LATER, reason: null }
}

/**
 * The lines "Copy details" puts on the clipboard: the title, the sentence, the short reason name, what the login server
 * said (bounded, when it said something), the host and the time. Never an address's path, a key or a login.
 */
export function detailsText(n: Notice, host: string | null, when: string): string {
  return [n.title, n.text, ...(n.reason ? [`Reason: ${n.reason}`] : []), ...(n.said ? [n.said] : []), ...(host ? [`Host: ${host}`] : []), `When: ${when}`].join('\n')
}

/** The address no longer asks for a sign-in (or answers at another address): new details can't be confirmed in place. */
export const NO_SIGNIN_NOW: Notice = {
  title: "We couldn't start the sign-in", text: 'That address no longer asks for a sign-in the same way.', advice: 'Remove the connector, then add it again from its address.', reason: null,
}

/** The login server takes no Inhouse app by itself: the screen asks for a registered app's ID and secret instead. */
export const needsClient = (error: unknown): boolean => error instanceof AgentError && error.reason === REASON_NO_CLIENT

const UNUSABLE = "Inhouse can't use it"
const REFUSAL: Record<ToolRefusal, string> = {
  schema_too_large: `${UNUSABLE}. What it can be given is larger than we can read.`,
  schema_too_deep: `${UNUSABLE}. What it can be given is nested deeper than we can read.`,
  schema_too_wide: `${UNUSABLE}. It takes more inputs than we can read.`,
  schema_ref: `${UNUSABLE}. What it can be given points to a part we can't find or follow.`,
  schema_shape: `${UNUSABLE}. What it can be given isn't written the way the standard asks.`,
  text_too_long: `${UNUSABLE}. Its title or description is too long.`,
  header_rule: `${UNUSABLE}. It asks to set a request header in a way we don't allow.`,
  name: `${UNUSABLE}. Its name is too long or has characters an action's name can't have.`,
}

/** Why an action its server offers is left out, in one line of ours. No reason: it was left out before reasons were kept. */
export const refusalText = (why: ToolRefusal | null | undefined): string => (why ? REFUSAL[why] : `${UNUSABLE} as it's written.`)

/**
 * The actions a server listed past what one connection holds (a count, or the room their descriptions take): they are in no
 * list and can't be turned on, so the page says how many.
 */
export const notStoredText = (n: number): string =>
  `${n === 1 ? "1 more action isn't shown" : `${n} more actions aren't shown`}. One connector holds up to ${CONNECTION_TOOLS_MAX} actions, fewer when their descriptions and inputs are long.`
