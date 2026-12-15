/**
 * The tools the store check may read, by the vendor key a connection's verified address earns (its logo,
 * shared/known-logo.ts): kept apart from today-kinds.ts so Today's first load can check them without pulling in the
 * full problem-kinds table.
 */
export const CHECK_TOOLS = ['shopify', 'stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale', 'slack'] as const
export type CheckTool = (typeof CHECK_TOOLS)[number]
export const CHECK_TOOL_NAMES: Readonly<Record<CheckTool, string>> = {
  shopify: 'Shopify', stripe: 'Stripe', klaviyo: 'Klaviyo', gorgias: 'Gorgias', shipbob: 'ShipBob', loopreturns: 'Loop', triplewhale: 'Triple Whale', slack: 'Slack',
}
