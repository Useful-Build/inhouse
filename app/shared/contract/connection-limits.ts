// Limits of a connected tool that the connect page shows in words as well as the contract checks. No imports: the
// browser reads this file without loading zod, whose first object schema probes `new Function`, which the CSP blocks
// (shared/contract/jitless.ts; build-support/csp-imports.test.ts keeps such imports out of the demo client).

/**
 * The most tools one connection stores: the hub's `CONNECTION_CAPS.snapshotTools`, written out (tool-text.test.ts pins
 * them equal): a lower cap here would refuse a whole hub answer.
 */
export const CONNECTION_TOOLS_MAX = 500

/** The most scopes a detect answer names (the steps window lists them; a session-kept app keeps them). */
export const DETECT_SCOPES_MAX = 40
/** A scope as the login server spells it: printable characters, no space, quote or backslash (RFC 6749 section 3.3). */
export const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/
