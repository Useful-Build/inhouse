// One tool connected by address that works, or that a person paused, on the Connectors list: its tile, name and line, and
// how it stands by the same rule as its page. One that asks something of a person is a card under Needs you.
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import type { ToolDetail } from '../../../agent/types'
import { InUse, PluginCard } from '../../plugin-card'
import type { UpdateLine } from '../update-words'
import { ToolMark } from './ToolMark'
import { iconOf } from './icon-src'
import { needsAttention, noticeOf, statusOf } from './view'
import type { Who } from './view'

export const OnlyYou = () => <Badge variant="muted" data-only-you>Only you</Badge>

export function McpRow({ detail, connection, who, onOpen, checking = false, found = null }: {
  detail: ToolDetail; connection: NonNullable<ToolDetail['connection']>; who: Who; onOpen: () => void
  /** Check for updates is reading its list now; what it found, until the results are closed. */
  checking?: boolean
  found?: UpdateLine | null
}) {
  // A person's pause comes first: until it's resumed, nothing else about it matters.
  const paused = detail.paused === true
  const attention = !paused && needsAttention(connection)
  return (
    <PluginCard
      cardHooks={{ 'data-tool-row': true, 'data-mcp-row': connection.id }}
      tile={<ToolMark name={detail.name} logo={connection.logo} icon={iconOf(connection)} />}
      name={detail.name}
      /* The reader's own personal connection: no one else's runs use it, and no one else sees it here. */
      tag={connection.personal === true && <OnlyYou />}
      line={checking ? 'Checking its actions' : attention ? noticeOf(who, connection, detail.name)?.title : detail.desc}
      warn={attention && !checking}
      onOpen={onOpen}
      status={checking ? <Spinner aria-hidden="true" className="mx-1.5 text-muted-foreground" />
        : found !== null ? <CardStatus warn={found.warn}>{found.short}</CardStatus>
        : paused ? <CardStatus>Access paused</CardStatus>
        : attention ? <CardStatus warn>{statusOf(who, connection, false)}</CardStatus> : <InUse />}
    />
  )
}

/** How a tool stands, in a word or two at the end of its card. */
export function CardStatus({ warn, children }: { warn?: boolean; children: string }) {
  return <span data-row-status className={`flex-none text-xs whitespace-nowrap ${warn ? 'text-warning-text' : 'text-muted-foreground'}`}>{children}</span>
}
