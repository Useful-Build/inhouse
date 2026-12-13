// What to do next after a hub error, in Inhouse's words, by the kind of failure: written out here for the egress tests,
// never read from the code's own table, so a dropped or changed hint fails them.
const TEMPORARY = "Inhouse: a temporary error. Try this call once more; if it fails again, carry on and tell the person what you couldn't do."
const PERSON = (what: string) => `Inhouse: the app's connection needs a person to ${what} in Tools. Don't retry; tell the person and carry on with the rest.`
const HINTS: Partial<Record<string, string>> = {
  upstream_unavailable: TEMPORARY,
  internal: TEMPORARY,
  rate_limited: 'Inhouse: the app is busy for now (not a refusal). Do the rest of the task first, then try this call once more.',
  credentials_rejected: PERSON('sign in again'),
  needs_key: PERSON('give its key again'),
  scope_mismatch: "Inhouse: the app's connection doesn't allow this call. Don't retry; tell the person and carry on with the rest.",
  not_configured: "Inhouse: this app isn't connected. Don't retry; tell the person and carry on with the rest.",
  paused: "Inhouse: this app is paused by the team. Don't retry; tell the person and carry on with the rest.",
  invalid_args: 'Inhouse: the tool refused these arguments (the one named after "argument", if any): one it doesn\'t take, a required one missing, or a value not in the form its input schema asks (an id, not a name). Load its schema with tool search if it isn\'t in your prompt, fix the call and try once more.',
}

/** The hint's line after the error's text, or nothing for a code without one. */
export const hintLine = (code: string): string => (HINTS[code] === undefined ? '' : `\n${HINTS[code]}`)
