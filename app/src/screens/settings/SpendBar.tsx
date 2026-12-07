// This month's spend against the monthly cap. It sits above the cap field on the Spending cap page, so the
// person sees how much room is left before changing the cap. Read-only: the cap is the field below.
import { cn } from '@/lib/utils'
import type { SpendMeter } from './spend-meter'

export interface SpendInfo {
  /** The month's name ("December"), and the spend and the cap as money text. */
  month: string
  spent: string
  cap: string
  meter: SpendMeter
}

export function SpendBar({ info }: { info: SpendInfo }) {
  const { meter } = info
  return (
    <div data-spend-bar className="mt-5 rounded-2xl border border-border bg-card px-5.5 py-5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-2xl font-semibold tracking-stat tabular-nums">{info.spent}</span>
        <span className="text-base text-muted-foreground">spent in {info.month}</span>
      </div>
      <div role="progressbar" aria-label="Spent this month against your monthly limit" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(meter.fill)}
        aria-valuetext={`${info.spent} spent of your ${info.cap} monthly limit`}
        className="relative mt-4 h-2 rounded-full bg-fill">
        <i data-spend-fill className={cn('absolute inset-y-0 left-0 block rounded-full', meter.reached ? 'bg-destructive' : 'bg-brand')} style={{ width: `${meter.fill}%` }} />
      </div>
      <dl className="m-0 mt-2.5 flex flex-wrap justify-between gap-x-5 gap-y-1 text-sm text-muted-foreground">
        <div className="flex gap-1.5"><dt>Monthly limit</dt><dd className="m-0 font-semibold text-foreground tabular-nums">{info.cap}</dd></div>
      </dl>
    </div>
  )
}
