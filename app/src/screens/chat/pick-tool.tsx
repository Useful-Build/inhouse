// A pick card's tool: its logo, and whether a fix card for it reads Resume or Reconnect.
import type { AgentData } from '../../agent/types'
import { ToolTile } from '../../components/ToolTile'
import type { toolState } from '../../state/derive'
import type { Deal } from '../../state/new-task-ideas'
import { LogoTile } from '../../ui'

/**
 * A tool the agent lists (a fix card's tool, keyed `mcp:<slug>` when it's connected by address) draws as the Tools page
 * does: its vendor logo, its own icon or its initials, since no logo file is named by that key. A vendor key no tool lists
 * (a lead's tool, a tool to connect) is a logo file of its own.
 */
export function PickLogo({ tool, details }: { tool: string; details: AgentData['tools']['details'] }) {
  const detail = Object.hasOwn(details, tool) ? details[tool] : undefined
  return detail ? <ToolTile k={tool} detail={detail} size="pick" /> : <LogoTile k={tool} size="pick" />
}

/**
 * Whether a card's tool reads Resume: the fix card's tool as the ideas worked it out (a lost login wins over a pause, as
 * `vendorTools` says), any other tool by its state.
 */
export function pausedOf(deal: Deal, tool: string, state: ReturnType<typeof toolState>): boolean {
  const fix = deal.from === 'unreadable' ? deal.fix : null
  return fix !== null && fix.tool === tool ? fix.paused : state === 'paused'
}
