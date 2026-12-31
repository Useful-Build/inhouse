// Results (#/results): what the agent found, what was approved, what went through and whether it held 7 days later, for a
// month or a week. A line that says the most pressing thing, four figures that open the records behind them, the fixes
// that didn't hold, and the money on real records. Everything is counted by the server (route 190); nothing here is an estimate.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../agent'
import { AgentError } from '../agent/types'
import type { AgentErrorCode } from '../agent/types'
import type { ResultsAnswer } from '../../shared/contract/results'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Display } from '../lib/format'
import { fmtCount, fmtDay, fmtMoney } from '../lib/format'
import { byName } from '../state/derive'
import { personLabel } from './routine-lines'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import { Button, EmptyState, Icon, IconButton, Page, PageHeader, SectionHeader, Segmented } from '../ui'
import { claimTrigger, keepForToast, restoreFocus } from '../ui/dialogs'
import { TAP } from '../ui/fields'
import { NO_MOTION } from '../ui/motion'
import { LoadError } from '../ui/retry'
import { Sheet, SheetContent, SheetTitle } from '../ui/sheet'
import { goRoutine } from './routine-route'
import { ShowMore, useReveal } from '../ui/show-more'
import { MONEY_WORDS, changeLine, figures, fixBadge, fixLine, foundLine, hasStep, headline, heldOf, moneyKey, monthOf, nothingRan, others, periodLabel, stepPeriod, weekOf } from './results/words'
import type { Figure, Proof } from './results/words'

/** One period's answer: undefined while it's read, the error's code when it couldn't be. */
function useResults(period: string) {
  const [got, setGot] = useState<{ key: string; answer: ResultsAnswer | AgentErrorCode }>()
  const [tries, setTries] = useState(0)
  const key = `${period}|${tries}`
  useEffect(() => {
    let live = true
    agent.results(period).then(answer => { if (live) setGot({ key, answer }) }, (e: unknown) => {
      console.warn('Inhouse: could not read Results.', e)
      if (live) setGot({ key, answer: e instanceof AgentError ? e.code : 'unknown' })
    })
    return () => { live = false }
  }, [period, key])
  return { answer: got?.key === key ? got.answer : undefined, retry: () => setTries(t => t + 1) }
}

/** One record: its title, a line under it, and what it opens when this person may open it. */
interface Row { key: string; title: string; lead?: { text: string; warn: boolean }; badge?: { text: string; warn: boolean }; line: string; amount?: string; open?: () => void }
type Run = { routineId: string; chatId: string } | undefined

function rowsOf(r: ResultsAnswer, proof: Proof, name: (id: string) => string, d: Display): { title: string; rows: Row[] } {
  const chat = (id: string | null) => (id === null ? undefined : () => useUi.getState().openChat(id))
  const report = (run: Run) => (run === undefined ? undefined : () => goRoutine(run.routineId, run.chatId))
  const n = (k: number) => fmtCount(k, d)
  // The amounts of what `money` names, or of everything the change moved.
  const change = (c: ResultsAnswer['changes']['rows'][number], money?: string): Row => {
    const amounts = c.money.filter(m => money === undefined || moneyKey(m) === money).flatMap(m => (m.total ? [fmtMoney(m.total, d, { cents: 'always' })] : []))
    return { key: c.id, title: c.what, line: changeLine(c, name(c.by), d), ...(amounts.length > 0 ? { amount: amounts.join(' and ') } : {}), open: chat(c.taskId) }
  }
  if (proof === 'found') return { title: `${n(r.found.length)} found`, rows: r.found.map(f => ({ key: f.id, title: f.title, line: foundLine(f, d), open: report(f.run) })) }
  if (proof === 'approved') return { title: `${n(r.changes.approved)} approved`, rows: r.changes.rows.map(c => change(c)) }
  if (proof === 'done') return { title: `${n(r.changes.done)} went through`, rows: r.changes.rows.filter(c => c.done > 0).map(c => change(c)) }
  if (proof === 'held') return { title: `${n(heldOf(r).length)} held`, rows: heldOf(r).map(f => fixRow(f, d)) }
  const sum = r.money.find(m => moneyKey({ what: m.what, currency: m.total.currency }) === proof.money)!
  return {
    title: `${n(sum.count)} ${MONEY_WORDS[sum.what][sum.count === 1 ? 'one' : 'many']}`,
    rows: r.changes.rows.filter(c => c.money.some(m => moneyKey(m) === proof.money)).map(c => change(c, proof.money)),
  }
}
/** A clickable row or cell that fills its card: the ring is drawn inside, so the card's edge doesn't cut it. */
const FRAMED_HOVER = 'transition-colors hover:bg-accent focus-visible:-outline-offset-2'

/** A fix opens its own task for the person who started it, else the check that says what became of it. */
function fixRow(f: ResultsAnswer['fixes'][number], d: Display): Row {
  const { state, line } = fixLine(f, d)
  const { taskId, run } = f
  return {
    key: f.id, title: f.title ?? f.name, lead: { text: state, warn: f.state === 'back' }, line,
    open: taskId !== null ? () => useUi.getState().openChat(taskId) : run === undefined ? undefined : () => goRoutine(run.routineId, run.chatId),
  }
}

/** A fix in the page's list: its state as a badge. "Can't tell" keeps its reason, since the badge can't say it and no sheet lists the fix. */
function listRow(f: ResultsAnswer['fixes'][number], d: Display): Row {
  const { lead: _lead, line, ...row } = fixRow(f, d)
  return { ...row, badge: fixBadge(f, d), line: f.state === 'unknown' ? line : `Fixed ${fmtDay(f.closedAt, d)}` }
}

/** `framed`: a row of a list in its own card, so its padding and hover fill reach the card's edges. */
function RecordRow({ row, framed }: { row: Row; framed?: boolean }) {
  const body = <>
    <span className="min-w-0 flex-1">
      <span className="block text-base font-medium wrap-anywhere">{row.title}</span>
      <span className="mt-0.5 block text-sm text-muted-foreground">
        {row.lead && <span className={cn(row.lead.warn && 'font-medium text-warning-text')}>{row.lead.text} </span>}{row.line}
      </span>
    </span>
    {row.amount && <span className="flex-none text-base font-medium tabular-nums">{row.amount}</span>}
    {row.badge && <Badge variant={row.badge.warn ? 'warning' : 'secondary'}>{row.badge.text}</Badge>}
  </>
  const look = cn('flex min-h-13 w-full items-center gap-3 py-2.5 text-left', framed && 'px-5 py-3')
  return (
    <li data-results-row data-reveal={row.open ? undefined : true} tabIndex={row.open ? undefined : -1} className="border-b border-divider last:border-b-0">
      {row.open
        ? <button type="button" data-reveal onClick={row.open} className={cn(look, 'group', framed ? FRAMED_HOVER : 'rounded-md')}>{body}<Icon name="chevron_right" size={17} className="flex-none text-muted-foreground transition-colors group-hover:text-foreground" /></button>
        : <div className={look}>{body}</div>}
    </li>
  )
}

/** The records behind one number. */
function ProofSheet({ title, rows, onClose }: { title: string; rows: Row[]; onClose: () => void }) {
  const phone = useUi(s => s.phone)
  const before = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const paged = useReveal<Row, HTMLDivElement>(rows)
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast} overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        onCloseAutoFocus={e => { e.preventDefault(); restoreFocus(before.current) }}
        data-surface="window" data-results-proof
        className={cn('gap-0 overflow-hidden bg-window-surface', NO_MOTION, phone ? 'inset-x-2.5 bottom-2.5 h-auto max-h-window-max w-auto rounded-2xl border shadow-menu' : 'w-activity-panel')}>
        <div className="flex flex-none items-center gap-3 pt-3.5 pr-3.5 pb-1.5 pl-6">
          <SheetTitle className="min-w-0 flex-1 text-xl font-semibold tracking-card">{title}</SheetTitle>
          <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={phone ? TAP : undefined} />
        </div>
        <div ref={paged.box} className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
          <ul className="m-0 list-none p-0">{paged.shown.map(r => <RecordRow key={r.key} row={r} />)}</ul>
          <ShowMore of={paged} />
        </div>
      </SheetContent>
    </Sheet>
  )
}

function ListCard({ title, count, className, children }: { title: string; count: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn('min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-card', className)}>
      <SectionHeader title={title} count={count} className="border-b border-divider px-5 py-3.5" />
      <ul className="m-0 list-none p-0">{children}</ul>
    </section>
  )
}

function FigureCell({ f, onProof }: { f: Figure; onProof: (p: Proof) => void }) {
  const body = <>
    <span className="flex w-full items-center justify-between gap-2 text-sm text-muted-foreground">
      {f.label}
      {f.proof && <Icon name="chevron_right" size={16} className="flex-none transition-colors group-hover:text-foreground" />}
    </span>
    <span className={cn('mt-2 block font-medium tracking-stat whitespace-nowrap tabular-nums', f.words ? 'text-xl' : 'text-3xl')}>{f.figure}</span>
    <span className={cn('mt-2 block text-xs text-muted-foreground', f.warn && 'font-medium text-warning-text')}>{f.note}</span>
  </>
  const look = 'flex h-full w-full flex-col items-start px-6 py-5 text-left'
  const { proof } = f
  return (
    <div data-results-figure={f.key} className="min-w-0 bg-card">
      {proof
        ? <button type="button" onClick={() => onProof(proof)} className={cn(look, 'group', FRAMED_HOVER)}>{body}</button>
        : <div className={look}>{body}</div>}
    </div>
  )
}

// The gap over the divider colour draws the hairlines, for four across and for two by two. Four across waits for a window
// wide enough that a two-digit "10 of 12" fits its cell beside the sidebar.
const STRIP = 'grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-divider shadow-card xl:grid-cols-4'

function Body({ r, me, d, onProof }: { r: ResultsAnswer; me: string; d: Display; onProof: (p: Proof) => void }) {
  const rest = others(r)
  const fixes = useReveal<ResultsAnswer['fixes'][number], HTMLDivElement>(rest)
  if (nothingRan(r)) return <div data-results-sentence className="mt-6"><EmptyState>{headline(r, d)}</EmptyState></div>
  const both = rest.length > 0 && r.money.length > 0
  return <>
    <p data-results-sentence className="m-0 mt-2 text-xl font-medium text-balance">{headline(r, d)}</p>
    <div data-results-figures className={cn('mt-6', STRIP)}>
      {figures(r, me, d).map(f => <FigureCell key={f.key} f={f} onProof={onProof} />)}
    </div>
    {(rest.length > 0 || r.money.length > 0) && (
      <div className="mt-6 grid items-start gap-4 md:grid-cols-5">
        {rest.length > 0 && (
          <div ref={fixes.box} className={cn('min-w-0', both ? 'md:col-span-3' : 'md:col-span-5')}>
            <ListCard title="Fixes to look at" count={fmtCount(rest.length, d)}>
              {fixes.shown.map(f => <RecordRow key={f.id} row={listRow(f, d)} framed />)}
            </ListCard>
            <ShowMore of={fixes} />
          </div>
        )}
        {r.money.length > 0 && (
          <ListCard title="Money on your records" count={fmtCount(r.money.length, d)} className={both ? 'md:col-span-2' : 'md:col-span-5'}>
            {r.money.map(m => {
              const words = MONEY_WORDS[m.what]
              const key = moneyKey({ what: m.what, currency: m.total.currency })
              return (
                <li key={key} className="border-b border-divider last:border-b-0">
                  <button type="button" onClick={() => onProof({ money: key })} className={cn('group flex w-full items-center gap-3 px-5 py-3 text-left', FRAMED_HOVER)}>
                    <span className="min-w-0 flex-1">
                      <span className="block text-base font-medium">{words.label}</span>
                      <span className="mt-0.5 block text-sm text-muted-foreground">{`${fmtCount(m.count, d)} ${m.count === 1 ? words.one : words.many}`}</span>
                    </span>
                    <span className="text-xl font-semibold tracking-stat tabular-nums">{fmtMoney(m.total, d, { cents: 'always' })}</span>
                    <Icon name="chevron_right" size={17} className="flex-none text-muted-foreground transition-colors group-hover:text-foreground" />
                  </button>
                </li>
              )
            })}
          </ListCard>
        )}
      </div>
    )}
  </>
}

/** The shape of the line and the strip, so nothing jumps when they arrive. */
function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading Results">
      <Skeleton className="mt-2 h-7 w-64" />
      <Skeleton className="mt-6 h-32 w-full rounded-2xl" />
    </div>
  )
}

export function Results() {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const picked = useUi(s => s.resultsPeriod)
  const { go, patch } = useUi.getState()
  const [now, d] = [nowOf(), display()]
  const period = picked ?? monthOf(now, d)
  const week = period.startsWith('week-')
  const { answer, retry } = useResults(period)
  // The first month stays known while another period is read, so the arrows don't flicker.
  const [firstMonth, setFirstMonth] = useState<string | null>(null)
  if (typeof answer === 'object' && answer.firstMonth !== firstMonth) setFirstMonth(answer.firstMonth)
  const [proof, setProof] = useState<{ period: string; of: Proof } | null>(null)
  const open = proof?.period === period && typeof answer === 'object' ? rowsOf(answer, proof.of, id => personLabel(byName(ctx.data, id)), d) : null
  const show = (next: string) => patch({ resultsPeriod: next })
  const arrow = (by: 1 | -1) => (
    <IconButton icon={by === 1 ? 'chevron_right' : 'chevron_left'} label={`${by === 1 ? 'Next' : 'Earlier'} ${week ? 'week' : 'month'}`} className={phone ? TAP : undefined}
      disabled={!hasStep(period, by, firstMonth, now, d)} onClick={() => show(stepPeriod(period, by))} />
  )
  return (
    <Page>
      <Button variant="ghost" size="sm" className={cn('-ml-2.5 gap-1 text-foreground-3', phone && TAP)} onClick={() => go('today')}><Icon name="chevron_left" size={16} />Today</Button>
      <PageHeader title="Results" className="mt-3" actions={<>
        <div className="flex items-center gap-0.5">
          {arrow(-1)}
          <span data-results-period aria-live="polite" className="px-1 text-base font-medium">{periodLabel(period, d)}</span>
          {arrow(1)}
        </div>
        <Segmented label="Show a month or a week" value={week ? 'week' : 'month'} options={[['month', 'Month'], ['week', 'Week']]}
          onChange={v => show(v === 'week' ? weekOf(now, d, 1) : monthOf(now, d))} />
      </>} />
      {answer === undefined ? <Loading />
        : typeof answer === 'string' ? <LoadError what="Results" error={answer} onRetry={retry} />
          : <Body r={answer} me={ctx.data.meta.currentUser.id} d={d} onProof={of => setProof({ period, of })} />}
      {open && <ProofSheet {...open} onClose={() => setProof(null)} />}
    </Page>
  )
}
