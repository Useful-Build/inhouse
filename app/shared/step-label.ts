// A step's label in the chat's live work rows and its trace (p3-design 2 "SDK mapping"): fixed words the server picks from
// the tool's name, never model text. One function for the product Worker (server/do/brand-agent/map-events.ts) and the
// demo (src/agent/mock-chat.ts), so the demo can only show a status the product can send (U-18).
//
// U-13: a call to a built-in connector's tool names that connector ("Reading Shopify") and carries its key, so the live
// row gets its logo. A hub tool is `<connector>_<resource>_<action>` (hub/codemode/tools-binding.ts) on the `apps` server
// (a read) or the `actions` server (a proposed change). The connector's name is its write operations' own label
// (shared/packs/installed.ts), so a connector no operation names keeps the plain words. A connection by address
// (`<slug>_<tool>`) has no built-in name: it stays "Using a tool".
import { CORE_OPERATIONS, PACKS } from './packs/installed.ts'

/** Tool names (the SDK's built-ins and the `inhouse` server's) to the work row's label. Anything else: `Using a tool`. */
export const STEP_LABELS: Readonly<Record<string, string>> = {
  WebFetch: 'Reading a web page',
  WebSearch: 'Searching the web',
  Read: 'Reading a file',
  Write: 'Writing a file',
  Edit: 'Editing a file',
  Glob: 'Looking for files',
  Grep: 'Searching files',
  Bash: 'Running a command',
  Task: 'Asking a helper',
  Agent: 'Asking a helper',
  TodoWrite: 'Planning the steps',
  ToolSearch: 'Finding a tool',
}
const MCP_PREFIX = 'mcp__inhouse__'
const MCP_LABELS: Readonly<Record<string, string>> = {
  memory_search: 'Searching memory',
  memory_list: 'Reading memory',
  memory_save: 'Saving to memory',
  memory_update: 'Updating memory',
  memory_forget: 'Forgetting a memory',
  history_search: 'Searching past chats',
  history_read: 'Reading a past chat',
}
/** Stage 1 M4-U2b: a script is its own step ("Running a script"). `code_run` on the `apps` server (invocations.ts `CODE_RUN_TOOL`). */
export const CODE_RUN_TOOL_NAME = 'mcp__apps__code_run'
export const SCRIPT_LABEL = 'Running a script'
export const GENERIC_LABEL = 'Using a tool'

const APPS_PREFIX = 'mcp__apps__'
const ACTIONS_PREFIX = 'mcp__actions__'

/** Built-in connector ids to their names, from the write operations' labels (`mcp`, a connection's, is no connector of ours). */
export const CONNECTOR_NAMES: ReadonlyMap<string, string> = new Map(
  [...CORE_OPERATIONS, ...PACKS.flatMap(p => p.operations)]
    .map(o => [o.key.split('.')[0]!, o.toolLabel] as const)
    .filter(([id]) => id !== 'mcp'),
)

/** A hub tool's connector, when its name starts with a built-in connector's id and an underscore. */
function connectorOf(name: string): string | null {
  const at = name.indexOf('_')
  if (at <= 0) return null
  const id = name.slice(0, at)
  return CONNECTOR_NAMES.has(id) && name.length > at + 1 ? id : null
}

/** One step's words and, for a built-in connector's tool, that connector's key (its logo). */
export interface StepWords { label: string; app?: string }

export function stepOf(tool: string): StepWords {
  if (Object.hasOwn(STEP_LABELS, tool)) return { label: STEP_LABELS[tool]! }
  if (tool === CODE_RUN_TOOL_NAME) return { label: SCRIPT_LABEL }
  if (tool.startsWith(MCP_PREFIX)) {
    const name = tool.slice(MCP_PREFIX.length)
    if (Object.hasOwn(MCP_LABELS, name)) return { label: MCP_LABELS[name]! }
  }
  for (const [prefix, verb] of [[APPS_PREFIX, 'Reading'], [ACTIONS_PREFIX, 'Asking to change']] as const) {
    if (!tool.startsWith(prefix)) continue
    const app = connectorOf(tool.slice(prefix.length))
    if (app !== null) return { label: `${verb} ${CONNECTOR_NAMES.get(app)!}`, app }
  }
  return { label: GENERIC_LABEL }
}

export const stepLabel = (tool: string): string => stepOf(tool).label

/** Every label `stepOf` can give: the demo's steps are checked against it. */
export function allStepLabels(): Set<string> {
  const out = new Set<string>([...Object.values(STEP_LABELS), ...Object.values(MCP_LABELS), SCRIPT_LABEL, GENERIC_LABEL])
  for (const name of CONNECTOR_NAMES.values()) { out.add(`Reading ${name}`); out.add(`Asking to change ${name}`) }
  return out
}
