// Which character a helper gets (HelperFace.tsx), from the tool it called. Apart from step-data.ts, which loads with Today:
// only the helper rows need it.
import type { AgentData } from '../../agent/types'
import { toolLogo, toolOfCall } from './step-data'

/** A helper's job, which picks its character's colour (HelperFace.tsx). `home` is the Inhouse helper. */
export type CrewKind = 'store' | 'money' | 'talk' | 'ship' | 'read' | 'web' | 'math' | 'home'

/** Which job a tool is: a connected tool by its logo, one of the agent's own by the raw call. */
const CREW: ReadonlyMap<string, CrewKind> = new Map(Object.entries({
  store: ['shopify'],
  money: ['stripe'],
  talk: ['klaviyo', 'gorgias', 'slack', 'gmail'],
  ship: ['shipbob', 'loopreturns'],
  read: ['notion', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'mcp__inhouse__library_search', 'mcp__inhouse__library_get', 'mcp__inhouse__history_search', 'mcp__inhouse__history_read'],
  web: ['WebSearch', 'WebFetch'],
  math: ['Bash', 'mcp__apps__code_run', 'triplewhale'],
}).flatMap(([kind, tools]) => tools.map(t => [t, kind as CrewKind] as const)))

/**
 * The helper for a raw call, never from its words: a tool with no row, or no tool, gets the Inhouse helper. A tool
 * connected by address counts as the vendor its address earned (`toolLogo`), never as the name a person gave it.
 */
export function crewOf(data: AgentData, call: string | undefined): CrewKind | undefined {
  if (call === undefined) return 'home'
  const own = CREW.get(call)
  if (own !== undefined) return own
  const key = toolOfCall(data, call)
  // A connected tool can't be told before the tools are read, and a guess would change colour under the person's eyes.
  if (key === null && call.startsWith('mcp__') && !call.startsWith('mcp__inhouse__') && data.resources.tools.status === 'loading') return undefined
  return CREW.get(toolLogo(data, key) ?? '') ?? 'home'
}
