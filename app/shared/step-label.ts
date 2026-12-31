// A step's label in the chat's live work rows and its trace (p3-design 2 "SDK mapping"): fixed words the server picks from
// the tool's name, never model text. One function for the product Worker (server/do/brand-agent/map-events.ts) and the
// demo (src/agent/mock-chat.ts), so the demo can only show a status the product can send (U-18).
//
// A call to a built-in connector's tool names that connector ("Looking at your Shopify") and carries its key, so the
// live row gets its logo. A pack's reads are named without their connector (`orders_search`), so their words and their
// connector come from the pack ("Reading orders in Shopify"). A hub tool is otherwise `<connector>_<resource>_<action>`
// (hub/codemode/tools-binding.ts) on the `apps` server (a read) or the `actions` server (a proposed change). The
// connector's name is its write operations' own label (shared/packs/installed.ts), so a connector no operation names
// keeps the plain words. A connection by address (`<slug>_<tool>`) has no name here: the server says "Using one of your
// tools" and the page, which knows the connection, names it (src/screens/chat/step-data.ts `stepWords`).
import { CORE_OPERATIONS, PACKS } from './packs/installed.ts'
import { DESCRIBE_LABEL, FILE_IMAGES_LABEL, GENERIC_LABEL, MCP_LABELS, SCRIPT_LABEL, STEP_LABELS } from './step-words.ts'

export { GENERIC_LABEL, SCRIPT_LABEL, STEP_LABELS }

const MCP_PREFIX = 'mcp__inhouse__'
/** A script is its own step. `code_run` on the `apps` server (invocations.ts `CODE_RUN_TOOL`). */
export const CODE_RUN_TOOL_NAME = 'mcp__apps__code_run'

const DESCRIBE_TOOL_NAME = 'mcp__apps__code_describe'

const APPS_PREFIX = 'mcp__apps__'
const ACTIONS_PREFIX = 'mcp__actions__'

/** Built-in connector ids to their names, from the write operations' labels (`mcp`, a connection's, is no connector of ours). */
export const CONNECTOR_NAMES: ReadonlyMap<string, string> = new Map(
  [...CORE_OPERATIONS, ...PACKS.flatMap(p => p.operations)]
    .map(o => [o.key.split('.')[0]!, o.toolLabel] as const)
    .filter(([id]) => id !== 'mcp'),
)

/** Each installed pack's reads, by the hub's name for them: their step's words and their connector. */
const PACK_READS: ReadonlyMap<string, StepWords> = new Map(PACKS.flatMap(p => p.reads.map(r => {
  const name = CONNECTOR_NAMES.get(r.connector)
  if (name === undefined) throw new Error(`step words: pack ${p.id} reads from ${r.connector}, which no operation names`)
  return [r.key, { label: `${r.step} in ${name}`, app: r.connector }] as const
})))

/** A hub tool's connector, when its name starts with a built-in connector's id and an underscore. */
function connectorOf(name: string): string | null {
  const at = name.indexOf('_')
  if (at <= 0) return null
  const id = name.slice(0, at)
  return CONNECTOR_NAMES.has(id) && name.length > at + 1 ? id : null
}

/** One step's words and, for a built-in connector's tool, that connector's key (its logo). */
export interface StepWords { label: string; app?: string }

/** The image tools' calls, as a step names them. */
export const IMAGE_TOOL_NAMES: ReadonlySet<string> = new Set([`${MCP_PREFIX}make_image`, `${MCP_PREFIX}remove_background`])

/** An image call that says its pictures go in a file the answer makes (the tools' `for_file`). */
const imagesForFile = (tool: string, input: unknown): boolean =>
  IMAGE_TOOL_NAMES.has(tool) && typeof input === 'object' && input !== null && (input as { for_file?: unknown }).for_file === true

/** `input`: the call's own, where it says more than the tool's name does. */
export function stepOf(tool: string, input?: unknown): StepWords {
  if (imagesForFile(tool, input)) return { label: FILE_IMAGES_LABEL }
  if (Object.hasOwn(STEP_LABELS, tool)) return { label: STEP_LABELS[tool]! }
  if (tool === CODE_RUN_TOOL_NAME) return { label: SCRIPT_LABEL }
  if (tool === DESCRIBE_TOOL_NAME) return { label: DESCRIBE_LABEL }
  const read = tool.startsWith(APPS_PREFIX) ? PACK_READS.get(tool.slice(APPS_PREFIX.length)) : undefined
  if (read !== undefined) return { ...read }
  if (tool.startsWith(MCP_PREFIX)) {
    const name = tool.slice(MCP_PREFIX.length)
    if (Object.hasOwn(MCP_LABELS, name)) return { label: MCP_LABELS[name]! }
  }
  const verbs = [[APPS_PREFIX, 'Looking at your'], [ACTIONS_PREFIX, 'Getting a change ready in']] as const
  for (const [prefix, verb] of verbs) {
    if (!tool.startsWith(prefix)) continue
    const app = connectorOf(tool.slice(prefix.length))
    if (app !== null) return { label: `${verb} ${CONNECTOR_NAMES.get(app)!}`, app }
  }
  return { label: GENERIC_LABEL }
}

export const stepLabel = (tool: string): string => stepOf(tool).label
