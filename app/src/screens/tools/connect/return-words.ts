// What a sign-in that came back refused says: the connect dialog's notice beside its "Sign in" step, and the toast where
// the return lands anywhere else. One sentence and one next step per code the callback can send (every hub code), from
// fixed lists only: never the address's text or the tool's own words. Loaded on demand (the dialog, or App.tsx's toast),
// so the lines stay out of Today's first load.
import { connectReasonText, isConnectReasonCode } from '../../../../shared/connect-reasons'
import type { ConnectOutcome } from '../../../../shared/contract/audit'
import type { VendorError } from '../../../../shared/vendor-error'
import { adviceOf } from './words'
import type { Notice } from './words'

type Line = { text: string, advice: string }

const AGAIN = 'Try signing in again.'
const WAIT = 'Wait a minute, then sign in again.'
const ASK_TEAM = "Ask the tool's team, or check its docs for another way to connect."
const ASK_LATER = "Try again in a moment. If it keeps happening, ask the tool's team."

/**
 * Each code's line, by the tool's name. Every outcome but `ok` has one (the type and the table test over the outcome list
 * hold that), and each says what to do: wait and sign in again, fix something, or ask the tool's team.
 */
export const RETURN_WORDS: Record<Exclude<ConnectOutcome, 'ok'>, (name: string) => Line> = {
  connect_refused: name => ({ text: `${name} didn't finish the sign-in. It may have been cancelled on ${name}'s page.`, advice: AGAIN }),
  scope_mismatch: name => ({ text: `${name} gave Inhouse different permissions than the ones it needs.`, advice: `Sign in again and allow what ${name} asks for.` }),
  workspace_mismatch: () => ({ text: "That's a different workspace from the one this connector is connected to.", advice: AGAIN }),
  state_invalid: () => ({ text: 'That sign-in link expired before it came back.', advice: AGAIN }),
  connect_stale: () => ({ text: 'Something changed here while you signed in.', advice: AGAIN }),
  invalid_args: () => ({ text: 'The sign-in came back incomplete.', advice: AGAIN }),
  unknown_tool: () => ({ text: "We can't find this connector any more. It may have been removed.", advice: 'Add it again from its address.' }),
  write_refused: () => ({ text: "Changes to this connector can't be made right now.", advice: WAIT }),
  not_configured: () => ({ text: "This connector isn't fully set up in Inhouse yet.", advice: 'Ask the Inhouse team to finish setting it up, then sign in again.' }),
  credentials_rejected: name => ({ text: `${name} didn't accept the sign-in.`, advice: `Sign in again with an account that can use ${name}.` }),
  key_unavailable: () => ({ text: "Inhouse couldn't save the sign-in safely just now.", advice: WAIT }),
  upstream_unavailable: name => ({ text: `We couldn't reach ${name}.`, advice: WAIT }),
  upstream_rejected: name => ({
    text: `${name} turned the request away.`,
    advice: `Check that your account at ${name} may connect apps (some tools need an admin to allow it), then sign in again.`,
  }),
  upstream_malformed: name => ({ text: `${name} answered in a way we couldn't read.`, advice: ASK_LATER }),
  upstream_version_mismatch: name => ({ text: `${name} answered in a version Inhouse can't use yet.`, advice: "There's nothing to change on your side. Try again once the tool or Inhouse is updated." }),
  rate_limited: () => ({ text: 'There were too many sign-ins in a short time.', advice: 'Wait a few minutes, then sign in again.' }),
  result_too_large: name => ({ text: `${name}'s answer was too big to read.`, advice: ASK_LATER }),
  internal: () => ({ text: 'Something went wrong in Inhouse while signing in.', advice: WAIT }),
  paused: () => ({ text: 'This connector is paused.', advice: 'Resume it on its page, then sign in again.' }),
  needs_key: () => ({ text: 'This connector needs a new key, not a sign-in.', advice: 'Add a new key on its page.' }),
  definition_changed: () => ({ text: "This connector's setup changed while you signed in.", advice: 'Open it again, then sign in once more.' }),
  needs_input: name => ({ text: `${name} asked for something Inhouse can't give during a sign-in.`, advice: ASK_TEAM }),
  leak: () => ({ text: "We stopped this so one connector's data wouldn't go to another.", advice: "Check the tool's address, or ask the Inhouse team." }),
  client_fault: name => ({ text: `${name}'s login server turned Inhouse away.`, advice: ASK_TEAM }),
  not_built: () => ({ text: "Signing in to this connector isn't ready in Inhouse yet.", advice: 'Try again once Inhouse is updated.' }),
}

/** A code off the list (an older or newer callback's, or a mangled one). */
const OFF_LIST: Line = { text: 'Something went wrong while signing in.', advice: AGAIN }

/** The line for a code and its reason: a listed reason first, then the code's own, then the plain one. */
function lineOf(code: string, reason: string | null, name: string): Line & { reason: Notice['reason'] } {
  if (reason !== null && isConnectReasonCode(reason)) return { text: connectReasonText(reason) ?? '', advice: adviceOf(reason, true) ?? AGAIN, reason }
  const words = code !== 'ok' && Object.hasOwn(RETURN_WORDS, code) ? RETURN_WORDS[code as keyof typeof RETURN_WORDS](name) : OFF_LIST
  return { ...words, reason: null }
}

/**
 * The notice for a sign-in that came back refused (App.tsx carries its codes to the connect dialog): the tool's name, why
 * from the fixed lists, and what to do next. The login server's own bounded error goes to Copy details only.
 */
export function returnNoticeOf(code: string, reason: string | null, name: string, vendor: VendorError | null = null): Notice {
  const said = vendor === null ? {} : { said: `${name} said: ${vendor.error}${vendor.description !== null ? ` (${vendor.description})` : ''}` }
  return { title: `${name} didn't connect`, ...lineOf(code, reason, name), ...said }
}

/** The toast for a refused return that lands outside the dialog, which names no tool: one line, then what to do. */
export function returnLine(error: { code: string; reason: string | null }): string {
  const { text, advice } = lineOf(error.code, error.reason, 'the tool')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${advice}`
}
