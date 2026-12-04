// Stage 2 A6 (decision 10, Fable M6 and its answer to question 2): the hub's half of the master switch for writes in
// tools connected by address (`mcp.tool.call`). It replaces Stage 1's build constant `MCP_WRITES_ON`.
//
// On only when the Worker variable `MCP_WRITES` is exactly `"on"`; unset, empty or anything else is off. Ops sets it per
// brand (one hub per brand) and the house lock allows it; nothing in the product's database can change it. Off, the
// WriteGateway refuses every MCP write before anything else (outbox-entry/gateway.ts `runWriteAction`, `sent: 'no'`)
// and `listWriteTools` (connections/gateway.ts) answers none, so the product never offers a write the hub would refuse.
// Reads, connections and the built-in Shopify and Slack writes never read it.
//
// The product's half is its own setting `t:mcp_writes` (server/permissions/mcp-writes.ts): a write goes out only while
// both are on. The test build turns this half on for its own specs (compiled in AND switched on, in the two entry files);
// no other build does. No imports, so the product's tests can load it as it is.

/** Whether this hub lets writes in connected tools out, from its env (module header). */
export const hubMcpWritesOn = (env: { MCP_WRITES?: unknown }): boolean => env.MCP_WRITES === 'on'
