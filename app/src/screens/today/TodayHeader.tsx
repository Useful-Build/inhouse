// Today's header on a computer, in every state (the approved board's frame): the date, the greeting with its headline,
// and the status row (the day's checks as dots with the check's line, or an amber notice with its fix, and the line to
// Approvals) on the left; on the right, what the state puts there: with cards, the money at stake, the progress ring and
// the band dots. Under both, a row for tools the check couldn't read, and the app's notice (a tool disconnected, the spending limit).
import { useContext, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useUi } from '../../state/store'
import { BannerSlot } from '../../shell/panel-slot'
import { listWords } from '../../state/today'
import type { CheckDot, ToolNotice } from '../../state/today-day'
import { Icon } from '../../ui'
import { LastWeekLine } from './LastWeekLine'
import type { LastWeek } from './last-week'
import { cn } from '@/lib/utils'

/** The status row's first item: the freshness line after the day's checks (or one dot), or an amber notice with its fix. */
export type HeaderStatus =
  | { kind: 'line'; text: string; tone: 'brand' | 'success' | 'warning' | 'faint'; checks?: CheckDot[] }
  | { kind: 'notice'; text: string; fix: { label: string; onClick: () => void } | null }

const DOT = { brand: 'bg-brand ring-brand-tint', success: 'bg-success ring-success-tint', warning: 'bg-warning ring-warning-tint', faint: 'bg-faint ring-fill' } as const

const CHECK_LOOK: Record<CheckDot['state'], { dot: string; word: string }> = {
  run: { dot: 'bg-brand', word: 'done' },
  running: { dot: 'border-hairline border-brand bg-brand-tint', word: 'running now' },
  stopped: { dot: 'bg-warning', word: 'stopped' },
  next: { dot: 'border-hairline border-input', word: 'still to come' },
}

/** A dot per check of the day: filled once it ran, outlined while it's still to come. */
function CheckDots({ checks }: { checks: CheckDot[] }) {
  const label = `Checks today: ${listWords(checks.map(c => `${c.time} ${CHECK_LOOK[c.state].word}`))}`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={label} data-check-dots className="inline-flex h-6 items-center gap-1">
          {checks.map(c => <span key={c.time} data-check={c.state} className={cn('box-border size-1.75 rounded-full', CHECK_LOOK[c.state].dot)} />)}
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A tool the check couldn't read: amber, with the fix when this person can do it. */
export function ToolNoticeRow({ notice, onFix }: { notice: ToolNotice; onFix: (fix: NonNullable<ToolNotice['fix']>) => void }) {
  const { fix } = notice
  return (
    <div data-tool-notice={notice.tools.join(' ')} className="flex min-h-8 w-fit max-w-full flex-wrap items-center gap-x-2.25 gap-y-1 rounded-2xl bg-warning-tint py-0.75 pr-1.25 pl-2.75 text-sm text-warning-text">
      <Icon name="error" size={15} className="flex-none" />
      <span role="status" className="min-w-0 py-1 pr-1.5">{notice.text}</span>
      {fix && (
        <button type="button" onClick={() => onFix(fix)}
          className="h-6.5 flex-none rounded-full bg-window-surface px-2.5 whitespace-nowrap text-note font-semibold text-foreground transition-colors hover:bg-fill">{fix.label}</button>
      )}
    </div>
  )
}

export function TodayHeader({ date, greeting, headline, status, approvals, week, right, notices, onFix }: {
  date: string; greeting: string; headline: string; status: HeaderStatus | null; approvals: string | null; week: LastWeek | null; right: ReactNode
  notices: ToolNotice[]; onFix: (fix: NonNullable<ToolNotice['fix']>) => void
}) {
  const go = useUi(s => s.go)
  const banner = useContext(BannerSlot)
  return (
    // 40px from the top of the window: the page's column starts 8px down (the shell's air over the top bar).
    <header data-today-header className="relative box-border w-full flex-none px-11">
      {/* Beside the date, never at the row's end: the top bar's own pill and notices sit over that corner. */}
      <div className="flex flex-wrap items-baseline gap-x-5">
        <div data-today-date className="text-sm font-medium text-muted-foreground">{date}</div>
        {week && <LastWeekLine week={week} />}
      </div>
      <div className="flex items-end justify-between gap-8">
        <div className="min-w-0">
          <h1 className="m-0 mt-2 text-today-display leading-heading font-medium tracking-today">
            {greeting}<span className="block text-muted-foreground">{headline}</span>
          </h1>
          <div data-today-status className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
            {status?.kind === 'line' && (
              <span data-check-line="" className="inline-flex items-center gap-2.25">
                {status.checks && status.checks.length > 0 ? <CheckDots checks={status.checks} /> : <span aria-hidden="true" className={cn('size-1.75 flex-none rounded-full ring-3', DOT[status.tone])} />}
                {status.text}
              </span>
            )}
            {status?.kind === 'notice' && (
              // One line at 32px, as the board draws it; a narrow window wraps it inside the pill instead of spilling out.
              <span data-check-line="amber" className={cn('inline-flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl bg-warning-tint py-0.75 pl-2.75 text-warning-text', status.fix ? 'pr-1' : 'pr-3')}>
                <Icon name="error" size={15} className="flex-none" />
                <span role="status">{status.text}</span>
                {status.fix && (
                  <button type="button" onClick={status.fix.onClick}
                    className="h-6.5 flex-none rounded-full bg-window-surface px-2.5 whitespace-nowrap text-note font-semibold text-foreground transition-colors hover:bg-fill">{status.fix.label}</button>
                )}
              </span>
            )}
            {approvals && (
              <button type="button" data-approvals-line onClick={() => go('approvals')}
                className="inline-flex h-8 items-center gap-1.75 rounded-full bg-brand-tint pr-3 pl-2.5 text-sm text-brand-text transition-colors hover:bg-fill">
                <Icon name="check_circle" size={15} />
                <b className="font-semibold whitespace-nowrap">{approvals}</b>
                <span aria-hidden="true">·</span>
                <span className="font-semibold whitespace-nowrap">Open Approvals</span>
              </button>
            )}
          </div>
        </div>
        {right}
      </div>
      {/* Here, not above the page as elsewhere: it arrives with the tools read, and above it would push the greeting down. */}
      <div data-today-notices className="-mx-11 mt-3 empty:hidden">{banner}</div>
      {notices.length > 0 && <div data-today-notices className="mt-3 flex flex-col gap-1.5">{notices.map(n => <ToolNoticeRow key={n.text} notice={n} onFix={onFix} />)}</div>}
    </header>
  )
}

/** A 52px ring: how much of something is done (`value`, 0 to 1), with what it means in words for a screen reader. */
export function ProgressRing({ value, tone = 'brand', label, children }: { value: number; tone?: 'brand' | 'success' | 'warning'; label: string; children: ReactNode }) {
  const LENGTH = 138.2 // the circumference at r 22
  return (
    <div role="img" aria-label={label} className="relative size-13 flex-none">
      <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
        <circle cx="26" cy="26" r="22" fill="none" strokeWidth="4" className="stroke-fill-hover" />
        <circle cx="26" cy="26" r="22" fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={LENGTH} strokeDashoffset={(LENGTH * (1 - Math.min(1, Math.max(0, value)))).toFixed(1)}
          transform="rotate(-90 26 26)" className={cn('today-progress', { brand: 'stroke-brand', success: 'stroke-success', warning: 'stroke-warning' }[tone])} />
      </svg>
      <span aria-hidden="true" className="absolute inset-0 grid place-items-center">{children}</span>
    </div>
  )
}

/** One band's dots: the label, then a dot per card (the front card long and dark, a handled one in brand: it opens Handled today). */
export interface BandDotsRow { label: string; text: string; dots: { id: string; label: string; state: 'front' | 'handled' | 'live'; onPick: () => void }[] }

/** With cards: the money the live cards put at stake (`stake` null: none leads with money, and nothing stands in for it), the day's progress, and the band dots that turn the ring. */
export function CardsSide({ stake, done, total, bands }: { stake: { total: string; note: string } | null; done: number; total: number; bands: BandDotsRow[] }) {
  return (
    <div data-today-side className="flex flex-none flex-col items-end gap-3.5">
      <div className="flex items-center gap-3.5">
        {stake && (
          <div className="text-right">
            <div data-today-stake className="text-today-heading font-semibold tracking-card tabular-nums">{stake.total}</div>
            <div className="mt-0.5 text-note text-muted-foreground">{stake.note}</div>
          </div>
        )}
        <ProgressRing value={total ? done / total : 0} label={`${done} of ${total} handled today`}>
          <span className="text-sm font-semibold tracking-stat tabular-nums">{done}/{total}</span>
        </ProgressRing>
      </div>
      <div role="group" aria-label="Cards by band" className="flex items-center gap-1.5 rounded-full border border-border bg-ring-well py-1 pr-1.5 pl-3">
        {bands.map(b => (
          <div key={b.label} className="flex items-center gap-1 pr-2">
            <span className={cn('mr-1 text-2xs font-semibold tracking-label-wide', b.text)}>{b.label}</span>
            {b.dots.map(dot => (
              <button key={dot.id} type="button" aria-label={dot.label} data-band-dot={dot.state} aria-current={dot.state === 'front' || undefined} onClick={dot.onPick}
                className={cn('grid h-6 place-items-center p-0 orbit-dot', dot.state === 'front' ? 'w-7.5' : 'w-3')}>
                <span className={cn('block h-1.5 w-full rounded-full', dot.state === 'handled' ? 'bg-brand' : dot.state === 'front' ? 'bg-primary' : 'bg-fill-hover')} />
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
