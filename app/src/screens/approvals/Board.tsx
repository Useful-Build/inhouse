// Approvals: every request that waits, two to a row where there's room and every card one height (CardFrame.tsx), with the
// agent's questions across the page above them. Most are answered in one press; one that moves money, reaches customers or can't
// be undone and has more to show than fits is approved in its panel. A phone keeps each card drawn in full. Each card is the one its task shows (AskCard, QuestionCard), a group of like requests, or the demo's draft. An
// answered card leaves the page and one line at the top says what came of it. The cards then close up, so for a moment none
// takes an answer: a double press never answers the one that moved under it.
import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useCtx, useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { Button, Icon, PageHeader } from '../../ui'
import { TAP } from '../../ui/fields'
import { LoadError } from '../../ui/retry'
import { ShowMore, useReveal } from '../../ui/show-more'
import { AskCard } from '../chat/AskCard'
import { groupSaid, nextUp, rowsOf, saidOf, SECTIONS, versionOf } from './rows'
import type { DraftRow, Row } from './rows'
import { LikeGroup } from './LikeGroup'
import { QuestionCard } from './QuestionCard'
import { answerWords } from './question-words'
import type { AgentAsksRead } from './use-agent-asks'
import { useBoardKeys } from './use-board-keys'

/** How long the cards take no answer once they moved: a double press lands inside it. */
const SETTLE_MS = 500
/** The page's column: the header's and the cards'. */
const COLUMN = 'mx-auto w-full max-w-300 px-(--app-pad-x)'

/** An answer given on this page. Its words are worked out as it's drawn, so a card going out says where it got to. */
type Said = { id: string } & ({ kind: 'card' } | { kind: 'group'; what: string; ids: string[]; refused: number } | { kind: 'text'; text: string } | { kind: 'draft' })

export interface Drafts { rows: readonly DraftRow[]; card: (id: string, hints: boolean) => ReactNode; said: (id: string) => string; note?: ReactNode }
const NO_DRAFTS: Drafts = { rows: [], card: () => null, said: () => '' }

export function Board({ asks, drafts = NO_DRAFTS, reading = false }: {
  asks: AgentAsksRead
  drafts?: Drafts
  /** The drafts are still being read. */
  reading?: boolean
}) {
  const openChat = useUi(s => s.openChat)
  const go = useUi(s => s.go)
  const phone = useUi(s => s.phone)
  const { data, agent: kept } = useCtx()
  /** A task's name when this page holds it, as the sidebar says it. */
  const taskName = (chat: string | null) => (chat === null ? undefined
    : Object.hasOwn(kept.chatTitles, chat) ? kept.chatTitles[chat] : data.chat.chats.find(c => c.id === chat)?.title)
  const id = useId()
  const board = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLElement>(null)
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [tried, setTried] = useState<ReadonlySet<string>>(new Set())
  const [said, setSaid] = useState<readonly Said[]>([])
  const [last, setLast] = useState<Said | null>(null)
  const { questions, settled, actions, whose, update, split, dropQuestion, settleQuestion, uncount } = asks
  // The request the person is on: the one last pressed or reached with the keyboard. Settled meanwhile, it stays to say how it went.
  const [at, setAt] = useState<string | null>(null)
  // Drawn once everything is read: whatever came later would push down the cards already there.
  const loading = asks.state === 'loading' || reading
  const rows = loading ? [] : rowsOf({ questions, settled, actions, drafts: drafts.rows, whose, at, answered, tried })
  const ids = rows.map(r => r.id)

  // The cards moved, or one was drawn anew: what a press lands on isn't what was read, so none takes one for a moment. But the
  // card someone is writing a change on: they go on writing, and that form stands where its answers were.
  const shown = rows.map(r => `${r.id}@${versionOf(r)}`).join(' ')
  const [drawn, setDrawn] = useState<{ shown: string; ids: readonly string[] }>({ shown: '', ids: [] })
  const [moved, setMoved] = useState<{ n: number; to: string | null; writing: string | null }>({ n: 0, to: null, writing: null })
  if (!loading && shown !== drawn.shown) {
    setDrawn({ shown, ids })
    // A draft's own toast says it (it holds the Undo), so no line does.
    const left = drawn.ids.filter(x => x.startsWith('draft:') && !ids.includes(x)).map((x): Said => ({ kind: 'draft', id: x }))
    if (left.length > 0) { setSaid(s => [...left, ...s]); setLast(null) }
    if (drawn.ids.length > 0) {
      const gone = at !== null && !ids.includes(at)
      const writing = document.activeElement?.matches('[data-approvals] :is(textarea, input)') === true
      setMoved(m => ({ n: m.n + 1, to: gone ? nextUp(drawn.ids, rows, at) : at, writing: writing && !gone ? at : null }))
      if (gone) setAt(null)
    }
  }

  // While they're held the keyboard waits on the page, then goes back to where it was, or to the next request if an answer
  // given with it took that one away. After a click it stays on the page: a card nobody sees chosen must not take a key.
  const [settledAt, setSettledAt] = useState(0)
  const held = settledAt !== moved.n
  const byKey = useRef(false)
  const back = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (moved.n === 0) return
    const on = document.activeElement
    if (moved.to !== null && (on === null || on === document.body || on === pane.current || on.closest('[hidden], [inert]'))) {
      back.current = on instanceof HTMLElement && on.closest('[inert]') && !on.closest('[hidden]') ? on
        : byKey.current ? [...board.current!.querySelectorAll<HTMLElement>('[data-request]')].find(r => r.dataset.request === moved.to) ?? null : null
      pane.current?.focus({ preventScroll: true })
      // The form went with the redraw: its card is held like the rest.
      setMoved(m => (m.writing === null ? m : { ...m, writing: null }))
    }
    const t = setTimeout(() => setSettledAt(moved.n), SETTLE_MS)
    return () => clearTimeout(t)
  }, [moved.n, moved.to])
  const hints = useBoardKeys(board, held)
  useEffect(() => {
    if (settledAt === 0 || document.activeElement !== pane.current) return
    // Someone on the keyboard is brought to it; a pointer's page stays where it is.
    back.current?.focus({ preventScroll: !hints })
    back.current = null
  }, [settledAt, hints])

  // Answered and then stopped, a card is said once.
  const tell = (s: Said) => { setLast(s); setSaid(all => [s, ...all.filter(x => x.kind !== 'card' || x.id !== s.id)]) }
  const wordsOf = (s: Said): string => {
    switch (s.kind) {
      case 'text': return s.text
      case 'draft': return drafts.said(s.id.slice('draft:'.length))
      case 'card': return saidOf(actions.find(a => a.id === s.id)!, whose(actions.find(a => a.id === s.id)!))
      case 'group': return groupSaid(s.what, actions.filter(a => s.ids.includes(a.id)), s.refused)
    }
  }

  // A card drawn or answered once stays mounted, out of sight, after it leaves: it reads itself until it settles, so one that comes back is
  // seen again, and "Always allow this tool" is still set.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set())
  const own = rows.filter(r => r.kind === 'action').map(r => r.id)
  if (own.some(x => !seen.has(x))) setSeen(new Set([...seen, ...own]))
  const away = actions.filter(a => (seen.has(a.id) || answered.has(a.id)) && !own.includes(a.id))

  const askCard = (a: Extract<Row, { kind: 'action' }>['card'], keys: boolean) => (
    <AskCard actionId={a.id} initial={a} whose={whose(a)} onOpenChat={openChat} onChange={update} hints={keys} framed={!phone} className="w-full"
      onRefused={() => setTried(t => new Set([...t, a.id]))}
      onAnswered={(next, by) => { update(next); setAnswered(m => new Map(m).set(next.id, by === 'resolve')); tell({ kind: 'card', id: next.id }) }} />
  )
  const cardOf = (r: Row, keys: boolean): ReactNode => {
    switch (r.kind) {
      case 'action': return askCard(r.card, keys)
      // A connect card goes on after its answer (it says what was connected), so it stays.
      case 'question': return (
        <QuestionCard question={r.question} wide={!phone} taskName={taskName(r.question.chatId)} settled={r.settled} onSettled={() => settleQuestion(r.question.id)} onRefused={() => setTried(t => new Set([...t, r.question.id]))} onOpenChat={openChat} quiet={r.question.connect === undefined} onAnswered={r.question.connect !== undefined ? undefined : q => {
          tell({ kind: 'text', id: q.id, text: `${q.question} You answered: ${answerWords(q) ?? ''}` })
          dropQuestion(q.id)
        }} />
      )
      case 'group': return (
        <LikeGroup cards={r.cards} hints={keys} framed={!phone} onOpenChat={openChat} onUpdate={update} onAnswered={({ done, refused, gone, left }) => {
          for (const c of done) update(c)
          const { key, what } = r.cards[0]!.like!
          if (done.length > 0) {
            setAnswered(m => new Map([...m, ...done.map(c => [c.id, false] as const)]))
            tell({ kind: 'group', id: r.id, what, ids: done.map(c => c.id), refused: refused.length })
          }
          if (refused.length > 0) setTried(t => new Set([...t, key, ...refused]))
          uncount(gone)
          split(left)
        }} />
      )
      case 'draft': return drafts.card(r.id.slice('draft:'.length), keys)
    }
  }

  const nothing = !loading && asks.state !== 'error' && drafts.note === undefined && rows.length === 0
  // The newest answer is already on the line under the title.
  const history = said.filter(s => s !== last && (s.kind !== 'draft' || !ids.includes(s.id)))
  const answeredList = useReveal<Said, HTMLElement>(history)
  return (
    <div ref={board} data-approvals className={cn('flex min-w-0 flex-col', !phone && 'min-h-0 flex-1')}>
      <div className={cn(COLUMN, 'flex-none pt-6')}>
        <PageHeader title="Approvals" actions={!phone && rows.length > 0 && <p className="m-0 text-sm text-muted-foreground">Up and Down to move, A to approve, N for no</p>} />
        <div role="status" data-said>
          {last && (
            <p className="m-0 mt-3 flex items-start gap-2 text-sm leading-body text-foreground-3">
              <Icon name="check_circle" size={17} className="flex-none" /><span className="min-w-0 flex-1 wrap-anywhere">{wordsOf(last)}</span>
            </p>
          )}
        </div>
      </div>
      {/* Its edges fade while there's more; a request the arrows reach stops clear of the fade. */}
      <section ref={pane} tabIndex={-1} aria-label="Requests" className={cn('mt-2 flex min-w-0 flex-1 flex-col outline-none', !phone && 'min-h-0 scroll-fade scroll-py-10 overflow-y-auto')}>
        {asks.state === 'error' && <div className={COLUMN}><LoadError what="what your Inhouse agent asked you" error={asks.error ?? 'unknown'} onRetry={asks.retry} /></div>}
        {/* Out of reach, not dimmed, for the moment a double press takes. One flat list, the cards out of sight too: a card that leaves or changes section is still the same card, with what it knows. */}
        <div className={cn(COLUMN, 'grid grid-cols-1 gap-4 pb-10 xl:grid-cols-2', !phone && 'items-start')}>
          {[...rows.flatMap((r, i) => {
            const section = SECTIONS.find(s => s.key === r.section)!
            return [
              i === 0 || rows[i - 1]!.section !== r.section
                ? <h2 key={`${id}-${section.key}`} data-section-title={section.key} className="col-span-full m-0 mt-5 -mb-1 text-sm font-medium text-muted-foreground first:mt-2">{section.title}</h2>
                : null,
              <div key={r.id} role="group" aria-label={r.title} tabIndex={-1} data-request={r.id} data-section={r.section} data-at={r.id === at || undefined}
                inert={(held && moved.writing !== r.id) || undefined}
                // A pointer's press counts once it's done: anything redrawn while it's down, like the keys on the answers, moves the button from under it.
                onFocusCapture={e => { if (e.target.matches(':focus-visible')) setAt(r.id) }}
                // A press from the keyboard, or by one of the page's keys, has no click count.
                onClickCapture={e => { byKey.current = e.detail === 0; setAt(r.id) }}
                // The ring stays after a click too: the keys answer this card, so the person sees which one it is.
                className={cn('min-w-0 rounded-3xl outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring',
                  phone ? '*:h-full' : 'data-at:outline-2 data-at:outline-offset-2 data-at:outline-solid data-at:outline-foreground', !phone && r.kind === 'question' && 'col-span-full')}>
                {cardOf(r, hints && r.id === at)}
              </div>,
            ]
          }), ...away.map(a => <div key={a.id} hidden>{askCard(a, false)}</div>)]}
          {loading && <Loading framed={!phone} />}
          {drafts.note}
        </div>
        {nothing && (
          <div className="my-auto flex flex-col items-center px-(--app-pad-x) pb-14">
            <div role="status" data-approvals-empty className="flex max-w-105 flex-col items-center text-center">
              <h2 className="m-0 text-xl font-semibold tracking-card">Nothing is waiting for you.</h2>
              <p className="m-0 mt-2 text-base leading-prose text-pretty text-foreground-3">When your Inhouse agent wants to change something, or needs an answer, it asks here first.</p>
              <Button variant="outline" size="lg" className={cn('mt-5', phone && TAP)} onClick={() => go('today')}>Back to Today</Button>
            </div>
            {history.length > 0 && (
              <section ref={answeredList.box} aria-labelledby={`${id}-said`} className="mt-9 w-full max-w-150">
                <h2 id={`${id}-said`} className="m-0 pb-1.5 text-sm font-medium text-muted-foreground">Answered</h2>
                <ul className="m-0 list-none p-0">
                  {answeredList.shown.map((s, i) => (
                    <li key={i} data-reveal tabIndex={-1} className="flex items-start gap-2.5 py-1.5 text-sm leading-body text-muted-foreground">
                      <Icon name="check" size={16} className="mt-0.25 flex-none" /><span className="min-w-0 flex-1 wrap-anywhere">{wordsOf(s)}</span>
                    </li>
                  ))}
                </ul>
                <ShowMore of={answeredList} />
              </section>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

/** Two cards' shapes while everything is read. */
function Loading({ framed }: { framed: boolean }) {
  return <>
    <p role="status" className="sr-only">Reading your tools</p>
    {[0, 1].map(i => (
      <div key={i} aria-hidden="true" className={cn('mt-4 flex min-h-56 flex-col gap-3 rounded-3xl bg-card px-5.5 pt-5 shadow-card', framed && 'min-h-approval-card')}>
        <Skeleton className="h-3 w-2/5 animate-none rounded-sm" />
        <Skeleton className="h-5 w-3/4 animate-none rounded-sm bg-fill-hover" />
        <Skeleton className="mt-2 h-3 w-3/5 animate-none rounded-sm" />
        <Skeleton className="h-3 w-1/2 animate-none rounded-sm" />
      </div>
    ))}
  </>
}
