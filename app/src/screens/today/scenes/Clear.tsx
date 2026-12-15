// A clear day: the morning check found nothing. Left, its receipt: every check it ran and where each stands. Right, the
// store's figures from that check (a tap puts the question behind one in the composer) and "Worth a look": what the
// check read as close to a line, never urgent.
import { useId, type ReactNode } from 'react'
import type { PickCard } from '../../../../shared/contract/picks'
import type { TodayReceiptRow, TodaySummary } from '../../../../shared/contract/today'
import type { Instant } from '../../../agent/types'
import { daysBefore, fmtCount, fmtMoney, majorOf, type Display } from '../../../lib/format'
import { FIGURE_QUESTIONS } from '../../../state/sample-questions'
import { whenText } from '../../../state/today'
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
const standing = (r: TodayReceiptRow): string => r.note ?? (r.state === 'clear' ? 'None' : r.state === 'found' ? 'Handled' : 'Not read')

export function Clear({ receipt, checkAt, next, nextWhen, summary, leads, storeName, onAsk, now, d }: {
  receipt: TodayReceiptRow[] | null; checkAt: string | null
  /** When the next check runs ("Tomorrow at 6:00 AM"), for a day with no recent run to show. */
  next: string | null
  /** The same in a sentence (today.ts `nextText`): "tomorrow at 6:00 AM", "Mon, Dec 21 at 6:00 AM". */
  nextWhen: string | null
  summary: TodaySummary | null; leads: PickCard[]; storeName: string; onAsk: (question: string) => void
  now: number; d: Display
}) {
  const figures = summary ? figuresOf(summary, now, d) : []
  const tapNote = useId()
  const right = figures.length > 0 || leads.length > 0
  // A check that listed nothing has no receipt to show (never "I checked 0 things").
  const rows = receipt && receipt.length > 0 ? receipt : null
  return (
    // Two columns from the board's width down to a narrow window; one under it, so the figures never squeeze.
    <div className={cn('grid items-start gap-5', right ? 'grid-cols-1 @3xl:grid-cols-scene-clear' : 'mx-auto max-w-160')}>
      <Slab label="What I checked" data-scene-card="clear" className="px-6 pt-5.5 pb-4.5">
        {receipt === null ? (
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
              <Tag tone="success">ALL CLEAR</Tag>
              <span className="flex-1 text-sm font-medium text-foreground-3">{checkAt ? `The ${checkAt} check` : 'The morning check'}</span>
            </div>
            <SceneTitle className="mt-3.5">{rows ? `I checked ${rows.length} ${rows.length === 1 ? 'thing' : 'things'}. None need you.` : 'Nothing in your store needs you.'}</SceneTitle>
            <Lead className="mt-1.5">Read only, nothing was changed.{rows && ' Each line says what I read and where it stands.'}</Lead>
          </>
        )}
        {rows && (
          <ul className="m-0 mt-3.5 list-none border-t border-border p-0">
            {rows.map(r => (
              <li key={r.key} data-receipt={r.key} data-state={r.state} className="flex min-h-11.5 items-center gap-3 border-b border-border py-1.5">
                <span aria-hidden="true" className={cn('grid size-5.5 flex-none place-items-center rounded-full', r.state === 'notRead' ? 'bg-warning-tint' : 'bg-success-tint text-success')}>
                  {r.state === 'notRead' ? <span className="size-1.5 rounded-full bg-warning" /> : <Icon name="check" size={12} weight={700} />}
                </span>
                <span className="min-w-0 flex-1 text-base font-medium">{r.label}</span>
                <span className={cn('flex-none text-right text-sm', r.state === 'notRead' ? 'text-warning-text' : 'text-muted-foreground')}>{standing(r)}</span>
              </li>
            ))}
          </ul>
        )}
      </Slab>
      {right && (
        <div className="flex flex-col gap-3">
          {summary && figures.length > 0 && (
            <Slab label="Your week so far" data-figures className="px-4.5 pt-4.5 pb-3.5">
              <div className="flex items-center gap-3 px-1">
                <LogoTile k={summary.tool} size="sm" className="rounded-bar" />
                <span className="flex-1 text-sm font-medium text-foreground-3">{storeName}, last 7 days</span>
                <span data-as-of className={cn('text-note', daysBefore(summary.asOf, now, d) >= 1 ? 'text-warning-text' : 'text-muted-foreground')}>As of {whenText(summary.asOf, now, d)}</span>
              </div>
              <div className={cn('mt-3 grid gap-2', figures.length === 3 ? 'grid-cols-3' : figures.length === 2 ? 'grid-cols-2' : 'grid-cols-1')}>
                {figures.map(g => (
                  <button key={g.key} type="button" data-figure={g.key} onClick={() => onAsk(g.question)} aria-describedby={tapNote}
                    className="min-w-0 rounded-2xl border border-border bg-transparent px-3 pt-3 pb-2.75 text-left transition-colors hover:bg-accent">
                    <div className="ellipsis text-xs text-muted-foreground">{g.label}</div>
                    <div data-figure-value className="mt-2 text-scene-figure font-semibold tracking-card tabular-nums">{g.value}</div>
                    {g.sub && <div className={cn('mt-1.5 ellipsis text-xs', g.subTone)}>{g.sub}</div>}
                  </button>
                ))}
              </div>
              <p id={tapNote} className="m-0 mx-1 mt-2.5 text-note text-muted-foreground">Tap a figure to ask what's behind it.</p>
            </Slab>
          )}
          {leads.length > 0 && (
            <Slab label="Worth a look" data-worth-a-look className="px-4.5 pt-4.5 pb-4">
              <div className="flex items-center gap-3 px-1">
                <Tag tone="neutral">WORTH A LOOK</Tag>
                <span className="flex-1 text-sm text-muted-foreground">Not urgent, just close to a line</span>
              </div>
              <div className="mt-3 flex flex-col gap-1.5">
                {leads.map(c => (
                  <AskRow key={c.id} question={c.question} onAsk={onAsk}>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{c.fact.replace(/\.$/, '')}</span>
                      <span className="mt-0.5 block text-note text-muted-foreground">{c.question}</span>
                    </span>
                    <Icon name="arrow_forward" size={16} className="text-muted-foreground" />
                  </AskRow>
                ))}
              </div>
            </Slab>
          )}
        </div>
      )}
    </div>
  )
}

interface Figure { key: string; label: string; value: string; sub: ReactNode; subTone: string; question: string }

/** The store's figures from the last full check: a figure the check couldn't read is left out, never shown as zero. */
function figuresOf(s: TodaySummary, now: number, d: Display): Figure[] {
  const out: Figure[] = []
  if (s.sales) {
    const { total, previous } = s.sales
    const change = previous && majorOf(previous) > 0 ? (majorOf(total) - majorOf(previous)) / majorOf(previous) : null
    out.push({
      key: 'sales', label: 'Sales', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.sales,
      subTone: change !== null && change < 0 ? 'text-warning-text' : change !== null ? 'text-success' : 'text-muted-foreground',
      sub: change !== null && <><span aria-hidden="true">{change >= 0 ? '↑' : '↓'}</span><span className="sr-only">{change >= 0 ? 'Up' : 'Down'}</span> {pct(change)} on last week</>,
    })
  }
  if (s.waiting) {
    const { count, oldestPaidAt } = s.waiting
    out.push({ key: 'waiting', label: 'Waiting to ship', value: `${fmtCount(count, d)} ${count === 1 ? 'order' : 'orders'}`, question: FIGURE_QUESTIONS.waiting, subTone: 'text-muted-foreground', sub: oldestPaidAt && oldestPaid(oldestPaidAt, now, d) })
  }
  if (s.refunds) {
    const { total, shareOfSales } = s.refunds
    out.push({ key: 'refunds', label: 'Refunds', value: fmtMoney(total, d), question: FIGURE_QUESTIONS.refunds, subTone: 'text-muted-foreground', sub: shareOfSales !== null && `${pct(shareOfSales)} of sales` })
  }
  return out
}
