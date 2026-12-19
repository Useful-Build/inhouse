// A funnel: stages left to right, each as tall as its value, flowing into the next with curved edges. Adapted from
// bklit-ui's funnel-chart.tsx (MIT, see LICENSE-bklit-ui): its curved segment path, its three soft rings per stage, its
// 0.12 s stagger as each stage grows in from the left, and the other stages stepping back while one is hovered. Changed
// from bklit: one svg instead of a div per stage, each stage revealed by a growing clip (so no transform origin to set),
// the stage's value, share of the first stage and name drawn beside the shape in ink rather than on its colour, and each
// stage a focus stop with a tooltip that also gives the step from the stage before.
import * as m from 'motion/react-m'
import { useId, useState } from 'react'
import { segmentPath } from './geometry'
import type { ChartModel } from './model'
import { ENTER, SNAP, stageDelay, useEntered } from './motion'
import { ChartTooltip, type Tip } from './tooltip'
import { CHAR_W, fit } from './x'

const GAP = 4
const TOP = 40
const BOTTOM = 24
const LAYERS = 3

/** A character of the stage's value (text-sm, semibold), against CHAR_W's text-xs. */
const VALUE_CHAR_W = CHAR_W * (14 / 12)

const pct = (v: number, of: number) => (of > 0 ? `${Math.round((v / of) * 100)}%` : '0%')

export function Funnel({ model, width, height, still }: { model: ChartModel; width: number; height: number; still: boolean }) {
  const tipId = useId()
  const clipId = useId()
  const entered = useEntered()
  const enter = !still && !entered
  const [active, setActive] = useState<number | null>(null)
  const stages = model.series
  const values = stages.map(s => s.values[0] ?? 0)
  const max = Math.max(0, ...values)
  const first = values[0]
  const n = stages.length
  const segW = Math.max(1, (width - GAP * (n - 1)) / n)
  const half = Math.max(1, (height - TOP - BOTTOM) / 2)
  const my = TOP + half
  const norm = (v: number) => (max > 0 ? v / max : 0)

  const tip: Tip | null = active === null ? null : {
    x: active * (segW + GAP) + segW / 2,
    y: TOP,
    title: stages[active].name,
    rows: [
      { name: model.x.values[0], color: stages[active].color, value: stages[active].values[0] === null ? 'No data' : model.format(values[active]) },
      { name: 'Of the first stage', value: pct(values[active], first) },
      ...(active > 0 ? [{ name: 'Of the stage before', value: pct(values[active], values[active - 1]) }] : []),
    ],
  }

  return (
    <>
      <svg width={width} height={height} className="block overflow-visible" role="group" aria-label={`Funnel of ${model.x.values[0]}, ${n} stages`} aria-describedby={tip ? tipId : undefined}>
        <defs>
          {stages.map((s, i) => (
            <clipPath key={s.name} id={`${clipId}-${i}`}>
              <m.rect
                x={i * (segW + GAP)}
                y={0}
                height={height}
                initial={enter ? { width: 0 } : false}
                animate={{ width: segW }}
                transition={enter ? { ...ENTER, delay: stageDelay(i) } : SNAP}
                data-chart-reveal
              />
            </clipPath>
          ))}
        </defs>
        {stages.map((s, i) => {
          const x0 = i * (segW + GAP)
          const h0 = norm(values[i]) * half
          const h1 = norm(i < n - 1 ? values[i + 1] : values[i]) * half
          const value = s.values[0] === null ? 'No data' : model.format(values[i])
          return (
            <m.g
              key={s.name}
              tabIndex={0}
              role="img"
              aria-label={`${s.name}: ${value}, ${pct(values[i], first)} of the first stage`}
              className="outline-none [&:focus-visible>rect]:stroke-foreground"
              animate={{ opacity: active !== null && active !== i ? 0.4 : 1 }}
              transition={still ? SNAP : { duration: 0.15 }}
              onPointerEnter={() => setActive(i)}
              onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              data-chart-stage={s.name}
            >
              <rect x={x0} y={0} width={segW} height={height} rx={6} className="fill-transparent" strokeWidth={2} />
              <g clipPath={`url(#${clipId}-${i})`}>
                {Array.from({ length: LAYERS }, (_, l) => {
                  const scale = 1 - (l / LAYERS) * 0.35
                  return <path key={l} d={segmentPath(x0, segW, my, h0 * scale, h1 * scale)} fill={s.color} fillOpacity={0.18 + (l / (LAYERS - 1)) * 0.65} />
                })}
              </g>
              {/* A cut number reads as a different number: one too wide for its stage is left to the tooltip and the stage's aria-label. */}
              {value.length * VALUE_CHAR_W <= segW && <text x={x0 + segW / 2} y={14} textAnchor="middle" className="fill-foreground text-sm font-semibold tabular-nums" data-chart-label>{value}</text>}
              <text x={x0 + segW / 2} y={30} textAnchor="middle" className="fill-foreground-3 text-xs tabular-nums">{pct(values[i], first)}</text>
              <text x={x0 + segW / 2} y={height - 6} textAnchor="middle" className="fill-foreground-2 text-xs">{fit(s.name, segW)}</text>
            </m.g>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} width={width} id={tipId} />
    </>
  )
}
