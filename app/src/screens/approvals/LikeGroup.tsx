// Like requests on one card: each listed with what sets it apart, and one answer for all of them. Every one is answered on its
// own, at the revision shown here, so one that changed or was answered elsewhere says so and stays while the rest go through.
// Any can be left out before the answer; it then waits for its own.
import { useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { agent } from '../../agent'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { cn } from '@/lib/utils'
import { Button, Icon } from '../../ui'
import type { Answer } from '../chat/ask-card'
import { answerable, kickerOf, refusalOf } from '../chat/ask-card'
import { ACTION_CARD } from '../chat/ask-look'
import { CardAnswers } from '../chat/CardAnswers'
import { CardLogo } from '../chat/card-logo'
import { ChangeSlot, focusChange } from '../chat/change-slot'
import { cardTitle, detailRows, plainLines } from '../chat/item-detail'
import { readAsks } from '../../shell/asks-count'
import { waitsOnViewer } from '../../state/waits'
import { likeTitle } from './rows'

type How = 'approve' | 'deny' | 'change'

export function LikeGroup({ cards, hints, onOpenChat, onUpdate, onAnswered }: {
  cards: readonly ActionCard[]; hints: boolean; onOpenChat: (chatId: string) => void
  onUpdate: (card: ActionCard) => void
  /** The cards the answer reached, the ones it was refused for (`gone`: of those, the ones no longer there), and the ones left out of it. */
  onAnswered: (r: { done: ActionCard[]; refused: string[]; gone: string[]; left: string[] }) => void
}) {
  const titleId = useId()
  const [out, setOut] = useState<ReadonlySet<string>>(new Set())
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({})
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<How | null>(null)
  const [change, setChange] = useState({ open: false, text: '' })
  // Set at once on a press (state lags a render), so a double click can't send twice.
  const pressing = useRef(false)
  const foot = useRef<HTMLDivElement>(null)
  const { tool } = cards[0]!
  const live = (c: ActionCard) => c.state === 'waiting' && waitsOnViewer(c) && !gone.has(c.id)
  const covered = cards.filter(c => live(c) && !out.has(c.id))
  const n = covered.length
  // Said once for all of them; what only one card says stays on its row.
  const shared = plainLines(cards[0]!).filter(l => cards.every(c => plainLines(c).includes(l)))

  const send = (how: How, note?: string) => {
    if (pressing.current || n === 0) return
    pressing.current = true
    setBusy(how)
    void Promise.all(covered.map(c => agent.answerAction(c.id, c.rev, how !== 'approve' ? 'deny' : c.kind === 'ask' ? 'once' : 'approve', undefined, note).then(
      card => ({ id: c.id, card, refused: null }),
      (e: unknown) => ({ id: c.id, card: null, refused: { ...refusalOf(e), gone: e instanceof AgentError && e.code === NOT_FOUND } }),
    ))).then(results => {
      const refused = results.flatMap(r => (r.refused ? [{ id: r.id, ...r.refused }] : []))
      const done = results.flatMap(r => (r.card ? [r.card] : []))
      setNotes(Object.fromEntries(refused.map(r => [r.id, r.text])))
      const lost = refused.filter(r => r.gone).map(r => r.id)
      setGone(g => new Set([...g, ...lost]))
      for (const r of refused) {
        if (r.current) onUpdate(r.current)
        else if (!r.gone) agent.action(r.id).then(onUpdate, (e: unknown) => console.warn('Inhouse: could not read the action again.', e))
      }
      if (refused.length === 0) setChange({ open: false, text: '' })
      void readAsks()
      const left = done.length > 0 ? cards.filter(c => live(c) && out.has(c.id)).map(c => c.id) : []
      onAnswered({ done, refused: refused.map(r => r.id), gone: lost, left })
    }).finally(() => { pressing.current = false; setBusy(null) })
  }

  const answers: Answer[] = [
    { kind: 'answer', choice: 'approve', label: n === 1 ? 'Approve' : `Approve all ${n}`, primary: true, key: 'approve' },
    { kind: 'change', label: 'Change something', primary: false, key: 'change' },
    { kind: 'answer', choice: 'deny', label: n === 1 ? 'No' : 'No to all', primary: false, key: 'deny' },
  ]
  const captions = {
    approve: `Covers the ${n} listed here. Any that arrive later wait for their own answer.`,
    change: `Say what should be different. You get ${n === 1 ? 'a new card' : 'new cards'} to approve.`, deny: 'Nothing goes out.',
  }
  return (
    <div role="group" aria-labelledby={titleId} data-like-group className={cn(ACTION_CARD, 'w-full')}>
      <div className="flex min-h-4.5 items-center gap-1.5 text-approval-meta text-muted-foreground">
        <CardLogo accountId={tool.accountId} />
        <span className="mr-1 font-medium text-foreground-2">{tool.label}</span>
        <span>{`${cards.length} like ${cards.length === 1 ? 'request' : 'requests'}`}</span>
      </div>
      <h3 id={titleId} tabIndex={-1} className="m-0 mt-3 text-approval-title leading-tight font-semibold tracking-approval-title text-balance wrap-anywhere outline-none">{likeTitle(cards)}</h3>
      <div aria-hidden="true" className="mt-3 h-px bg-divider" />
      {shared.length > 0 && <p className="m-0 mt-2.5 text-approval-row whitespace-pre-line text-foreground-2 wrap-anywhere">{shared.join('\n')}</p>}
      <ul className="m-0 mt-2 list-none p-0">
        {cards.map(c => {
          const title = cardTitle(c), off = out.has(c.id), on = live(c)
          const rows = c.detail ? detailRows(c.detail, c) : []
          // The title names a single order; for several, only the row can tell this request from the next.
          const several = rows.filter(r => r.ref).length > 1
          const facts = [...rows.flatMap(r => [several ? r.ref : '', r.main, r.sub, r.amount]), ...plainLines(c).filter(l => !shared.includes(l)), c.detail?.note].filter(Boolean).join(', ')
          return (
            <li key={c.id} data-like-card={c.id} className={cn('flex items-center gap-3 border-b border-divider py-2 text-approval-row text-foreground-2 last:border-b-0', (off || !on) && 'text-muted-foreground')}>
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block leading-body">{title}</span>
                {facts && <span className="mt-px block text-xs text-muted-foreground">{facts}</span>}
                {c.state === 'waiting' && c.lapsed && <span className="mt-px block text-xs text-warning-text">{c.lapsed}</span>}
                {off && on && <span className="mt-px block text-xs text-muted-foreground">Waits for its own answer</span>}
                {notes[c.id] && <span role="alert" className="mt-px block text-xs text-destructive-text">{notes[c.id]}</span>}
                {!answerable(c) && <span className="mt-px block text-xs text-muted-foreground">{kickerOf(c)}</span>}
              </span>
              {c.chatId && (
                <button type="button" onClick={() => onOpenChat(c.chatId!)} aria-label={`Open the task: ${title}`}
                  className="flex h-6 flex-none items-center gap-px rounded-approval-open pr-1 pl-2 text-sm font-medium text-foreground-2 transition-colors hover:bg-answer-tint">
                  Open<Icon name="chevron_right" size={14} />
                </button>
              )}
              {on && (
                <Button variant="link" size="sm" disabled={busy !== null} aria-label={`${off ? 'Put back' : 'Leave out'}: ${title}`} className="w-17 flex-none justify-end px-0 text-foreground-3"
                  onClick={() => setOut(s => { const next = new Set(s); if (!next.delete(c.id)) next.add(c.id); return next })}>
                  {off ? 'Put back' : 'Leave out'}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {n > 0 && (
        <div ref={foot}>
          {change.open ? (
            <ChangeSlot text={change.text} onText={text => setChange({ open: true, text })} busy={busy !== null} className="pt-4" onSend={note => send('change', note)}
              onCancel={() => { flushSync(() => setChange(c => ({ ...c, open: false }))); focusChange(foot.current) }} />
          ) : (
            <CardAnswers card={null} captions={captions} answers={answers} place="card" hints={hints} long busy={busy !== null} kept={false} pressed={busy}
              onPress={a => { if (a.key === 'change') setChange(c => ({ ...c, open: true })); else send(a.key === 'approve' ? 'approve' : 'deny') }} />
          )}
        </div>
      )}
    </div>
  )
}
