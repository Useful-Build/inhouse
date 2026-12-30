// Apart from mcp-servers.ts, with no import: the Worker's tests compare its own limits with this, without the runner's packages.
/**
 * How long one of our own tools may take: `make_image` waits for the image model, minutes at GPT Image's top qualities
 * (server/images/make.ts, whose limits add up to less). Over `MCP_TOOL_TIMEOUT`, which the other servers keep, and no
 * more than the CLI's own 5 minutes for a call with no word from the server (https://code.claude.com/docs/en/mcp).
 */
export const INHOUSE_CALL_MS = 300_000
