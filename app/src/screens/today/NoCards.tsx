// Today with no finding cards, as it was before the redesign's scenes: the list that's loading or failed, day one's
// checklist, the quiet day's figures and the sample questions. The phone shows these under its greeting (decision 0031,
// phone frozen); on a computer the scenes stand in the page's middle (TodayScenes.tsx).
import { adminNames, askAdmins } from '@/lib/admins'
import type { ReactNode } from 'react'
import type { Instant } from '../../agent'
import type { TodaySummary } from '../../../shared/contract/today'
import { daysBefore, fmtCount, fmtMoney, majorOf, type Display } from '../../lib/format'
import { FIRST_DAY_LISTS } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import { FIGURE_QUESTIONS, type SampleSet } from '../../state/sample-questions'
import { STORE, stepsLeft, stepsLeftText, todaySamples, whenText, type SetupStep, type TodayKind } from '../../state/today'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, EmptyState, Icon, InhouseMark, LogoTile, SectionHeader } from '../../ui'
import { PromptBento, RoutineCard } from '../../ui/PromptBento'
import { ListGate } from '../../ui/list-state'
import { gateOf } from '../list-gate'
import { LIST_WORDS } from './lists'

const SKELETON_WIDTHS = ['w-39/50', 'w-16/25', 'w-43/50', 'w-7/10', 'w-29/50', 'w-41/50'] // 78, 64, 86, 70, 58 and 82%
export const COLUMN = 'mx-auto w-full max-w-today-column'

/** Day one with the checklist hidden: one line under the greeting brings it back. */
export function FinishSetup({ left, onShow }: { left: number; onShow: () => void }) {
  return (
    <button type="button" data-finish-setup onClick={onShow}
      className="mt-4 inline-flex h-7 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent">
      <span className="font-medium text-foreground-2">Finish setup</span><span aria-hidden="true">·</span><span>{stepsLeftText(left)}</span>
      <Icon name="chevron_right" size={16} />
    </button>
  )
}

/** The page under the greeting when there are no finding cards to show (`kind` is never `cards`). */
export function NoCardsContent({ kind, failing, steps, connects, setupHidden, onHide, summary, now, d }: {
  kind: Exclude<TodayKind, 'cards'>; failing: typeof FIRST_DAY_LISTS[number] | null; steps: SetupStep[]; connects: boolean; setupHidden: boolean; onHide: () => void; summary: TodaySummary | null
  now: number; d: Display
}) {
  const ctx = useCtx()
  const { ask, newChat } = useUi.getState()
  const samples = todaySamples(ctx, now, d)
  const aside = ctx.data.problems.length - ctx.data.problems.filter(p => !ctx.agent.setAside[p.id]).length

  if (kind === 'loading') return <Loading checking={ctx.data.status === 'loading'} />
  if (kind === 'error') {
    const list = failing ?? 'problems'
    return <div className={cn(COLUMN, 'mt-7')}><ListGate {...gateOf(ctx.data, list)} what={LIST_WORDS[list]} /></div>
  }
  const tryAsking = <TryAsking samples={samples} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
  if (kind === 'setup') {
    return <>
      {!setupHidden && <div className={cn(COLUMN, 'mt-7')}><Checklist steps={steps} connects={connects} onHide={onHide} /></div>}
      {tryAsking}
    </>
  }
  // The quiet day, or a check that didn't finish: the figures each beside the question that explains them, when the
  // agent has them; else the sample questions. Never an empty figure, a zero or an "unavailable" box.
  return <>
    {aside > 0 && <div className={cn(COLUMN, 'mt-7')}><EmptyState>Every card is set aside for today. Activity lists them, each with Undo.</EmptyState></div>}
    {summary
      ? <Figures summary={summary} samples={samples} now={now} d={d} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
      : tryAsking}
  </>
}

function TryAsking({ samples, onAsk, onRoutine }: { samples: SampleSet; onAsk: (q: string) => void; onRoutine: (t: string) => void }) {
  if (!samples.questions.length && !samples.routine) return null
  return (
    <div className={cn(COLUMN, 'mt-7')}>
      <SectionHeader title="Try asking" className="mb-3" />
      <PromptBento questions={samples.questions} routine={samples.routine} onAsk={onAsk} onRoutine={onRoutine} />
    </div>
  )
}

function Loading({ checking }: { checking: boolean }) {
  const readDone = useCtx().data.tools
  return (
    <div className={cn(COLUMN, 'mt-7')}>
      {/* The demo's Loading scenario is the morning check itself; in the product the lists are only being read (U-03). */}
      {checking
        ? <SectionHeader icon={<InhouseMark size={16} />} title="Reading your tools" count={`${readDone.readDone} of ${readDone.connected.length} done`} className="mb-3" />
        : <p role="status" data-list-loading className="sr-only">Loading</p>}
      <div aria-hidden="true" className="flex flex-col gap-3">
        {SKELETON_WIDTHS.map(w => (
          <div key={w} className="box-border flex min-h-38.75 flex-col gap-2.5 rounded-2xl border border-border bg-card pt-3.5 pr-3.5 pb-3 pl-4.5">
            <Skeleton className="h-2.5 w-18 animate-none rounded-sm" />
            <Skeleton className={`h-3.5 animate-none rounded-sm bg-fill-hover ${w}`} />
            <Skeleton className="h-2.5 w-31/50 animate-none rounded-sm" />
            <div className="flex-1" />
            <Skeleton className="h-4.5 w-21 animate-none rounded-sm bg-fill-hover" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Day one: connect the store, its first check, and (for an admin) the team. Hide setup tucks it under the greeting. */
export function Checklist({ steps, connects, onHide }: { steps: SetupStep[]; connects: boolean; onHide: () => void }) {
  const ctx = useCtx()
  const { openSettings, openTool } = useUi.getState()
  const current = steps.find(s => s.state !== 'done')?.key
  const storeName = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
  // Whoever may connect tools does it on the store's Tools page; anyone else is told who can.
  const action = (s: SetupStep): ReactNode => {
    if (s.key === 'store' && s.state === 'todo') return connects ? <Button onClick={() => openTool(STORE)}>Connect {storeName}</Button> : null
    if (s.key === 'team' && s.state === 'todo') return <Button variant="outline" onClick={() => openSettings('team-members')}>Invite people</Button>
    return s.note && <span className="text-sm whitespace-nowrap text-muted-foreground">{s.note}</span>
  }
  return (
    <section data-setup aria-label="Setup" className="rounded-2xl border border-border bg-card px-4.5 pb-1 shadow-card">
      <div className="flex h-11 items-center justify-between border-b border-divider">
        <span className="text-sm text-muted-foreground">{stepsLeftText(stepsLeft(steps))}</span>
        <button type="button" data-hide-setup onClick={onHide}
          className="-mr-1.5 flex h-7 items-center rounded-md px-1.5 text-sm text-foreground-3 transition-colors hover:bg-accent hover:text-foreground">Hide setup</button>
      </div>
      <ol className="m-0 list-none p-0">
        {steps.map((s, i) => (
          <li key={s.key} data-setup-step={s.key} data-state={s.state} className={cn('flex min-h-17 items-center gap-3.5 py-3', i > 0 && 'border-t border-divider')}>
            <span aria-hidden="true" className={cn('flex size-7 flex-none items-center justify-center rounded-full text-sm font-strong tabular-nums',
              s.state === 'done' ? 'bg-brand-tint text-brand-text' : s.key === current ? 'bg-primary text-primary-foreground' : 'border border-input text-foreground-3')}>
              {s.state === 'done' ? <Icon name="check" size={16} /> : i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn('flex items-center gap-2 text-base font-medium', s.key === current ? 'text-foreground' : s.state === 'done' ? 'text-muted-foreground' : 'text-foreground-2')}>
                {s.title}
                {s.state === 'done' && <span className="sr-only">(done)</span>}
                {s.optional && <span className="inline-flex h-5 items-center rounded-full border border-input px-1.75 text-2xs font-strong text-muted-foreground">Optional</span>}
              </span>
              <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{s.text}</span>
              {s.key === 'store' && s.state === 'todo' && !connects && <span data-setup-note className="mt-0.5 block text-sm text-foreground-2">{askAdmins(adminNames(ctx.data.people.members), `connect ${storeName}`)}</span>}
            </span>
            {action(s)}
          </li>
        ))}
      </ol>
    </section>
  )
}

const pct = (n: number) => `${(Math.abs(n) * 100).toFixed(1)}%`

/**
 * The quiet day's figures (option B): each beside the question that explains it, from the last full check. A figure
 * the agent doesn't have is left out, never shown as zero. Then the routine.
 */
function Figures({ summary, samples, now, d, onAsk, onRoutine }: {
  summary: TodaySummary; samples: SampleSet; now: number; d: Display; onAsk: (q: string) => void; onRoutine: (t: string) => void
}) {
  const ctx = useCtx()
  const storeName = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
  const rows: { key: string; label: string; value: string; sub: ReactNode; question: string }[] = []
  if (summary.sales) {
    const { total, previous } = summary.sales
    const change = previous && majorOf(previous) > 0 ? (majorOf(total) - majorOf(previous)) / majorOf(previous) : null
    rows.push({
      key: 'sales', label: 'Sales, last 7 days', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.sales,
      sub: change !== null && (
        <span className="flex items-center gap-1">
          <span className={cn('flex items-center gap-0.5 font-medium', change >= 0 ? 'text-success-text' : 'text-warning-text')}>
            <Icon name={change >= 0 ? 'arrow_upward' : 'arrow_downward'} size={14} /><span className="sr-only">{change >= 0 ? 'Up' : 'Down'}</span>{pct(change)}
          </span>
          <span>on the 7 days before</span>
        </span>
      ),
    })
  }
  if (summary.waiting) {
    const { count, oldestPaidAt } = summary.waiting
    rows.push({ key: 'waiting', label: 'Orders waiting to ship', value: fmtCount(count, d), question: FIGURE_QUESTIONS.waiting, sub: oldestPaidAt && oldestPaid(oldestPaidAt, now, d) })
  }
  if (summary.refunds) {
    const { total, shareOfSales } = summary.refunds
    rows.push({ key: 'refunds', label: 'Refunds, last 7 days', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.refunds, sub: shareOfSales !== null && `${pct(shareOfSales)} of sales` })
  }
  // Nothing to show: the sample questions instead, never an empty card.
  if (rows.length === 0) return <TryAsking samples={samples} onAsk={onAsk} onRoutine={onRoutine} />
  return (
    <div data-figures className={cn(COLUMN, 'mt-7')}>
      <SectionHeader icon={<LogoTile k={STORE} size="sm" />} title={storeName} className="mb-3"
        actions={<span data-as-of className={cn('text-sm', daysBefore(summary.asOf, now, d) >= 1 ? 'text-warning-text' : 'text-muted-foreground')}>As of {whenText(summary.asOf, now, d)}</span>} />
      <div className="rounded-2xl border border-border bg-card shadow-card">
        {rows.map((r, i) => (
          <div key={r.key} data-figure={r.key} className={cn('flex flex-col items-stretch sm:flex-row', i > 0 && 'border-t border-divider')}>
            <div className="flex flex-none flex-col justify-center py-4.5 pr-4 pl-5 sm:w-59">
              <span className="text-sm text-foreground-3">{r.label}</span>
              <span data-figure-value className="mt-2.5 text-2xl leading-none font-semibold tracking-stat tabular-nums">{r.value}</span>
              {r.sub && <span className="mt-2.5 text-sm text-muted-foreground">{r.sub}</span>}
            </div>
            <button type="button" onClick={() => onAsk(r.question)}
              className="mx-2 mb-2 flex min-w-0 flex-1 items-center gap-3 rounded-xl bg-muted px-4 py-3 text-left transition-colors hover:bg-fill-hover sm:my-2 sm:ml-0">
              <span className="min-w-0 flex-1 text-base leading-card font-medium tracking-card text-pretty text-foreground">{r.question}</span>
              <Icon name="arrow_forward" size={16} className="text-muted-foreground" />
            </button>
          </div>
        ))}
      </div>
      {samples.routine && <div className="mt-2.5"><RoutineCard text={samples.routine} onOpen={onRoutine} /></div>}
    </div>
  )
}

const oldestPaid = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days <= 0 ? 'Oldest paid today' : days === 1 ? 'Oldest paid yesterday' : `Oldest paid ${days} days ago`
}

