// A message waiting above the composer: its words and what can be done with it.
import { useId } from 'react'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import type { QueuedMsg } from '../../state/store'
import { TAP } from '../../ui/fields'
import { Button, Icon, IconButton } from '../../ui'

/** A message's first words, to tell its buttons apart from the next message's. */
const firstWords = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length <= 40 ? t : t.slice(0, 40).replace(/\s+\S*$/, '') + '…'
}

/** What a reload took from the message: Send now sends its words alone. Null when it is whole. */
const lostText = (q: QueuedMsg): string | null => (!q.lostFiles && !q.lostQuote ? null
  : `${q.lostFiles && q.lostQuote ? "Its files and quote weren't" : q.lostFiles ? "Its files weren't" : "Its quote wasn't"} kept. Only the words will be sent.`)

/** A message typed while the answer streams: it waits above the composer. Send now stops the answer and sends it (H8).
 *  Paused, only Send now sends it (D). Edit waits while another is edited (F), all three while it is on its way to the agent. */
export function QueuedChip({ q, editing, onEdit, onSendNow, onRemove }: { q: QueuedMsg; editing: boolean; onEdit: (q: QueuedMsg) => void; onSendNow: (q: QueuedMsg) => void; onRemove: (q: QueuedMsg) => void }) {
  const phone = useUi(s => s.phone)
  const words = firstWords(q.text)
  const lost = lostText(q)
  const lostId = useId()
  return (
    <div data-queued data-paused={q.paused || undefined} className="flex min-w-0 items-center gap-1.5 rounded-2xl border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm shadow-float">
      <Icon name={q.paused ? 'pause' : 'schedule_send'} size={16} className="flex-none text-muted-foreground" />
      <span className="flex-none text-muted-foreground">{q.paused ? 'Paused' : 'Queued'}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="ellipsis text-foreground-2">{q.text}</span>
        {lost !== null && <span id={lostId} data-queued-lost className="text-xs text-muted-foreground">{lost}</span>}
      </span>
      <IconButton icon="edit" label={`Edit queued message: ${words}`} tip="Edit" size={17} box="icon-sm" disabled={editing || q.sending} onClick={() => onEdit(q)} className={cn('flex-none', phone && TAP)} />
      <Button data-queued-send variant="soft" size="sm" aria-label={`Send now: ${words}`} aria-describedby={lost === null ? undefined : lostId} disabled={q.sending} onClick={() => onSendNow(q)} className={cn('flex-none', phone && TAP)}>Send now</Button>
      <IconButton data-queued-remove icon="close" label={`Remove queued message: ${words}`} tip="Remove" size={17} box="icon-sm" disabled={q.sending} onClick={() => onRemove(q)} className={cn('flex-none', phone && TAP)} />
    </div>
  )
}
