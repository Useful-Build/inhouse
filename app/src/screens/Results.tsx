// Results (#/results): what the agent found, what was approved, what went through and whether it held 7 days later, for a
// month or a week. One sentence whose numbers open the records behind them, the fixes that didn't hold, and the money on
// real records. Everything is counted by the server (route 190); nothing here is an estimate.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../agent'
import { AgentError } from '../agent/types'
import type { AgentErrorCode } from '../agent/types'
import type { ResultsAnswer } from '../../shared/contract/results'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Display } from '../lib/format'
import { fmtCount, fmtMoney } from '../lib/format'
import { byName, firstName } from '../state/derive'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import { Button, Icon, IconButton, Page, Segmented } from '../ui'
import { claimTrigger, keepForToast, restoreFocus } from '../ui/dialogs'
import { TAP } from '../ui/fields'
import { NO_MOTION } from '../ui/motion'
import { LoadError } from '../ui/retry'
import { Sheet, SheetContent, SheetTitle } from '../ui/sheet'
import { goRoutine } from './routine-route'
import { MONEY_WORDS, changeLine, fixLine, foundLine, hasStep, heldOf, moneyKey, monthOf, others, periodLabel, sentence, stepPeriod, weekOf } from './results/words'
import type { Proof } from './results/words'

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
interface Row { key: string; title: string; lead?: { text: string; warn: boolean }; line: string; amount?: string; open?: () => void }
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
/** A fix opens its own task for the person who started it, else the check that says what became of it. */
function fixRow(f: ResultsAnswer['fixes'][number], d: Display): Row {
  const { state, line } = fixLine(f, d)
  const { taskId, run } = f
  return {
    key: f.id, title: f.title ?? f.name, lead: { text: state, warn: f.state === 'back' }, line,
    open: taskId !== null ? () => useUi.getState().openChat(taskId) : run === undefined ? undefined : () => goRoutine(run.routineId, run.chatId),
  }
}

function RecordRow({ row }: { row: Row }) {
  const body = <>
    <span className="min-w-0 flex-1">
      <span className="block text-base font-medium wrap-anywhere">{row.title}</span>
      <span className="mt-0.5 block text-sm text-muted-foreground">
        {row.lead && <span className={cn(row.lead.warn && 'font-medium text-warning-text')}>{row.lead.text} </span>}{row.line}
      </span>
    </span>
    {row.amount && <span className="flex-none text-base font-medium tabular-nums">{row.amount}</span>}
  </>
  const look = 'flex min-h-13 w-full items-center gap-3 py-2.5 text-left'
  return (
    <li data-results-row className="border-b border-divider last:border-b-0">
      {row.open
        ? <button type="button" onClick={row.open} className={cn(look, 'group rounded-md')}>{body}<Icon name="chevron_right" size={17} className="flex-none text-muted-foreground transition-colors group-hover:text-foreground" /></button>
        : <div className={look}>{body}</div>}
    </li>
  )
}

/** The records behind one number. */
function ProofSheet({ title, rows, onClose }: { title: string; rows: Row[]; onClose: () => void }) {
  const phone = useUi(s => s.phone)
  const before = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast} overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        onCloseAutoFocus={e => { e.preventDefault(); restoreFocus(before.current) }}
        data-surface="window" data-results-proof
        className={cn('gap-0 overflow-hidden rounded-2xl border bg-window-surface shadow-menu', NO_MOTION, phone ? 'inset-x-2.5 bottom-2.5 h-auto max-h-window-max w-auto' : 'inset-y-2.5 right-2.5 h-auto w-activity-panel sm:max-w-none')}>
        <div className="flex flex-none items-center gap-3 pt-3.5 pr-3.5 pb-1.5 pl-6">
          <SheetTitle className="min-w-0 flex-1 text-xl font-semibold tracking-card">{title}</SheetTitle>
          <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={phone ? TAP : undefined} />
        </div>
        <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-6 pb-5">{rows.map(r => <RecordRow key={r.key} row={r} />)}</ul>
      </SheetContent>
    </Sheet>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h2 className="m-0 border-b border-border pb-2.5 text-base font-semibold">{title}</h2>
      <ul className="m-0 list-none p-0">{children}</ul>
    </section>
  )
}

function Body({ r, me, d, onProof }: { r: ResultsAnswer; me: string; d: Display; onProof: (p: Proof) => void }) {
  const rest = others(r)
  return <>
    <p data-results-sentence className="m-0 mt-3 max-w-page-detail text-today-display leading-title font-medium tracking-today text-balance text-muted-foreground">
      {sentence(r, me, d).map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : (
        <button key={i} type="button" onClick={() => onProof(p.proof)}
          className="rounded-sm font-medium text-foreground underline decoration-border-strong decoration-2 underline-offset-6 transition-colors hover:decoration-current">{p.text}</button>
      )))}
    </p>
    {(rest.length > 0 || r.money.length > 0) && (
      <div className="mt-12 grid gap-x-16 gap-y-10 md:grid-cols-2">
        {rest.length > 0 && <Section title={heldOf(r).length > 0 ? 'The other fixes' : 'The fixes'}>{rest.map(f => <RecordRow key={f.id} row={fixRow(f, d)} />)}</Section>}
        {r.money.length > 0 && (
          <Section title="Money on your records">
            {r.money.map(m => {
              const words = MONEY_WORDS[m.what]
              const key = moneyKey({ what: m.what, currency: m.total.currency })
              return (
                <li key={key} className="border-b border-divider last:border-b-0">
                  <button type="button" onClick={() => onProof({ money: key })} className="group flex w-full items-center gap-3 rounded-md py-3.5 text-left">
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
          </Section>
        )}
      </div>
    )}
  </>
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
  const open = proof?.period === period && typeof answer === 'object' ? rowsOf(answer, proof.of, id => firstName(byName(ctx.data, id)), d) : null
  const show = (next: string) => patch({ resultsPeriod: next })
  const arrow = (by: 1 | -1) => (
    <IconButton icon={by === 1 ? 'chevron_right' : 'chevron_left'} label={`${by === 1 ? 'Next' : 'Earlier'} ${week ? 'week' : 'month'}`} className={phone ? TAP : undefined}
      disabled={!hasStep(period, by, firstMonth, now, d)} onClick={() => show(stepPeriod(period, by))} />
  )
  return (
    <Page>
      <Button variant="ghost" size="sm" className={cn('-ml-2.5 gap-1 text-foreground-3', phone && TAP)} onClick={() => go('today')}><Icon name="chevron_left" size={16} />Today</Button>
      <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="m-0 text-base font-medium text-muted-foreground">Results</h1>
        <div className="flex items-center gap-0.5">
          {arrow(-1)}
          <span data-results-period aria-live="polite" className="px-1 text-base font-medium">{periodLabel(period, d)}</span>
          {arrow(1)}
        </div>
        <Segmented label="Show a month or a week" value={week ? 'week' : 'month'} options={[['month', 'Month'], ['week', 'Week']]}
          onChange={v => show(v === 'week' ? weekOf(now, d, 1) : monthOf(now, d))} className="ml-auto" />
      </div>
      {answer === undefined ? <div aria-busy="true" aria-label="Loading Results" className="mt-4 flex max-w-page-detail flex-col gap-2.5"><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-3/5" /></div>
        : typeof answer === 'string' ? <LoadError what="Results" error={answer} onRetry={retry} />
          : <Body r={answer} me={ctx.data.meta.currentUser.id} d={d} onProof={of => setProof({ period, of })} />}
      {open && <ProofSheet {...open} onClose={() => setProof(null)} />}
    </Page>
  )
}
