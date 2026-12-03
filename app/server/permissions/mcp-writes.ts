// Stage 2 A6 (decision 10, Fable M6 and its answer to question 2): the product half of the master switch for writes in
// tools connected by address (`mcp.tool.call`). It replaces Stage 1's build constant `MCP_WRITES_ON`.
//
// The switch is the technical setting `t:mcp_writes`, the Inhouse team's to write (route 12; an Admin writes only
// `tm:*:on`, server/auth/matrix.ts). Missing, a reset (null) or true: on. False or any other stored value: off. Off, the
// connected tools still read and nothing disconnects; every write to them is refused at the listing (egress/actions.ts),
// the prompt (prompt/connected.ts), the request (outbox/store.ts) and inside the claim's own statement
// (claim-guard.ts), so a flip to off stops an approved card still in its hold (withdrawn `policy_changed`, claim.ts).
// The built-in Shopify and Slack writes never read it.
//
// The hub's half is its own Worker variable `MCP_WRITES` (hub/connections/mcp-writes.ts `hubMcpWritesOn`), which the
// product can't change: a write goes out only while both are on.
import { first, stmt } from '../db/sql.ts'

export const MCP_WRITES_KEY = 't:mcp_writes'

/**
 * The switch as a SQL condition, true while it is on: no brand row for the key whose stored text is anything but
 * `true` or `null`. Holds no parameter, so it drops into any statement (the claim's guard reads it in the claim itself).
 */
export const MCP_WRITES_ON_SQL = `NOT EXISTS (SELECT 1 FROM settings mws WHERE mws.owner = 'brand' AND mws.key = '${MCP_WRITES_KEY}'
    AND mws.value_json NOT IN ('true', 'null'))`

/**
 * The switch from the stored text (`settings.value_json`, null when there's no row), exactly as `MCP_WRITES_ON_SQL`
 * reads it; for every value the settings store writes (`JSON.stringify`) it agrees with the page's reading, `mcpWritesSwitchOn` (mcp-writes.test.ts).
 */
export const mcpWritesOnStored = (valueJson: string | null): boolean => valueJson === null || valueJson === 'true' || valueJson === 'null'

/** Whether the switch is on now. Every reader outside a single statement calls this at the moment it decides. */
export async function mcpWritesOn(db: D1Database): Promise<boolean> {
  const row = await first<{ value_json: string }>(db, stmt(`SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?`, MCP_WRITES_KEY))
  return mcpWritesOnStored(row?.value_json ?? null)
}
