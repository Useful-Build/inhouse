// What each plain reason says, in words. The hub's list of codes is `CONNECT_REASONS` in
// app/hub/connections/reasons.ts; it travels as `connect_refused: <reason>` and the API answers it as `error.reason`.
// This file holds the sentences and the closed list the product and the browser check a code against (the client bundle
// imports nothing from the hub at run time, so the list is written out; the type checks below keep it equal to the hub's,
// and reasons.test.ts keeps the two arrays equal too). One sentence per code, plain, no server text and no address.
import type { ConnectReason } from '../hub/connections/reasons.ts'

export const CONNECT_REASON_TEXT = {
  address_not_https: "That address isn't https. Tools connect over https only.",
  address_not_public: 'That address points to a private or internal place. Inhouse only connects to public servers.',
  address_unresolved: "We couldn't find a public server at that name.",
  address_secret_query: 'That address carries a key or a token after the ?. Inhouse never keeps one in an address.',
  firewall_page: 'A security page answered instead of the tool. The server may block automated requests.',
  redirected: "That address sends visitors somewhere else. Paste the tool's final address instead.",
  not_mcp: 'Nothing at that address speaks MCP. It may be a normal web API.',
  metadata_address_refused: "The tool's sign-in details pointed at a private or unsafe address, so we stopped.",
  metadata_unreadable: "The tool's sign-in details couldn't be read.",
  metadata_mismatch: "The tool's sign-in details don't match its address, so we didn't trust them.",
  list_unreadable: "The tool answered, but its list of actions couldn't be read.",
  timed_out: 'The tool took too long to answer.',
  unreachable: "We couldn't reach the tool.",
  answer_too_large: "The tool's answer was too big to read.",
  rate_limited: 'The tool asked us to slow down. Try again soon.',
  version_unsupported: "The tool speaks a version of MCP that Inhouse doesn't support.",
  server_refused: 'The tool refused the request.',
  destination_refused: "The check was stopped: that address isn't one this connection allows.",
  credential_rejected: "The tool didn't accept the credential.",
  open_without_credential: "The tool answers without any credential, so it isn't protected. We didn't connect it.",
  anonymous_unproven: "We couldn't confirm that the tool refuses requests with no credential.",
  settings_invalid: "This connection's settings aren't valid.",
  signin_changed: "The tool's sign-in details changed since it was set up. An admin needs to set it up again.",
  issuer_mismatch: "The sign-in came back from a different login server than the one we started with, so we didn't use it.",
  no_client: "The tool's login server doesn't accept Inhouse yet. An admin can register an app for it.",
  client_not_accepted: "The tool's login server turned Inhouse's sign-in away before you could log in. It may only take apps it has approved.",
  signin_refused: "The tool's login server refused the sign-in. Try signing in again.",
  connections_cap: "This brand already has as many connected tools as it can. Remove one you don't use, then try again.",
  slug_taken: 'Another connected tool already uses that name. Pick another name.',
  slug_reserved: 'Inhouse already uses that name for one of its own tools. Pick another name.',
  key_place_missing: 'We need to know where the key goes. Name its header, then try again.',
} as const satisfies Record<ConnectReason, string>

export type ConnectReasonCode = keyof typeof CONNECT_REASON_TEXT

/** The reason a login server gives when it takes no Inhouse app by itself (the screen then asks for a registered app's ID and secret). */
export const REASON_NO_CLIENT = 'no_client' as const satisfies ConnectReasonCode
/** A sign-in refused because the tool's sign-in details changed: the connect page offers to review the new ones. */
export const REASON_SIGNIN_CHANGED = 'signin_changed' as const satisfies ConnectReasonCode

/** The codes, in the list's order: the error body's `reason` accepts each (shared/contract/common.ts), so a browser reads a refusal's reason. */
export const CONNECT_REASON_CODES = Object.keys(CONNECT_REASON_TEXT) as [ConnectReasonCode, ...ConnectReasonCode[]]

// Both directions: a code added to one list and not the other fails the type check.
type SameCodes = [ConnectReason] extends [ConnectReasonCode] ? ([ConnectReasonCode] extends [ConnectReason] ? true : never) : never
export const CONNECT_REASONS_MATCH: SameCodes = true

export const isConnectReasonCode = (v: unknown): v is ConnectReasonCode => typeof v === 'string' && Object.hasOwn(CONNECT_REASON_TEXT, v)

/** The sentence for a code, or null for anything not on the list (a screen shows its own generic line then). */
export const connectReasonText = (code: unknown): string | null => (isConnectReasonCode(code) ? CONNECT_REASON_TEXT[code] : null)
