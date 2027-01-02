// Usage: spend against the cap, daily bars, totals and breakdown.
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { agent, AgentError, demo } from '../agent'
import type { AgentErrorCode } from '../agent'
import { usageView } from '../lib/product-flow'
import { activeChannel, capStatus, monthLength, noCap, usageSummary } from '../state/derive'
import { calendarOf, fmtCapFill, fmtCount, fmtMonthKey, fmtShare, fmtSpentOfCap, fmtUsageMoney, majorOf } from '../lib/format'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import type { UsageTab } from '../state/store'
import { Avatar, CardGrid, EmptyState, InhouseMark, Page, PageHeader, Segmented } from '../ui'
import { TAP } from '../ui/fields'
import { Select } from '../ui/select-field'
import { LoadError } from '../ui/retry'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { cn } from '@/lib/utils'
import { ShowMore, useReveal } from '../ui/show-more'
import { personRows } from './usage-rows'

const TABS: [UsageTab, string][] = [['person', 'Person'], ['job', 'Job'], ['model', 'Model'], ['tool', 'Tool']]
// The product's ledger holds no spend per tool, so its Tool tab would always read "Nothing spent yet": the demo has it alone.
const SHOWN_TABS = TABS.filter(([t]) => t !== 'tool' || demo !== null)
const COL: Record<UsageTab, string> = { person: 'Person', job: 'Job', model: 'Model', tool: 'Tool read' }

/** A person's avatar on the Person tab; the agent's own row wears the agent's mark. */
function RowMark({ who }: { who: string }) {
  if (who.startsWith('Inhouse agent')) return <InhouseMark size={30} />
  return <Avatar who={who} size={30} fontSize={11} />
}

export function Usage() {
  const ctx = useCtx()
  const { usageMonths } = ctx.data
  // The months to pick from: the ones the server lists, an earlier one read when it's picked; the demo's come whole.
  const listed = ctx.data.usage.months
  const picked = useUi(s => s.usageMonth)
  const monthIdx = picked < (listed ?? usageMonths).length ? picked : 0
  const monthKey = monthIdx > 0 ? listed?.[monthIdx] : undefined
  const held = monthKey === undefined ? usageMonths[monthIdx] : usageMonths.find(m => m.monthKey === monthKey)
  // Not read yet: this month's numbers stand in for the arithmetic below, and the page shows none of them.
  const month = held ?? ctx.data.usage
  const missing = held === undefined ? monthKey : undefined
  const [failed, setFailed] = useState<Record<string, AgentErrorCode | undefined>>({})
  const readMonth = (key: string) => {
    setFailed(f => ({ ...f, [key]: undefined }))
    agent.loadUsageMonth(key).catch((e: unknown) => setFailed(f => ({ ...f, [key]: e instanceof AgentError ? e.code : 'unknown' })))
  }
  useEffect(() => { if (missing !== undefined) readMonth(missing) }, [missing])
  const thisMonth = monthIdx === 0
  // The cap and alert level saved in Settings (Monthly limit) apply to this month only. Finished months keep the ones
  // recorded for them. A cap never changes what was spent: only "reached" compares the two.
  const status = capStatus(ctx)
  const usage = thisMonth ? { ...month, cap: status.cap, alertAt: status.alertAt } : month
  // A month the server lists carries its own year; the demo's months are in the year the client's clock is in.
  const year = calendarOf(nowOf(), display()).year
  const monthLabels = listed?.map(fmtMonthKey) ?? usageMonths.map(m => `${m.month} ${year}`)
  const mon = usage.month.slice(0, 3)
  // At the cap: the server's live mark when it judged the cap this page shows (route 42); otherwise (the demo, or a
  // cap just changed in Settings and not read back yet) the page's own comparison of spend and cap. A finished month has
  // only the server's mark.
  const cap = thisMonth ? (month.capReached !== undefined && month.cap.minor === status.cap.minor ? month.capReached : status.reached) : month.capReached === true
  const tab = useUi(s => s.usageTab)
  const patch = useUi(s => s.patch)
  const phone = useUi(s => s.phone)
  // The daily bars are one tab stop: arrows move between days, Home and End jump to the ends.
  const [barAt, setBarAt] = useState(0)
  const bars = useRef<(HTMLDivElement | null)[]>([])

  const paged = useReveal(held === undefined ? [] : tab === 'person' ? personRows(month) : month.breakdown[tab], { resetKey: `${monthIdx}|${tab}` })
  const usageRes = ctx.data.resources.usage
  const view = usageView(demo !== null, usageRes)
  const headerDesc = 'What your Inhouse agent cost to run. AI and hosting are billed at cost, to your own accounts.'
  if (view === 'error') {
    return (
      <Page width="wide">
        <PageHeader title="Usage" description={headerDesc} />
        <LoadError what="usage" error={usageRes.error} onRetry={() => { void agent.retry('usage') }} />
      </Page>
    )
  }
  if (view === 'loading') {
    return (
      <Page width="wide">
        <PageHeader title="Usage" description={headerDesc} />
        <EmptyState className="mt-7" variant="inline">Loading usage.</EmptyState>
      </Page>
    )
  }

  // A picker with one month offers no choice: it shows from two months on.
  const picker = monthLabels.length > 1 && (
    <Select label="Month" value={monthLabels[monthIdx]} options={monthLabels} minWidth={0} className={cn('text-sm data-[size=default]:h-9', phone && TAP)}
      onChange={v => patch({ usageMonth: monthLabels.indexOf(v) })} />
  )
  if (missing !== undefined) {
    return (
      <Page width="wide">
        <PageHeader title="Usage" description={headerDesc} actions={picker} />
        {failed[missing]
          ? <LoadError what={`usage for ${monthLabels[monthIdx]}`} error={failed[missing]} onRetry={() => readMonth(missing)} />
          : <EmptyState className="mt-7" variant="inline">Loading usage.</EmptyState>}
      </Page>
    )
  }

  const d0 = display()
  const currency = usage.total.currency
  /** An amount here always shows its cents ("$182.43"). */
  const money = (major: number) => fmtUsageMoney(major, currency, d0)
  const count = (n: number) => fmtCount(n, d0)
  // The arithmetic below is on dollars; every amount is shown through `money`.
  const days = usage.daily.map(majorOf)
  const total = majorOf(usage.total)
  const maxD = days.length > 0 ? Math.max(...days) : 0
  // A day's bar as a share of the peak day. A month with nothing spent yet (day one) draws every bar flat.
  const barHeight = (v: number) => (maxD > 0 ? Math.round(v / maxD * 100) : 0) + '%'
  const dayLabel = (i: number) => `${mon} ${i + 1}`
  const bar = days.length > 0 ? Math.min(barAt, days.length - 1) : 0
  const barKey = (e: KeyboardEvent, i: number) => {
    const last = days.length - 1
    if (last < 0) return
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: last }[e.key]
    if (to === undefined) return
    e.preventDefault()
    const t = Math.max(0, Math.min(last, to))
    setBarAt(t)
    bars.current[t]?.focus()
  }
  const peakAt = maxD > 0 ? days.indexOf(maxD) + 1 : 0
  const unset = thisMonth && noCap(usage.cap)
  const pct = unset ? '0%' : fmtCapFill(total, majorOf(usage.cap), cap)
  const over = total > majorOf(usage.cap)
  const alerting = usage.cap.minor > 0 && usage.total.minor * 100 >= usage.cap.minor * usage.alertAt
  // The chart keeps the whole month's axis, so one day of data is one day wide; days still to come stay empty.
  const slots = days.length > 0 ? Math.max(days.length, monthLength(usage.monthKey)) : 0
  const ahead = Array.from({ length: slots - days.length }, (_, i) => i)
  const { hint, capNote } = usageSummary(usage, thisMonth, cap)
  // A channel counts only from its stage (Act) and once connected: before that, questions come from chats alone, so a
  // row shows its plain `sub`. Once one is, rows that name it show `subWithChannel` with the channel's name.
  const channel = activeChannel(ctx)
  const rows = paged.shown.map(r => (channel && r.subWithChannel ? { ...r, sub: r.subWithChannel.replaceAll('{channel}', channel.name) } : r))
  const stats: [string, string][] = [
    ['Tasks', count(usage.conversations)],
    ['Questions asked', count(usage.questionsAsked)],
    ['Jobs run', count(usage.jobsRun)],
    // No tasks yet (day one): nothing was spent on one.
    ['Cost per task', money(usage.conversations ? total / usage.conversations : 0)],
  ]
  const card = 'rounded-2xl border border-border bg-card'

  return (
    <Page width="wide">
      <PageHeader title="Usage" description={headerDesc} actions={picker} />

      <CardGrid size="lg" className="mt-7">
        <div className={`${card} px-6 py-5.5`}>
          <div className="text-sm text-muted-foreground">{thisMonth ? 'Spent this month' : `Spent in ${usage.month}`}</div>
          <div className="mt-1.5 text-display leading-figure font-semibold tracking-display tabular-nums">{money(total)}</div>
          <div className="mt-1.5 text-sm text-muted-foreground">{hint}</div>
          <div className="mt-5.5 flex justify-between gap-3 text-sm">
            <span className="font-strong whitespace-nowrap">Monthly limit</span>
            <span className="whitespace-nowrap text-muted-foreground">{unset ? 'No limit set' : fmtSpentOfCap(usage.total, usage.cap, d0)}</span>
          </div>
          <div role="progressbar" aria-label="Monthly limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={parseInt(pct)} aria-valuetext={unset ? 'No limit set' : undefined} className="mt-2 h-2 overflow-hidden rounded-full bg-fill">
            <i className={`block h-full rounded-full ${cap || over ? 'bg-destructive' : alerting ? 'bg-warning' : 'bg-chart-2'}`} style={{ width: pct }} />
          </div>
          <div className="mt-2 text-xs text-muted-foreground">{capNote}</div>
        </div>
        <div className={`${card} flex flex-col px-6 pt-5.5 pb-4`}>
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-base font-semibold">
            Daily cost<span className="text-sm font-normal text-muted-foreground">{maxD > 0 ? `Peak ${money(maxD)} on ${dayLabel(peakAt - 1)}` : 'Nothing spent yet'}</span>
          </div>
          {/* Each bar shows its day and cost in a tooltip, on hover or from the keyboard (one tab stop, then the arrow keys).
              A one-row grid, so each focusable day is a cell (a focusable image isn't a control). */}
          <div role="grid" aria-label="Daily cost" aria-readonly="true" className="mt-4 flex min-h-37.5 flex-1 border-b border-divider">
            <div role="row" className="flex flex-1 items-end gap-1.5">
            {days.map((v, i) => (
              <Tooltip key={i}>
                <TooltipTrigger asChild>
                  <div role="gridcell" ref={el => { bars.current[i] = el }} tabIndex={i === bar ? 0 : -1} onKeyDown={e => barKey(e, i)} onFocus={() => setBarAt(i)} aria-label={`${dayLabel(i)}: ${money(v)}`} data-usage-bar
                    // A $0 day (Nov 1, before the first tool was connected) keeps a tick on the baseline, so no slot reads as missing.
                    className={`min-h-bar-tick flex-1 rounded-t-bar rounded-b-xs ${thisMonth && i === days.length - 1 ? 'bg-chart-2' : 'bg-chart-4'}`} style={{ height: barHeight(v) }} />
                </TooltipTrigger>
                <TooltipContent>{`${dayLabel(i)}: ${money(v)}`}</TooltipContent>
              </Tooltip>
            ))}
            {ahead.map(i => <div key={`ahead-${i}`} aria-hidden className="flex-1" />)}
            </div>
          </div>
          {/* One slot per day of the month, so a label sits under its own day. */}
          {days.length > 0 && (
            <div data-usage-axis className="mt-2 flex h-5 gap-1.5 text-sm font-medium text-muted-foreground">
              {Array.from({ length: slots }, (_, i) => {
                const last = i === slots - 1
                const shown = i === 0 || last || i === 7
                return (
                  <span key={i} className="relative min-w-0 flex-1">
                    {shown && <span className={cn('absolute top-0 whitespace-nowrap', i === 0 ? 'left-0' : last ? 'right-0' : 'left-1/2 -translate-x-1/2')}>{dayLabel(i)}</span>}
                  </span>
                )
              })}
            </div>
          )}
        </div>
      </CardGrid>

      <div className="mt-7.5 grid grid-cols-usage-totals gap-5">
        {stats.map(([a, b]) => (
          <div key={a}>
            <div className="text-sm text-muted-foreground">{a}</div>
            <div className="mt-1 text-2xl font-medium tracking-stat tabular-nums">{b}</div>
          </div>
        ))}
      </div>

      <div className="mt-9 flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-xl font-semibold tracking-section">Breakdown</h2>
        <Segmented label="Break down by" value={tab} options={SHOWN_TABS} onChange={v => patch({ usageTab: v })} />
      </div>
      <div ref={paged.box}>
      {rows.length === 0 ? (
        <EmptyState className="mt-3">{ctx.data.status === 'loading' ? 'Still reading your tools. Costs show here once your Inhouse agent has worked.' : 'Nothing spent yet. Costs show here once your Inhouse agent starts working.'}</EmptyState>
      ) : phone ? (
        <div className="mt-3 border-t border-border">
          {rows.map((r, i) => {
            const cost = majorOf(r.spent)
            const share = fmtShare(cost, total)
            return (
              <div key={`${r.name}:${i}`} data-reveal tabIndex={-1} className="flex items-start gap-3 border-b border-border py-3 text-base tabular-nums" data-usage-row data-cost={cost.toFixed(2)} data-conv={r.conversations}>
                {tab === 'person' && <span className="inline-flex"><RowMark who={r.name} /></span>}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{r.name}</div>
                  <div className="text-xs text-muted-foreground">{r.sub}</div>
                  <div className="mt-2 flex items-center gap-2.5">
                    <span className="font-strong">{money(cost)}</span>
                    <span className="h-1.25 min-w-0 flex-1 overflow-hidden rounded-full bg-fill-hover">
                      <i className="block h-full bg-chart-2" style={{ width: share }} />
                    </span>
                    <span className="w-10 text-right">{share}<span className="sr-only"> of total</span></span>
                  </div>
                  <div className="mt-1 text-sm text-foreground-2">{count(r.conversations)} {r.conversations === 1 ? 'task' : 'tasks'}</div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
      <div className="mt-3 overflow-x-auto">
        <div className="min-w-140">
          <div className="flex border-b border-border pb-2 text-sm text-muted-foreground">
            <span className="flex-1">{COL[tab]}</span>
            <span className="w-27.5 text-right">Cost</span>
            <span className="w-40 text-right">Share</span>
            <span className="w-30 text-right">Tasks</span>
          </div>
          {rows.map((r, i) => {
            const cost = majorOf(r.spent)
            const share = fmtShare(cost, total)
            return (
              <div key={`${r.name}:${i}`} data-reveal tabIndex={-1} className="flex min-h-13.5 items-center border-b border-border text-base tabular-nums" data-usage-row data-cost={cost.toFixed(2)} data-conv={r.conversations}>
                {tab === 'person' && <span className="mr-3 inline-flex"><RowMark who={r.name} /></span>}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{r.name}</span>
                  <span className="text-xs text-muted-foreground">{r.sub}</span>
                </span>
                <span className="w-27.5 text-right font-strong">{money(cost)}</span>
                <span className="flex w-40 items-center justify-end gap-2.5">
                  <span className="h-1.25 w-17.5 overflow-hidden rounded-full bg-fill-hover">
                    <i className="block h-full bg-chart-2" style={{ width: share }} />
                  </span>
                  <span className="w-10 text-right">{share}</span>
                </span>
                <span className="w-30 text-right text-foreground-2">{count(r.conversations)}</span>
              </div>
            )
          })}
        </div>
      </div>
      )}
      <ShowMore of={paged} />
      </div>
    </Page>
  )
}
