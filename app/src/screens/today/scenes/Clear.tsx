// A clear day: the store check found nothing. Left, its receipt by tool: how many checks passed, each one a click away,
// after a row for any tool it couldn't read. Right, the store's figures from that check (a tap puts the question behind
// one in the composer) and "Worth a look": what the check read as close to a line, never urgent.
import { useId, useState, type ReactNode } from 'react'
import type { PickCard } from '../../../../shared/contract/picks'
import type { TodaySummary } from '../../../../shared/contract/today'
import type { Instant } from '../../../agent/types'
import { daysBefore, fmtCount, fmtMoney, majorOf, type Display } from '../../../lib/format'
import { FIGURE_QUESTIONS } from '../../../state/sample-questions'
import { whenText } from '../../../state/today'
import type { ToolNotice } from '../../../state/today-day'
import { leadLine, salesChange, type ReceiptGroup, type ReceiptRow } from '../../../state/today-scene'
import { saidPlainly } from '../../../state/new-task-sets'
import { Icon, LogoTile } from '../../../ui'
import { cn } from '@/lib/utils'
import { AskRow, Lead, SceneTitle, Slab, Tag } from './parts'

const pct = (n: number) => `${(Math.abs(n) * 100).toFixed(1)}%`

const oldestPaid = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  // Short enough for the figure's 3-column tile.
  return days <= 0 ? 'Oldest paid today' : days === 1 ? 'Oldest paid yesterday' : `Oldest ${days} days ago`
}

/**
 * One receipt row's right side: its figure, or where it stands when it has none. The clear day shows no card, so a kind
 * the run found was set aside since (today's go to All handled, an earlier day's stay handled).
 */
const standing = (r: ReceiptRow): string => r.leftOut ? 'Left out by your rule' : r.note ?? (r.state === 'clear' ? 'None' : r.state === 'found' ? 'Handled' : 'Not read')

export function Clear({ groups, title, took, notices, off, onFix, next, nextWhen, summary, leads, onAsk, now, d }: {
  /** The receipt by tool; null with no recent run to show. */
  groups: (ReceiptGroup & { name: string })[] | null
  /** "The 2:00 PM check". */
  title: string
  /** "Took 3 min", when the run says how long it took. */
  took: string | null
  /** The tools it couldn't read, first in the card. */
  notices: ToolNotice[]
  /** The connected tools an Admin switched off for this check: each a row of the receipt, with nothing to open. */
  off: { tool: string; name: string }[]
  onFix: (fix: NonNullable<ToolNotice['fix']>) => void
  /** When the next check runs ("Tomorrow at 6:00 AM"), for a day with no recent run to show. */
  next: string | null
  /** The same in a sentence (today.ts `nextText`): "tomorrow at 6:00 AM", "Mon, Dec 21 at 6:00 AM". */
  nextWhen: string | null
  summary: TodaySummary | null; leads: PickCard[]; onAsk: (question: string) => void
  now: number; d: Display
}) {
  const figures = summary ? figuresOf(summary, now, d) : []
  const tapNote = useId()
  const right = figures.length > 0 || leads.length > 0
  const sales = summary?.sales?.previous ? salesChange(majorOf(summary.sales.total), majorOf(summary.sales.previous)) : null
  // A check that listed nothing has no receipt to show (never "I ran 0 checks").
  const rows = groups && groups.length > 0 ? groups : null
  const checks = rows?.reduce((n, g) => n + g.read, 0) ?? 0
  const leftOut = rows?.some(g => g.rows.some(r => r.leftOut)) ?? false
  // The first tool starts open.
  const [open, setOpen] = useState<Readonly<Record<string, boolean>>>({})
  return (
    // Two columns from the board's width down to a narrow window; one under it, so the figures never squeeze.
    <div className={cn('grid items-start gap-5', right ? 'grid-cols-1 @3xl:grid-cols-scene-clear' : 'mx-auto max-w-160')}>
      <Slab label="What I checked" data-scene-card="clear" className="px-6 pt-5.5 pb-4.5">
        {groups === null ? (
          // No run in the window Today shows: nothing was checked, so no count and no all clear; when the next one runs.
          <>
            <div className="flex items-center gap-3">
              <Tag tone="neutral">NEXT CHECK</Tag>
              <span className="flex-1 text-sm font-medium text-foreground-3">{next ?? 'The morning check'}</span>
            </div>
            <SceneTitle className="mt-3.5">No recent check to show.</SceneTitle>
            <Lead className="mt-1.5">{nextWhen ? `The next check runs ${nextWhen}. ` : ''}I read orders, stock and refunds, then list what needs you.</Lead>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3">
              {leftOut ? <Tag tone="neutral">CHECKED</Tag> : <Tag tone="success">ALL CLEAR</Tag>}
              <span className="flex-1 text-sm font-medium text-foreground-3">{title}</span>
              {took && <span data-took className="text-note text-muted-foreground tabular-nums">{took}</span>}
            </div>
            <SceneTitle className="mt-3.5">{rows ? `I ran ${checks} ${checks === 1 ? 'check' : 'checks'} across ${rows.length} ${rows.length === 1 ? 'tool' : 'tools'}. ${leftOut ? 'Nothing outside your rules needs you.' : 'None need you.'}` : leftOut ? 'Nothing outside your rules needs you.' : 'Nothing in your store needs you.'}</SceneTitle>
            <Lead className="mt-1.5">Read only, nothing was changed.{rows && ' Open a tool to see each check.'}</Lead>
          </>
        )}
        {notices.length > 0 && <div className="mt-3 flex flex-col gap-1.5">{notices.map(n => <SkippedRow key={n.text} notice={n} onFix={onFix} />)}</div>}
        {rows && (
          <div className="mt-2">
            {rows.map((g, i) => {
              const on = open[g.tool] ?? i === 0
              const missed = g.read < g.rows.length
              return (
                <div key={g.tool} data-receipt-tool={g.tool}>
                  <button type="button" aria-expanded={on} onClick={() => setOpen({ ...open, [g.tool]: !on })}
                    className="flex min-h-11 w-full items-center gap-3 border-b border-border text-left transition-colors hover:bg-accent">
                    <LogoTile k={g.tool} size="row" />
                    <span className="min-w-0 flex-1 text-base font-medium">{g.name}</span>
                    <span className="flex-none text-note text-muted-foreground">{g.summary}</span>
                    <span aria-hidden="true" className={cn('grid size-5 flex-none place-items-center rounded-full', missed ? 'bg-warning-tint' : 'bg-success-tint text-success')}>
                      {missed ? <span className="size-1.5 rounded-full bg-warning" /> : <Icon name="check" size={11} weight={700} />}
                    </span>
                    <Icon name="chevron_right" size={14} className={cn('flex-none text-muted-foreground transition-transform duration-200 motion-reduce:transition-none', on && 'rotate-90')} />
                  </button>
                  {on && (
                    <ul className="m-0 list-none p-0">
                      {g.rows.map(r => (
                        <li key={r.key} data-receipt={r.key} data-state={r.state} className="flex min-h-8.5 items-center gap-2.5 border-b border-border py-1 pl-9.5 text-sm">
                          <span className="min-w-0 flex-1 text-foreground-2">{r.label}</span>
                          <span className={cn('flex-none text-right', r.state === 'notRead' && !r.leftOut ? 'text-warning-text' : 'text-muted-foreground')}>{standing(r)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
            {off.map(t => (
              <div key={t.tool} data-receipt-off={t.tool} className="flex min-h-11 items-center gap-3 border-b border-border">
                <LogoTile k={t.tool} size="row" />
                <span className="min-w-0 flex-1 text-base font-medium text-foreground-3">{t.name}</span>
                <span className="flex-none text-note text-muted-foreground">Off for this check</span>
              </div>
            ))}
          </div>
        )}
      </Slab>
      {right && (
        <div className="flex flex-col gap-3">
          {summary && figures.length > 0 && (
            <Slab label="Your week so far" data-figures className="px-4.5 pt-4.5 pb-3.5">
              <div className="flex items-center gap-3 px-1">
                <span className="flex-1 text-sm font-medium text-foreground-3">Last 7 days</span>
                <span data-as-of className={cn('text-note', daysBefore(summary.asOf, now, d) >= 1 ? 'text-warning-text' : 'text-muted-foreground')}>As of {whenText(summary.asOf, now, d)}</span>
              </div>
              <div className={cn('mt-3 grid gap-2', figures.length === 3 ? 'grid-cols-3' : figures.length === 2 ? 'grid-cols-2' : 'grid-cols-1')}>
                {figures.map(g => (
                  <button key={g.key} type="button" data-figure={g.key} onClick={() => onAsk(g.question)} aria-describedby={tapNote}
                    className="flex min-w-0 flex-col justify-start rounded-2xl border border-border bg-transparent px-3 pt-3 pb-2.75 text-left transition-colors hover:bg-accent">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><LogoTile k={summary.tool} size="xs" /><span className="ellipsis min-w-0">{g.label}</span></div>
                    <div data-figure-value className="mt-2 text-scene-figure font-semibold tracking-card tabular-nums">{g.value}</div>
                    {g.sub && <div className={cn('mt-1.5 text-xs leading-tight', g.subTone)}>{g.sub}</div>}
                  </button>
                ))}
              </div>
              <p id={tapNote} className="m-0 mx-1 mt-2.5 text-note text-muted-foreground">{sales && <><span data-sales-note>{sales.note}</span> </>}Tap a figure to ask what's behind it.</p>
            </Slab>
          )}
          {leads.length > 0 && (
            <Slab label="Worth a look" data-worth-a-look className="px-4.5 pt-4.5 pb-4">
              <div className="flex items-center gap-3 px-1">
                <Tag tone="neutral">WORTH A LOOK</Tag>
                <span className="flex-1 text-sm text-muted-foreground">Not urgent, just close to a line</span>
              </div>
              <div className="mt-3 flex flex-col gap-1.5">
                {leads.map(c => {
                  const plain = saidPlainly(c)
                  const { line, gauge } = leadLine(plain)
                  return (
                    <AskRow key={c.id} question={plain.question} onAsk={onAsk}>
                      {plain.tool && <LogoTile k={plain.tool} size="sm" />}
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{plain.fact.replace(/\.$/, '')}</span>
                        <span data-lead-line className="mt-0.5 block text-note text-muted-foreground">{line}</span>
                        <span className="sr-only">. Ask: {plain.question}</span>
                      </span>
                      {gauge ? <Gauge {...gauge} /> : <Icon name="arrow_forward" size={16} className="text-muted-foreground" />}
                    </AskRow>
                  )
                })}
              </div>
            </Slab>
          )}
        </div>
      )}
    </div>
  )
}

/** A tool the check couldn't read, as the card's first row: its logo, what was skipped and, for an admin, the fix. */
function SkippedRow({ notice, onFix }: { notice: ToolNotice; onFix: (fix: NonNullable<ToolNotice['fix']>) => void }) {
  const { fix } = notice
  return (
    <div data-tool-notice={notice.tools.join(' ')} className="flex items-center gap-2.5 rounded-ring-note bg-warning-tint py-2.25 pr-2 pl-3 text-sm text-warning-text">
      <span className="flex flex-none gap-1">{notice.tools.map(k => <LogoTile key={k} k={k} size="sm" />)}</span>
      <span role="status" className="min-w-0 flex-1">{notice.text}</span>
      {fix && <button type="button" onClick={() => onFix(fix)} className="h-7 flex-none rounded-full bg-window-surface px-2.75 text-note font-semibold whitespace-nowrap text-foreground transition-colors hover:bg-fill">{fix.label}</button>}
    </div>
  )
}

/** How close a figure is to the line that would make it a card. */
function Gauge({ share, text }: { share: number; text: string }) {
  return (
    <span data-gauge aria-hidden="true" className="w-18 flex-none">
      <span className="block h-1 overflow-hidden rounded-full bg-fill-hover"><span className="block h-full rounded-full bg-warning" style={{ width: `${Math.round(share * 100)}%` }} /></span>
      <span className="mt-1 block text-right text-2xs text-muted-foreground tabular-nums">{text}</span>
    </span>
  )
}

interface Figure { key: string; label: string; value: string; sub: ReactNode; subTone: string; question: string }

/** The store's figures from the last full check: a figure the check couldn't read is left out, never shown as zero. */
function figuresOf(s: TodaySummary, now: number, d: Display): Figure[] {
  const out: Figure[] = []
  if (s.sales) {
    const { total, previous } = s.sales
    const change = previous && salesChange(majorOf(total), majorOf(previous))
    out.push({
      key: 'sales', label: 'Sales', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.sales,
      subTone: !change || change.percent === 0 ? 'text-muted-foreground' : change.up ? 'text-success-text' : 'text-warning-text',
      sub: change && change.text,
    })
  }
  if (s.waiting) {
    const { count, oldestPaidAt } = s.waiting
    out.push({ key: 'waiting', label: 'To ship', value: `${fmtCount(count, d)} ${count === 1 ? 'order' : 'orders'}`, question: FIGURE_QUESTIONS.waiting, subTone: 'text-muted-foreground', sub: oldestPaidAt && oldestPaid(oldestPaidAt, now, d) })
  }
  if (s.refunds) {
    const { total, shareOfSales } = s.refunds
    out.push({ key: 'refunds', label: 'Refunds', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.refunds, subTone: 'text-muted-foreground', sub: shareOfSales !== null && `${pct(shareOfSales)} of sales` })
  }
  return out
}
