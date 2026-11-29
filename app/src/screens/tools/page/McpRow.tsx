// One tool connected by address in the Tools list (Stage 1 M4-U2a): its tile, name, what it's for and its status by the same rule as
// its page. A tool that has worked sits under Connected and says what's wrong in amber; one still being set up sits under Being
// connected with a quiet tag, and an Admin sees "Waiting for you" on the one prepared for them.
import { Badge } from '@/components/ui/badge'
import type { ToolDetail } from '../../../agent/types'
import { Dot, Icon } from '../../../ui'
import { ToolMark } from './ToolMark'
import { isConnected, needsAttention, statusOf } from './view'
import type { Who } from './view'

const ROW = 'flex w-full items-center gap-3.5 rounded-xl p-3 text-left transition-colors hover:bg-card'

export function McpRow({ detail, connection, who, onOpen }: { detail: ToolDetail; connection: NonNullable<ToolDetail['connection']>; who: Who; onOpen: () => void }) {
  const status = statusOf(who, connection, detail.paused === true)
  const attention = needsAttention(who, connection)
  const worked = isConnected(connection.state)
  return (
    <button type="button" data-tool-row data-mcp-row={connection.id} onClick={onOpen} className={ROW}>
      <ToolMark name={detail.name} />
      <span className="min-w-0 flex-1">
        <span className="block text-md font-strong wrap-anywhere">{detail.name}</span>
        {detail.desc !== '' && <span className="block text-sm text-pretty text-muted-foreground">{detail.desc}</span>}
      </span>
      {worked
        ? <span className={`flex items-center gap-1.5 text-xs whitespace-nowrap ${attention ? 'text-warning-text' : 'text-muted-foreground'}`}><Dot className={attention ? 'bg-warning' : detail.paused ? 'bg-faint' : 'bg-foreground'} size={6} />{status}</span>
        : <Badge variant={attention ? 'warning' : 'muted'}>{status}</Badge>}
      <Icon name="chevron_right" size={18} className="text-faint" />
    </button>
  )
}
