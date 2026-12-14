// The header's right side in a scene (TodayScene.dc.html): a figure, what it counts, and the header's 52px ring with a
// share, a tick, a mark or a short figure inside it.
import type { SceneMeter } from '../../../state/today-scene'
import { Icon } from '../../../ui'
import { ProgressRing } from '../TodayHeader'

const TONE = { brand: 'text-brand', success: 'text-success', warning: 'text-warning' } as const

export function SceneMeterView({ meter }: { meter: SceneMeter }) {
  return (
    <div data-today-side data-scene-meter className="flex flex-none items-center gap-3.5 pb-0.5">
      <div className="text-right">
        <div className="text-scene-figure font-semibold tracking-card tabular-nums">{meter.big}</div>
        <div className="mt-0.5 text-note text-muted-foreground">{meter.small}</div>
      </div>
      <ProgressRing value={meter.share} tone={meter.tone} label={meter.label}>
        {meter.inside.kind === 'check' && <Icon name="check" size={20} weight={600} className={TONE[meter.tone]} />}
        {meter.inside.kind === 'alert' && <Icon name="priority_high" size={20} weight={600} className={TONE[meter.tone]} />}
        {meter.inside.kind === 'text' && <span className="text-sm font-semibold text-foreground tabular-nums">{meter.inside.text}</span>}
      </ProgressRing>
    </div>
  )
}
