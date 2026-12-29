// Which character a helper gets (HelperFace.tsx), from the tool it called. Apart from step-data.ts, which loads with Today:
// only the helper rows need it.
import type { AgentData } from '../../agent/types'
import { stepOf } from '../../../shared/step-label'
import { CREW_KEY, savedCrew } from './crew-key'
import { connectionOfCall, toolLogo, toolOfCall } from './step-data'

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
 * Before the tools are read, its colour is the one this tab last saw it earn (`keepCrew`), so a reload draws it at once.
 */
export function crewOf(data: AgentData, call: string | undefined): CrewKind | undefined {
  if (call === undefined) return 'home'
  const own = CREW.get(call)
  if (own !== undefined) return own
  // One of our own connectors says so in the call itself: a connection can't take its id, so no list of tools is needed.
  const app = stepOf(call).app
  if (app !== undefined) return CREW.get(app) ?? 'home'
  const id = connectionOfCall(call)
  // Not read yet, or not readable: the colour kept, else none while they load, as a guess would change under the person's eyes.
  if (id !== null && toolOfCall(data, call) === null && data.resources.tools.status !== 'ready') {
    return keptCrew(data).get(id) ?? (data.resources.tools.status === 'loading' ? undefined : 'home')
  }
  return CREW.get(toolLogo(data, toolOfCall(data, call)) ?? '') ?? 'home'
}

const KINDS: ReadonlySet<unknown> = new Set<CrewKind>(['store', 'money', 'talk', 'ship', 'read', 'web', 'math', 'home'])

/** The colours this member's connections had once the tools were read, by the id in their calls. This tab's alone: a reload keeps it. */
const keptCrew = (data: AgentData): Map<string, CrewKind> =>
  new Map(Object.entries(savedCrew(data.meta.currentUser.id)).filter((e): e is [string, CrewKind] => KINDS.has(e[1])))

/** Keeps the colours of the connections these calls went to, for the next reload. Nothing until the tools are read: only a colour that was right is kept. */
export function keepCrew(data: AgentData, calls: readonly (string | undefined)[]): void {
  if (data.resources.tools.status !== 'ready') return
  const now = calls.flatMap(call => {
    const id = call === undefined || stepOf(call).app !== undefined ? null : connectionOfCall(call)
    return id === null ? [] : [[id, crewOf(data, call)!] as const]
  })
  if (now.length === 0) return
  const kept = keptCrew(data)
  if (now.every(([id, kind]) => kept.get(id) === kind)) return
  try { sessionStorage.setItem(CREW_KEY, JSON.stringify({ member: data.meta.currentUser.id, kinds: Object.fromEntries([...kept, ...now]) })) }
  catch (e) { console.warn("Inhouse: could not keep the helpers' colours.", e) }
}
