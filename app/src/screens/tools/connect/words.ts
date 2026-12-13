// What the connect screens say when something is refused. Every refusal is one sentence of ours: a reason from
// the fixed list (shared/connect-reasons.ts) or the refusal's code, never text from the server or the tool, an address or a key.
// Plain words, no dashes, no exclamation marks.
import { REASON_NO_CLIENT, connectReasonText, isConnectReasonCode } from '../../../../shared/connect-reasons'
import type { ConnectReasonCode } from '../../../../shared/connect-reasons'
import { CONNECTION_TOOLS_MAX } from '../../../../shared/contract/connection-limits'
import type { ToolRefusal } from '../../../../shared/contract/connections'
import type { VendorError } from '../../../../shared/vendor-error'
import { CONNECT_REFUSAL, NOT_FOUND } from '../../../../shared/contract/error-codes'
import { AgentError } from '../../../agent/types'

/** Where in the flow a call was made: the same code reads differently at each. */
export type Where = 'detect' | 'prepare' | 'signin' | 'credential' | 'confirm' | 'load' | 'tools' | 'connector'

/** A refusal as the screen shows it: the title, one sentence, what to do, and the short reason name for the team (the fixed code only). */
export interface Notice {
  title: string; text: string; advice: string | null; reason: ConnectReasonCode | null
  /** Nothing went wrong (a tool Inhouse hasn't opened yet): told in the calm style, not as a failure. */
  calm?: true
  /** The login server's own bounded error ("<name> said: <code> (<description>)"), for Copy details only, never on the page. */
  said?: string
}

const CHECK_ADDRESS = "Check the address against the tool's docs, or ask its team for their MCP details."
const LATER = 'Try again in a moment.'

/**
 * What to try when the list fails once the person has signed in (the sign-in's return, the review, a confirm, opening a
 * connection): the address was right, so checking it is no help there. Before a sign-in these keep `ADVICE`'s.
 */
const ADVICE_SIGNED_IN: Partial<Record<ConnectReasonCode, string>> = {
  list_unreadable: "Try again in a moment. If it keeps failing, the tool's team needs to fix its list.",
  server_refused: 'Check that your account at the tool may use its MCP server (some tools need an admin to turn it on), then try again.',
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
  not_approved: "It's on our list for later. You can connect any other tool now.",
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
const adviceOf = (reason: ConnectReasonCode, signedIn: boolean): string | null =>
  (signedIn ? ADVICE_SIGNED_IN[reason] : undefined) ?? ADVICE[reason] ?? null

const TITLE: Record<Where, string> = {
  detect: "We couldn't check that address", prepare: "We couldn't set it up", signin: "We couldn't start the sign-in", credential: "We couldn't save that",
  confirm: "We couldn't confirm the tools", tools: "We couldn't read the tools", load: "We couldn't open this connection", connector: "We couldn't start the connector",
}

/** The refusals that are no failure (the tool isn't open in Inhouse yet): their own heading, in the calm style, wherever they come. */
const CALM_TITLE: Partial<Record<ConnectReasonCode, string>> = { not_approved: "This tool isn't available yet" }
const ofReason = (reason: ConnectReasonCode, at: Where): Notice => {
  const calm = CALM_TITLE[reason]
  return { title: calm ?? TITLE[at], text: connectReasonText(reason) ?? '', advice: adviceOf(reason, SIGNED_IN.has(at)), reason, ...(calm !== undefined ? { calm: true as const } : {}) }
}

/** One fixed sentence for the codes that carry no reason. */
function byCode(e: AgentError, at: Where): string {
  switch (e.code) {
    case 'forbidden': return 'Only admins can connect tools.'
    case NOT_FOUND: return "We can't find that connection. It may have been removed."
    case 'conflict': return at === 'confirm' ? "The tool's list changed while you were reviewing it. It's been read again." : 'Someone changed this first. Read it again and try once more.'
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
  title: "We couldn't start the sign-in", text: 'That address no longer asks for a sign-in the same way.', advice: 'Remove the tool, then connect it again from its address.', reason: null,
}

/** The login server takes no Inhouse app by itself: the screen asks for a registered app's ID and secret instead. */
export const needsClient = (error: unknown): boolean => error instanceof AgentError && error.reason === REASON_NO_CLIENT

const UNUSABLE = "We can't use this tool"
const REFUSAL: Record<ToolRefusal, string> = {
  schema_too_large: `${UNUSABLE}. What it can be given is larger than we can read.`,
  schema_too_deep: `${UNUSABLE}. What it can be given is nested deeper than we can read.`,
  schema_too_wide: `${UNUSABLE}. It takes more inputs than we can read.`,
  schema_ref: `${UNUSABLE}. What it can be given points to a part we can't find or follow.`,
  schema_shape: `${UNUSABLE}. What it can be given isn't written the way the standard asks.`,
  text_too_long: `${UNUSABLE}. Its title or description is too long.`,
  header_rule: `${UNUSABLE}. It asks to set a request header in a way we don't allow.`,
  name: `${UNUSABLE}. Its name is too long or has characters a tool name can't have.`,
}

/** Why a tool its server offers is left out, in one line of ours. No reason: it was left out before reasons were kept. */
export const refusalText = (why: ToolRefusal | null | undefined): string => (why ? REFUSAL[why] : `${UNUSABLE} as it's written.`)

/**
 * The tools a server listed past what one connection holds (a count, or the room their descriptions take): they are in no
 * list and can't be turned on, so the page says how many.
 */
export const notStoredText = (n: number): string =>
  `${n === 1 ? "1 more tool isn't shown" : `${n} more tools aren't shown`}. One connection holds up to ${CONNECTION_TOOLS_MAX} tools, fewer when their descriptions and inputs are long.`

const SIGN_IN_AGAIN = 'Try signing in again.'
/** What a code the sign-in's return carries says when it has no listed reason. The tool's own words never show on the page. */
const RETURN_TEXT: Record<string, (name: string) => { text: string, advice: string }> = {
  connect_refused: name => ({ text: `${name} didn't finish the sign-in. It may have been cancelled on ${name}'s page.`, advice: SIGN_IN_AGAIN }),
  scope_mismatch: name => ({ text: `${name} gave Inhouse different permissions than the ones it needs.`, advice: `Sign in again and allow what ${name} asks for.` }),
  workspace_mismatch: () => ({ text: "That's a different workspace from the one this tool is connected to.", advice: SIGN_IN_AGAIN }),
  state_invalid: () => ({ text: 'That sign-in link expired before it came back.', advice: SIGN_IN_AGAIN }),
  connect_stale: () => ({ text: 'Something changed here while you signed in.', advice: SIGN_IN_AGAIN }),
}

/**
 * The notice for a sign-in that came back refused (App.tsx carries its codes to the connect dialog): the tool's name, why
 * from the fixed lists (a listed reason first), and what to do next. A code or reason off the lists reads as a plain failure.
 */
export function returnNoticeOf(code: string, reason: string | null, name: string, vendor: VendorError | null = null): Notice {
  const title = `${name} didn't connect`
  const said = vendor === null ? {} : { said: `${name} said: ${vendor.error}${vendor.description !== null ? ` (${vendor.description})` : ''}` }
  if (reason !== null && isConnectReasonCode(reason)) return { title, text: connectReasonText(reason) ?? '', advice: adviceOf(reason, true) ?? SIGN_IN_AGAIN, reason, ...said }
  const line = Object.hasOwn(RETURN_TEXT, code) ? RETURN_TEXT[code]!(name) : { text: 'Something went wrong while signing in.', advice: SIGN_IN_AGAIN }
  return { title, ...line, reason: null, ...said }
}
