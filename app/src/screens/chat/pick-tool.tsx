// A pick card's tool: its logo (two for a lead that joins two tools), and whether a fix card for it reads Resume or Reconnect.
import type { PickCard } from '../../../shared/contract/picks'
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
export function PickLogo({ tool, details, className }: { tool: string; details: AgentData['tools']['details']; className?: string }) {
  const detail = Object.hasOwn(details, tool) ? details[tool] : undefined
  return detail ? <ToolTile k={tool} detail={detail} size="pick" className={className} /> : <LogoTile k={tool} size="pick" className={className} />
}

/** A card's logos: its tool's, then for a lead that joins two tools the second, tucked 7px under the first's edge on a card-coloured ring. */
export function PickLogos({ card, details }: { card: Pick<PickCard, 'tool' | 'also'>; details: AgentData['tools']['details'] }) {
  if (card.tool === null) return null
  return (
    <span aria-hidden="true" data-pick-logos className="flex flex-none">
      <PickLogo tool={card.tool} details={details} />
      {card.also !== undefined && <PickLogo tool={card.also} details={details} className="-ml-1.75 ring-2 ring-card" />}
    </span>
  )
}

/**
 * Whether a card's tool reads Resume: the fix card's tool as the ideas worked it out (a lost login wins over a pause, as
 * `vendorTools` says), any other tool by its state.
 */
export function pausedOf(deal: Deal, tool: string, state: ReturnType<typeof toolState>): boolean {
  const fix = deal.from === 'unreadable' ? deal.fix : null
  return fix !== null && fix.tool === tool ? fix.paused : state === 'paused'
}
