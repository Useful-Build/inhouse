// Approvals: a list of what waits on the left, the open request in full on the right. A click or Enter opens a request and
// nothing is ever answered from the list. An answer is told in one line over the next request, which opens by itself; a
// short pause keeps a double press from answering that one too. The right side is the same card the task shows (AskCard,
// QuestionCard), a group of like requests, or the demo's draft. On a phone the list and the request are two views.
import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { Button, Icon } from '../../ui'
import { TAP } from '../../ui/fields'
import { LoadError } from '../../ui/retry'
import { AskCard } from '../chat/AskCard'
import { CardLogo } from '../chat/card-logo'
import { groupSaid, nextOpen, rowsOf, saidOf, SECTIONS, versionOf } from './rows'
import type { DraftRow, Row } from './rows'
import { LikeGroup } from './LikeGroup'
import { QuestionCard } from './QuestionCard'
import { answerWords } from './question-words'
import type { AgentAsksRead } from './use-agent-asks'
import { useBoardKeys } from './use-board-keys'

/** How long a request that opened by itself takes no answer: a double press lands inside it. */
const SETTLE_MS = 500

/** An answer given on this page. Its words are worked out as it's drawn, so a card going out says where it got to. */
type Said = { id: string } & ({ kind: 'card' } | { kind: 'group'; what: string; ids: string[]; refused: number } | { kind: 'text'; text: string } | { kind: 'draft' })

export interface Drafts { rows: readonly DraftRow[]; card: (id: string, hints: boolean) => ReactNode; said: (id: string) => string; note?: ReactNode }
const NO_DRAFTS: Drafts = { rows: [], card: () => null, said: () => '' }

export function Board({ asks, header, drafts = NO_DRAFTS, reading = false }: {
  asks: AgentAsksRead
  /** The page's one header line. */
  header: ReactNode
  drafts?: Drafts
  /** The drafts are still being read. */
  reading?: boolean
}) {
  const openChat = useUi(s => s.openChat)
  const go = useUi(s => s.go)
  const phone = useUi(s => s.phone)
  const id = useId()
  const board = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLElement>(null)
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [tried, setTried] = useState<ReadonlySet<string>>(new Set())
  const [said, setSaid] = useState<readonly Said[]>([])
  const [last, setLast] = useState<Said | null>(null)
  const { questions, settled, actions, whose, update, split, dropQuestion, settleQuestion } = asks
  const [open, setOpen] = useState<string | null>(null)
  const rows = rowsOf({ questions, settled, actions, drafts: drafts.rows, whose, open, answered, tried })

  // The open request, and the list as last drawn: when the open one leaves it, the next one opens.
  const [order, setOrder] = useState<readonly string[]>([])
  const [moved, setMoved] = useState({ n: 0, hold: true })
  const ids = rows.map(r => r.id)
  if (ids.length !== order.length || ids.some((x, i) => x !== order[i])) {
    setOrder(ids)
    const left = order.filter(x => x.startsWith('draft:') && !ids.includes(x)).map((x): Said => ({ kind: 'draft', id: x }))
    // A draft's own toast says it (it holds the Undo), so no line does.
    if (left.length > 0) { setSaid(s => [...left, ...s]); setLast(null) }
    if (open !== null && !ids.includes(open)) { setOpen(nextOpen(order, rows, open)); setMoved(m => ({ n: m.n + 1, hold: true })) }
  }
  // Once everything is read, so the first request is the list's first.
  const loading = asks.state === 'loading' || reading
  if (open === null && !phone && !loading && ids.length > 0) setOpen(ids[0]!)
  const row = rows.find(r => r.id === open) ?? null

  // Opened once, a request stays drawn out of sight: what was typed, left out or refused on it is still there on the way back.
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set())
  if (row !== null && !visited.has(row.id)) setVisited(new Set([...visited, row.id]))
  // Drawn anew while it's open (a refusal, a change elsewhere): nothing answers it before it can be read either. Someone
  // writing what to change goes on writing: that form stands where the answers were.
  const version = row === null ? '' : versionOf(row)
  const [drawn, setDrawn] = useState({ id: open, version })
  if (drawn.id !== open || drawn.version !== version) {
    setDrawn({ id: open, version })
    if (drawn.id === open) setMoved(m => ({ n: m.n + 1, hold: !document.activeElement?.matches('[data-open-request] textarea') }))
  }

  // Moved on by an answer: the request takes no answer yet, and the keyboard stays on this side of the page.
  const [settledAt, setSettledAt] = useState(0)
  const held = moved.hold && settledAt !== moved.n
  useEffect(() => {
    if (moved.n === 0) return
    const at = document.activeElement
    if (at === null || at === document.body || at.closest('[hidden], [inert]')) {
      pane.current?.focus({ preventScroll: true })
      // The form went with the redraw: the next letter typed must not press an answer.
      setMoved(m => (m.hold ? m : { ...m, hold: true }))
    }
    const t = setTimeout(() => setSettledAt(moved.n), SETTLE_MS)
    return () => clearTimeout(t)
  }, [moved.n])
  const hints = useBoardKeys(board, held)

  // Opened on purpose: the keyboard goes to what it says.
  const [asked, setAsked] = useState(0)
  useEffect(() => { if (asked > 0) pane.current?.querySelector<HTMLElement>('[data-open-request] h3')?.focus() }, [asked])
  const openRow = (r: Row) => { setOpen(r.id); setLast(null); setAsked(n => n + 1) }

  const tell = (s: Said) => { setLast(s); setSaid(all => [s, ...all]) }
  const wordsOf = (s: Said): string => {
    switch (s.kind) {
      case 'text': return s.text
      case 'draft': return drafts.said(s.id.slice('draft:'.length))
      case 'card': return saidOf(actions.find(a => a.id === s.id)!, whose(actions.find(a => a.id === s.id)!))
      case 'group': return groupSaid(s.what, actions.filter(a => s.ids.includes(a.id)), s.refused)
    }
  }

  // A card answered here stays mounted, out of sight: it reads itself until it settles, so one that comes back is seen again.
  const mounted = actions.filter(a => a.id === row?.id || visited.has(a.id) || answered.has(a.id))
  const others = rows.filter(r => r.kind !== 'action' && (r.id === row?.id || visited.has(r.id)))
  const nothing = !loading && asks.state !== 'error' && drafts.note === undefined && rows.length === 0
  const history = said.filter(s => s.kind !== 'draft' || !ids.includes(s.id))
  const showList = !phone || row === null
  return (
    <div ref={board} data-approvals className={cn('flex min-w-0', !phone && 'min-h-0 flex-1')}>
      {showList && <div className={cn('flex min-w-0 flex-col', phone ? 'w-full' : 'w-72 flex-none border-r border-border xl:w-92')}>
        <div className="flex-none px-7 pt-7">{header}</div>
        {/* Its edges fade while there's more; a row the arrows reach stops clear of the fade. */}
        <div className="min-h-0 flex-1 scroll-fade scroll-py-10 overflow-y-auto px-4 pb-4 scrollbar-soft">
          {asks.state === 'error' && <LoadError what="what your Inhouse agent asked you" error={asks.error ?? 'unknown'} onRetry={asks.retry} />}
          {SECTIONS.map(s => {
            const own = rows.filter(r => r.section === s.key)
            return own.length > 0 && (
              <section key={s.key} aria-labelledby={`${id}-${s.key}`} data-section={s.key} className="mt-4">
                <h2 id={`${id}-${s.key}`} className="m-0 px-3 pb-1.5 text-sm font-medium text-muted-foreground">{s.title}</h2>
                <ul className="m-0 list-none p-0">
                  {own.map(r => <li key={r.id}><RequestRow row={r} open={r.id === row?.id} onOpen={() => openRow(r)} /></li>)}
                </ul>
              </section>
            )
          })}
          {loading && <Loading />}
          {drafts.note}
          {nothing && history.length > 0 && (
            <section aria-labelledby={`${id}-said`} className="mt-5">
              <h2 id={`${id}-said`} className="m-0 px-3 pb-1.5 text-sm font-medium text-muted-foreground">Answered</h2>
              <ul className="m-0 list-none p-0">
                {history.map((s, i) => (
                  <li key={i} className="flex items-start gap-2.5 px-3 py-1.5 text-sm leading-body text-muted-foreground">
                    <Icon name="check" size={16} className="mt-0.25 flex-none" /><span className="min-w-0 flex-1 wrap-anywhere">{wordsOf(s)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {!phone && rows.length > 0 && <p className="m-0 flex-none px-7 pt-2 pb-4.5 text-sm text-muted-foreground">Up and Down to move, Enter to open</p>}
      </div>}
      <section ref={pane} tabIndex={-1} aria-label={row === null ? 'Open request' : `Open request: ${row.title}`} className={cn('flex min-w-0 flex-1 flex-col items-center outline-none', phone ? 'px-4 py-4' : 'overflow-y-auto px-8 pt-21 pb-10 scrollbar-soft', phone && row === null && !nothing && 'hidden')}>
        {phone && row !== null && (
          <Button variant="ghost" className={cn('mb-3 -ml-2 self-start', TAP)} onClick={() => { setOpen(null); setLast(null) }}><Icon name="arrow_back" size={18} />All requests</Button>
        )}
        <div role="status" data-said className="w-full max-w-150">
          {last && (
            <p className="m-0 mb-3 flex items-start gap-2 px-5.5 text-sm leading-body text-foreground-3">
              <Icon name="check_circle" size={17} className="flex-none" /><span className="min-w-0 flex-1 wrap-anywhere">{wordsOf(last)}</span>
            </p>
          )}
        </div>
        {/* Out of reach, not dimmed, for the moment a double press takes. */}
        <div inert={held || undefined} className="w-full max-w-150">
          {mounted.map(a => (
            <div key={a.id} hidden={a.id !== row?.id} {...(a.id === row?.id ? { 'data-open-request': '' } : {})}>
              <AskCard actionId={a.id} initial={a} whose={whose(a)} onOpenChat={openChat} onChange={update} hints={hints} className="w-full"
                onRefused={() => setTried(t => new Set([...t, a.id]))}
                onAnswered={(next, by) => { update(next); setAnswered(m => new Map(m).set(next.id, by === 'resolve')); tell({ kind: 'card', id: next.id }) }} />
            </div>
          ))}
          {others.map(r => (
            <div key={r.id} hidden={r.id !== row?.id} {...(r.id === row?.id ? { 'data-open-request': '' } : {})}>
              {r.kind === 'question' && (
                // A connect card goes on after its answer (it says what was connected), so it stays.
                <QuestionCard question={r.question} settled={r.settled} onSettled={() => settleQuestion(r.question.id)} onOpenChat={openChat} quiet={r.question.connect === undefined} onAnswered={r.question.connect !== undefined ? undefined : q => {
                  tell({ kind: 'text', id: q.id, text: `${q.question} You answered: ${answerWords(q) ?? ''}` })
                  dropQuestion(q.id)
                }} />
              )}
              {r.kind === 'group' && (
                <LikeGroup cards={r.cards} hints={hints} onOpenChat={openChat} onUpdate={update} onAnswered={({ done, refused, left }) => {
                  for (const c of done) update(c)
                  const { key, what } = r.cards[0]!.like!
                  if (done.length > 0) {
                    setAnswered(m => new Map([...m, ...done.map(c => [c.id, false] as const)]))
                    tell({ kind: 'group', id: r.id, what, ids: done.map(c => c.id), refused: refused.length })
                  }
                  if (refused.length > 0) setTried(t => new Set([...t, key, ...refused]))
                  split(left)
                }} />
              )}
              {r.kind === 'draft' && drafts.card(r.id.slice('draft:'.length), hints)}
            </div>
          ))}
        </div>
        {nothing && (
          <div role="status" data-approvals-empty className="my-auto flex max-w-105 flex-col items-center py-14 text-center">
            <h2 className="m-0 text-xl font-semibold tracking-card">Nothing is waiting for you.</h2>
            <p className="m-0 mt-2 text-base leading-prose text-pretty text-foreground-3">When your Inhouse agent wants to change something, or needs an answer, it asks here first.</p>
            <Button variant="outline" size="lg" className={cn('mt-5', phone && TAP)} onClick={() => go('today')}>Back to Today</Button>
          </div>
        )}
      </section>
    </div>
  )
}

function RequestRow({ row, open, onOpen }: { row: Row; open: boolean; onOpen: () => void }) {
  const tool = row.kind === 'action' ? row.card.tool.accountId : row.kind === 'group' ? row.cards[0]!.tool.accountId : null
  return (
    <button type="button" data-request={row.id} aria-current={open || undefined} onClick={onOpen}
      className={cn('flex w-full items-start gap-2.5 rounded-xl px-3 py-2.25 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring', open ? 'bg-fill-hover' : 'hover:bg-side-hover')}>
      <span className="mt-0.5 flex size-4 flex-none items-center justify-center text-muted-foreground">
        {tool !== null ? <CardLogo accountId={tool} /> : <Icon name={row.kind === 'question' ? 'forum' : 'edit'} size={14} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-medium">{row.title}</span>
        <span className={cn('mt-0.5 block truncate text-sm', open ? 'text-foreground-3' : 'text-muted-foreground')}>{row.sub}</span>
      </span>
      {row.side && <span className={cn('flex-none tabular-nums', row.kind === 'group' ? 'text-sm text-foreground-3' : 'text-base font-medium')}>{row.side}</span>}
    </button>
  )
}

function Loading() {
  return (
    <div className="mt-6 flex flex-col gap-4 px-3">
      <p role="status" className="sr-only">Reading your tools</p>
      {[0, 1, 2].map(i => (
        <div key={i} aria-hidden="true" className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-3/5 animate-none rounded-sm bg-fill-hover" />
          <Skeleton className="h-2.5 w-2/5 animate-none rounded-sm" />
        </div>
      ))}
    </div>
  )
}
