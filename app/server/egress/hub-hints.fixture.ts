// What to do next after a hub error, in Inhouse's words, by the kind of failure: written out here for the egress tests,
// never read from the code's own table, so a dropped or changed hint fails them.
const TEMPORARY = "Inhouse: a temporary error. Try this call once more; if it fails again, carry on and tell the person what you couldn't do."
const PERSON = (what: string) => `Inhouse: the app's connection needs a person to ${what} in Plugins > Connectors. Don't retry; tell the person and carry on with the rest.`
const HINTS: Partial<Record<string, string>> = {
  upstream_unavailable: TEMPORARY,
  internal: TEMPORARY,
  rate_limited: 'Inhouse: the app is busy for now (not a refusal). Do the rest of the task first, then try this call once more.',
  credentials_rejected: PERSON('sign in again'),
  needs_key: PERSON('give its key again'),
  scope_mismatch: "Inhouse: the app's connection doesn't allow this call. Don't retry; tell the person and carry on with the rest.",
  not_configured: "Inhouse: this app isn't connected. Don't retry; tell the person and carry on with the rest.",
  paused: "Inhouse: this app is paused by the team. Don't retry; tell the person and carry on with the rest.",
  invalid_args: 'Inhouse: the tool refused these arguments. If an argument is named after "argument", fix that one; otherwise check the call against the tool\'s input schema (tool search loads it). Then try once more; if it fails again, tell the person what you couldn\'t do.',
}

/** The hint's line after the error's text, or nothing for a code without one. */
export const hintLine = (code: string): string => (HINTS[code] === undefined ? '' : `\n${HINTS[code]}`)

/** What follows the hint when hub.test.ts's `orders_search` is refused its arguments: its input fields (hub-reads.test.ts holds the rest). */
export const ORDERS_FIELDS = { type: 'text', text: '{"inputFields":{"required":[],"properties":{"q":{"type":"string"}}}}' }
