// The header's right side in a scene (TodayScene.dc.html): a figure, what it counts, and the 52px ring (r 22, 4px
// stroke on the fill track) with a share, a tick, a mark or a short figure inside it.
import type { SceneMeter } from '../../../state/today-scene'
import { Icon } from '../../../ui'
import { cn } from '@/lib/utils'

const CIRCUMFERENCE = 2 * Math.PI * 22
const TONE = { brand: 'text-brand', success: 'text-success', warning: 'text-warning' } as const

export function SceneMeterView({ meter }: { meter: SceneMeter }) {
  return (
    <div data-today-side data-scene-meter className="flex flex-none items-center gap-3.5 pb-0.5">
      <div className="text-right">
        <div className="text-scene-figure font-semibold tracking-card tabular-nums">{meter.big}</div>
        <div className="mt-0.5 text-scene-note text-muted-foreground">{meter.small}</div>
      </div>
      <div role="img" aria-label={meter.label} className={cn('relative size-13 flex-none', TONE[meter.tone])}>
        <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
          <circle cx="26" cy="26" r="22" fill="none" className="stroke-fill-hover" strokeWidth="4" />
          <circle cx="26" cy="26" r="22" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - meter.share)} transform="rotate(-90 26 26)" className="transition-all duration-600 motion-reduce:transition-none" />
        </svg>
        <span className="absolute inset-0 grid place-items-center">
          {meter.inside.kind === 'check' && <Icon name="check" size={20} weight={600} />}
          {meter.inside.kind === 'alert' && <Icon name="priority_high" size={20} weight={600} />}
          {meter.inside.kind === 'text' && <span className="text-sm font-semibold text-foreground tabular-nums">{meter.inside.text}</span>}
        </span>
      </div>
    </div>
  )
}
