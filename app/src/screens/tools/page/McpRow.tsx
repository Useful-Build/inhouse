// One tool connected by address in the Tools list: its tile, name, what it's for and its status by the same rule as
// its page. A tool that has worked sits under Connected and says what's wrong in amber; one still being set up sits under Being
// connected with a quiet tag.
import { Badge } from '@/components/ui/badge'
import type { ToolDetail } from '../../../agent/types'
import { Dot, Icon } from '../../../ui'
import { ToolMark } from './ToolMark'
import { isConnected, needsAttention, statusOf } from './view'
import type { Who } from './view'

const ROW = 'flex w-full items-center gap-3.5 rounded-xl p-3 text-left transition-colors hover:bg-card'

export function McpRow({ detail, connection, who, onOpen }: { detail: ToolDetail; connection: NonNullable<ToolDetail['connection']>; who: Who; onOpen: () => void }) {
  const status = statusOf(who, connection, detail.paused === true)
  const attention = needsAttention(connection)
  const worked = isConnected(connection.state)
  return (
    <button type="button" data-tool-row data-mcp-row={connection.id} onClick={onOpen} className={ROW}>
      <ToolMark name={detail.name} logo={connection.logo} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-md font-strong wrap-anywhere">{detail.name}</span>
          {/* The reader's own personal connection: no one else's runs use it, and no one else sees it here. */}
          {connection.personal === true && <Badge variant="muted" data-only-you>Only you</Badge>}
        </span>
        {detail.desc !== '' && <span className="block text-sm text-pretty text-muted-foreground">{detail.desc}</span>}
      </span>
      {worked
        ? <span className={`flex items-center gap-1.5 text-xs whitespace-nowrap ${attention ? 'text-warning-text' : 'text-muted-foreground'}`}><Dot className={attention ? 'bg-warning' : detail.paused ? 'bg-faint' : 'bg-foreground'} size={6} />{status}</span>
        : <Badge variant={attention ? 'warning' : 'muted'}>{status}</Badge>}
      <Icon name="chevron_right" size={18} className="text-faint" />
    </button>
  )
}
