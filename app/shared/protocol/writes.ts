// The tool calls that can propose a write, as the SDK names them. One copy for both sides: the server keeps such a call's
// audit record as an invocation a write is admitted against (server/do/brand-agent/invocations.ts), and the root runner
// holds such a call until the server has stored that record (runner/src/server/session-host.ts `waitsForRecord`, which adds
// the calls that write to memory); every other call's record may be sent in the background.

/** The `actions` MCP server's tools as the SDK names them (`mcp__actions__<tool>`; runner/src/session/mcp-servers.ts). */
export const ACTIONS_TOOL_PREFIX = 'mcp__actions__'
/** `approval_request` on the `inhouse` server, as the SDK names it. */
export const APPROVAL_REQUEST_TOOL = 'mcp__inhouse__approval_request'
/** `notification_send` on the `inhouse` server: its post to a listed Slack channel goes through the outbox. */
export const NOTIFICATION_SEND_TOOL = 'mcp__inhouse__notification_send'
/** `code_run` on the `apps` server, as the SDK names it: an admitted script may propose writes. */
export const CODE_RUN_TOOL = 'mcp__apps__code_run'

/** Whether a tool call can propose a write, so its invocation is kept for admission. */
export const proposesWrite = (toolName: string): boolean =>
  toolName.startsWith(ACTIONS_TOOL_PREFIX) || toolName === APPROVAL_REQUEST_TOOL || toolName === NOTIFICATION_SEND_TOOL || toolName === CODE_RUN_TOOL

/** Inhouse's own tools, as the SDK names them. */
export const INHOUSE_TOOL_PREFIX = 'mcp__inhouse__'
const memoryTools = (...names: string[]): ReadonlySet<string> => new Set(names.map(n => `${INHOUSE_TOOL_PREFIX}memory_${n}`))
/** The memory tools that only read, and those that write. */
export const MEMORY_READ_TOOLS = memoryTools('search', 'list')
export const MEMORY_WRITE_TOOLS = memoryTools('save', 'update', 'forget')

/**
 * Whether a tool call waits until the server has stored its record, and with it every earlier one: a call that can propose
 * a write, and one that writes to memory (the server decides from the records before it whether it is the person's own
 * words: server/do/brand-agent/said.ts).
 */
export const waitsForRecord = (toolName: string): boolean => proposesWrite(toolName) || MEMORY_WRITE_TOOLS.has(toolName)
