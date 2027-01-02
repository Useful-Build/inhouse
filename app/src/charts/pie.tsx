// A pie, drawn as a donut with its total in the middle and a list of its slices beside it. Adapted from bklit-ui's
// arc-path.ts, pie-chart.tsx, pie-slice.tsx, pie-center.tsx and chart-legend.tsx (MIT, see LICENSE-bklit-ui): one shared
// arc generator fed per call, slices that sweep in one after another (bklit's 0.1 s + 0.08 s a slice), a hovered slice
// that steps out along its middle, rounded ends with a small gap between slices, and the legend as a list of name and
// value. Changed from bklit: slices stay in the order given (a list ordered by the writer reads in that order), the list
// turns a slice off and on, and each slice is a focus stop with its own tooltip.
import { pie, type PieArcDatum } from 'd3-shape'
import { useTransform } from 'motion/react'
import * as m from 'motion/react-m'
import { useId, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { shareText } from './block-model'
import { arcPath, generator } from './geometry'
import { moveFocus, Said } from './keys'
import type { ChartModel, ChartSeries } from './model'
import { sliceDelay, useEnterProgress } from './motion'
import { ChartTooltip, Swatch, type Tip } from './tooltip'

const HOVER_OFFSET = 6
const PAD_ANGLE = 0.02
const CORNER = 4
/** The donut's hole, as a share of its radius. */
const HOLE = 0.64

function Slice({ datum, index, r, focused, stop, still, label, onShow, onHide, onFocus }: {
  datum: PieArcDatum<ChartSeries>
  index: number
  r: number
  focused: boolean
  /** The one slice Tab reaches; the arrow keys reach the rest. */
  stop: boolean
  still: boolean
  label: string
  onShow: () => void
  onHide: () => void
  onFocus: () => void
}) {
  const [progress, done] = useEnterProgress(sliceDelay(index), still)
  const { startAngle, endAngle } = datum
  const sweep = useTransform(progress, p => arcPath(r * HOLE, r, startAngle, startAngle + (endAngle - startAngle) * p, CORNER, PAD_ANGLE))
  const d = done ? arcPath(r * HOLE, r, startAngle, endAngle, CORNER, PAD_ANGLE) : sweep
  const mid = (startAngle + endAngle) / 2
  return (
    <m.g animate={focused ? { x: Math.sin(mid) * HOVER_OFFSET, y: -Math.cos(mid) * HOVER_OFFSET } : { x: 0, y: 0 }} transition={{ type: 'spring', stiffness: 400, damping: 30 }}>
      <m.path
        d={d}
        fill={datum.data.color}
        tabIndex={stop ? 0 : -1}
        role="img"
        aria-label={label}
        className="outline-none focus-visible:stroke-foreground"
        strokeWidth={2}
        onPointerEnter={onShow}
        onPointerLeave={onHide}
        onFocus={onFocus}
        onBlur={onHide}
        data-chart-slice={datum.data.name}
      />
    </m.g>
  )
}

export function Pie({ model, shown, hidden, onToggle, width, height, still, bare }: {
  model: ChartModel
  shown: ChartSeries[]
  hidden: ReadonlySet<string>
  onToggle: (name: string) => void
  width: number
  height: number
  still: boolean
  bare: boolean
}) {
  const tipId = useId()
  const [active, setActive] = useState<string | null>(null)
  const [visited, setVisited] = useState<string | null>(null)
  const [said, setSaid] = useState('')
  // A visited slice turned off in the list hands its Tab stop to the first one showing.
  const stop = shown.some(s => s.name === visited) ? visited : shown[0]?.name
  // The shown slices added up; null when one has no value, since the whole (and each share of it) is then unknown.
  const total = shown.reduce<number | null>((t, s) => (t === null || s.values[0] === null ? null : t + s.values[0]), 0)
  const noValues = shown.every(s => s.values[0] === null)
  const totalText = total === null ? 'No data' : model.format(total)
  const valueText = (s: ChartSeries) => (s.values[0] === null ? 'No data' : model.format(s.values[0]))
  const share = (s: ChartSeries) => shareText(s.values[0], total)
  const arcs = useMemo(() => pie<ChartSeries>().sort(null).value(s => s.values[0] ?? 0)(shown), [shown])
  const size = Math.max(40, Math.min(height - 16, width * 0.45))
  const r = size / 2 - HOVER_OFFSET
  const c = size / 2
  const shownCount = shown.length
  const activeArc = arcs.find(a => a.data.name === active)
  const tip: Tip | null = activeArc ? (() => {
    const [ax, ay] = generator.centroid({ innerRadius: r * HOLE, outerRadius: r, startAngle: activeArc.startAngle, endAngle: activeArc.endAngle, cornerRadius: 0, padAngle: 0 })
    const s = activeArc.data
    // The svg is centred in the plot's height.
    return { x: c + ax, y: (height - size) / 2 + c + ay - 24, title: s.name, rows: [{ name: valueText(s), color: s.color, value: share(s) ?? '' }] }
  })() : null

  return (
    <div className={cn('flex h-full items-center gap-6', bare && 'justify-center')}>
      <svg width={size} height={size} className="block shrink-0 overflow-visible" role="group" aria-label={`Pie chart of ${model.x.values[0]}, ${noValues ? 'no data' : `total ${totalText}`}`} aria-describedby={tip ? tipId : undefined} onKeyDown={e => setSaid(moveFocus(e) ?? said)} onBlur={() => setSaid('')}>
        <g transform={`translate(${c},${c})`}>
          {arcs.map((a, i) => (
            <Slice
              key={a.data.name}
              datum={a}
              index={i}
              r={r}
              focused={active === a.data.name}
              stop={stop === a.data.name}
              still={still}
              label={[`${a.data.name}: ${valueText(a.data)}`, share(a.data)].filter(t => t !== null).join(', ')}
              onShow={() => setActive(a.data.name)}
              onHide={() => setActive(n => (n === a.data.name ? null : n))}
              onFocus={() => { setActive(a.data.name); setVisited(a.data.name) }}
            />
          ))}
          <text y={-2} textAnchor="middle" className="fill-foreground text-xl font-semibold tabular-nums" data-chart-total>{totalText}</text>
          <text y={18} textAnchor="middle" className="fill-foreground-3 text-xs">Total</text>
        </g>
      </svg>
      {!bare && (
        <ul className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm" data-chart-legend>
          {model.series.map(s => {
            const off = hidden.has(s.name)
            const last = !off && shownCount === 1
            return (
              <li key={s.name}>
                <button
                  type="button"
                  aria-pressed={!off}
                  aria-disabled={last || undefined}
                  onClick={() => { if (!last) onToggle(s.name) }}
                  className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring', last && 'cursor-default hover:bg-transparent')}
                >
                  <Swatch color={s.color} off={off} />
                  <span className={cn('min-w-0 flex-1 truncate', off ? 'text-faint' : 'text-foreground-2')}>{s.name}</span>
                  <span className={cn('font-semibold tabular-nums', off ? 'text-faint' : 'text-foreground')}>{valueText(s)}</span>
                  <span className="w-10 text-right text-xs tabular-nums text-foreground-3">{off ? '' : share(s)}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <ChartTooltip tip={tip} width={width} id={tipId} />
      {!bare && <Said text={said} />}
    </div>
  )
}
