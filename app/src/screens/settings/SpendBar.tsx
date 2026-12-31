// This month's spend against the monthly limit, above the limits themselves, so the person sees how much room is left before
// changing one. Read only.
import { cn } from '@/lib/utils'
import { CARD } from './SettingRow'
import type { SpendMeter } from './spend-meter'

export interface SpendInfo {
  /** The month's name ("December"), and the spend, the limit and the amount the alert goes out at as money text. */
  month: string
  spent: string
  /** Null: no limit is set. */
  cap: string | null
  alert: string
  /** The alert's share of the limit, in percent. */
  alertAt: number
  /** Where the month is heading ("On track for about $140 this month, under your limit"). */
  pace: string
  meter: SpendMeter
}

export function SpendBar({ info }: { info: SpendInfo }) {
  const { meter } = info
  // An alert at the limit itself needs no mark of its own, and without a limit there's nothing to alert at.
  const marked = info.alertAt < 100 && info.cap !== null
  return (
    <div data-spend-bar className={cn(CARD, 'px-5 pt-5.5 pb-5')}>
      <div className="flex flex-wrap items-baseline gap-x-2.25 gap-y-1.5">
        <span className="text-spend leading-none font-semibold tracking-title tabular-nums">{info.spent}</span>
        <span className="text-base text-muted-foreground">spent in {info.month}</span>
        <span data-spend-pace className="ml-auto text-sm text-muted-foreground">{info.pace}</span>
      </div>
      <div role="progressbar" aria-label="Spent this month against your monthly limit" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(meter.fill)}
        aria-valuetext={info.cap === null ? `${info.spent} spent, no monthly limit set` : `${info.spent} spent of your ${info.cap} monthly limit`}
        className="relative mt-5.5 h-2.5 rounded-full bg-fill">
        <i data-spend-fill className={cn('absolute inset-y-0 left-0 block rounded-full transition-all duration-500 ease-out', meter.reached ? 'bg-destructive' : meter.fill >= info.alertAt ? 'bg-warning' : 'bg-chart-2')} style={{ width: `${meter.fill}%` }} />
        {marked && <i data-spend-alert className="absolute -inset-y-1 -ml-px block w-0.5 rounded-full bg-foreground-3" style={{ left: `${info.alertAt}%` }} />}
      </div>
      <div className="relative mt-2.5 h-4.5 text-xs text-muted-foreground tabular-nums">
        {/* An alert close to the limit reads from its mark to the left, so the two labels never meet. */}
        {marked && <span className={cn('absolute whitespace-nowrap', info.alertAt > 80 ? '-translate-x-full pr-1' : '-translate-x-1/2')} style={{ left: `${info.alertAt}%` }}>Alert at {info.alert}</span>}
        <span className="absolute right-0 text-foreground-2">{info.cap === null ? 'No limit set' : `${info.cap} limit`}</span>
      </div>
    </div>
  )
}
