// Limits of a connected tool that the connect page shows in words as well as the contract checks. No imports: the
// browser reads this file without loading zod, whose first object schema probes `new Function`, which the CSP blocks
// (shared/contract/jitless.ts; build-support/csp-imports.test.ts keeps such imports out of the demo client).

/**
 * The most tools one connection stores: the hub's `CONNECTION_CAPS.snapshotTools`, written out (tool-text.test.ts pins
 * them equal): a lower cap here would refuse a whole hub answer.
 */
export const CONNECTION_TOOLS_MAX = 500
