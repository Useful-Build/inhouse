// Line and area charts. Adapted from bklit-ui's line.tsx, area.tsx and chart-reveal-clip.tsx (MIT, see LICENSE-bklit-ui):
// 2px round-capped lines, an area that fades to its baseline and reveals left to right behind a growing clip, a line
// that draws itself in, a crosshair with a tooltip for every series at the x under the pointer. Changed from bklit: a
// monotone curve instead of a natural one (a natural curve overshoots, drawing values the data never had), a null value
// is a gap rather than a zero, and only what these charts need (no brush, markers, glow or loading states).
import { leastIndex } from 'd3-array'
import { scaleLinear } from 'd3-scale'
import { area, curveMonotoneX, line } from 'd3-shape'
import * as m from 'motion/react-m'
import { type PointerEvent, useId, useMemo, useState } from 'react'
import { PlotSvg, ValueGrid, XLabels } from './axes'
import { allIntegers, type Bands, bandsOf, extentOf, type Frame, frameOf, leftFor, listOf, MAX_DIRECT_LABELS, PAD, segmentIntersectsRect } from './geometry'
import { keyedIndex, Said } from './keys'
import type { ChartModel, ChartSeries } from './model'
import { ENTER, SNAP, useEntered } from './motion'
import { valueAxis } from './ticks'
import { ChartTooltip, tipWords } from './tooltip'
import { CHAR_W, fit, xWords } from './x'

const LABEL_GAP = 14
/** From a line's end to its name: the name's 8 px offset and room to the svg's right edge. */
const NAME_PAD = 14
/** The most of the width the series names at the line ends may take; past it they're cut (the legend has them whole). */
const MAX_NAME_SHARE = 0.25

const END_TEXT_H = 12
const END_GAP = 8
const END_EDGE = 6

/**
 * A lone series' end value sits above its last point when that box clears the last line segment (and the plot's top),
 * else below the point; the label's right edge stops END_EDGE px left of the point so the stroke never reaches it.
 */
function loneEndLabel(text: string, px: number, py: number, prev: { x: number; y: number } | null, innerH: number): { x: number; y: number } {
  const right = px - END_EDGE
  const left = right - Math.ceil(text.length * CHAR_W)
  const above = py - END_GAP
  const below = py + END_GAP + END_TEXT_H
  const clampedAbove = Math.max(-PAD.top + END_TEXT_H, above)
  const clampedBelow = Math.min(innerH + 4, below)
  for (const baseline of [above, below, clampedAbove, clampedBelow]) {
    const box = { left, top: baseline - END_TEXT_H, right, bottom: baseline }
    if (box.top < -PAD.top || box.bottom > innerH + 4) continue
    if (prev && segmentIntersectsRect(prev.x, prev.y, px, py, { left: box.left - 2, top: box.top - 2, right: box.right + 2, bottom: box.bottom + 2 })) continue
    return { x: right, y: baseline }
  }
  return { x: right, y: clampedAbove }
}

/** Spreads label centres at least LABEL_GAP apart, in order, keeping them inside the plot. */
function spread(ys: number[], innerH: number): number[] {
  const order = ys.map((y, i) => [y, i] as const).sort((a, b) => a[0] - b[0])
  const out = new Array<number>(ys.length)
  let last = -Infinity
  for (const [y, i] of order) { last = Math.max(y, last + LABEL_GAP); out[i] = last }
  const over = Math.max(0, last - innerH)
  return out.map(y => Math.max(0, y - over))
}

/**
 * A line that draws itself in from the left when `enter` (the chart's first render, with motion on); otherwise there
 * from the start. Its shape is a plain attribute, so a resize moves it at once.
 */
export function LinePath({ d, color, delay, enter }: { d: string; color: string; delay: number; enter: boolean }) {
  return (
    <m.path
      d={d}
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-chart-line
      initial={enter ? { pathLength: 0, opacity: 0 } : false}
      animate={{ pathLength: 1, opacity: 1 }}
      transition={{ pathLength: { ...ENTER, delay }, opacity: { duration: 0.15, delay } }}
    />
  )
}

/** The crosshair and a ring on each series at the active x. */
function Crosshair({ x, points, innerH }: { x: number; points: { y: number; color: string; name: string }[]; innerH: number }) {
  return (
    <g aria-hidden pointerEvents="none">
      <line x1={x} x2={x} y1={0} y2={innerH} className="stroke-border-strong" strokeDasharray="3 3" data-chart-crosshair />
      {points.map(p => <circle key={p.name} cx={x} cy={p.y} r={4} className="fill-card" stroke={p.color} strokeWidth={2} />)}
    </g>
  )
}

export function LineArea({ model, shown, width, height, still, bare }: { model: ChartModel; shown: ChartSeries[]; width: number; height: number; still: boolean; bare: boolean }) {
  const tipId = useId()
  const clipId = useId()
  const gradId = useId()
  const entered = useEntered()
  const enter = !still && !entered
  const [active, setActive] = useState<number | null>(null)
  const [said, setSaid] = useState('')
  const words = useMemo(() => xWords(model), [model])
  const n = model.x.values.length
  const isArea = model.type === 'area'
  const stacked = isArea && !!model.stacked && shown.length > 1
  const bands = useMemo(() => bandsOf(shown, n, stacked), [shown, n, stacked])
  const integer = useMemo(() => allIntegers(shown), [shown])
  const axis = useMemo(() => valueAxis(...extentOf(bands, isArea), isArea, integer), [bands, isArea, integer])
  const labelled = !bare && shown.length <= MAX_DIRECT_LABELS
  // Two or more series are named at their line ends, so the plot leaves room on the right for the longest name, up to
  // its share of the width: a long name is cut rather than squeezing the plot to a sliver.
  const right = bare ? 0 : labelled && shown.length > 1 ? Math.min(Math.ceil(Math.max(...shown.map(s => s.name.length)) * CHAR_W) + NAME_PAD, Math.round(width * MAX_NAME_SHARE)) : PAD.right
  const frame: Frame = frameOf(width, height, bare ? 0 : leftFor(axis.ticks.map(model.format)), right)
  const y = scaleLinear().domain(axis.domain).range([frame.innerH, 0])
  const [x0, x1] = [Math.min(...words.at), Math.max(...words.at)]
  const x = scaleLinear().domain([x0, x1]).range([0, frame.innerW])
  const xs = words.at.map(v => x(v))

  const top = (b: Bands) => line<[number, number] | null>().defined(p => p !== null).x((_, i) => xs[i]).y(p => y(p![1])).curve(curveMonotoneX)(b) ?? ''
  const fill = (b: Bands) => area<[number, number] | null>().defined(p => p !== null).x((_, i) => xs[i]).y0(p => y(p![0])).y1(p => y(p![1])).curve(curveMonotoneX)(b) ?? ''

  // Direct labels: the last value of a lone series, else each series' name, at the end of its line.
  const ends = labelled
    ? shown.map((s, k) => {
      const i = s.values.findLastIndex(v => v !== null)
      const p = i < 0 ? null : bands[k][i]
      if (!p) return null
      const pointY = y(p[1])
      const prevBand = i > 0 ? bands[k][i - 1] : null
      const prev = prevBand ? { x: xs[i - 1]!, y: y(prevBand[1]) } : null
      return { k, i, y: stacked ? y((p[0] + p[1]) / 2) : pointY, pointY, prev }
    }).filter(e => e !== null)
    : []
  const endYs = spread(ends.map(e => e.y), frame.innerH)
  // A point with no neighbour (a lone value, or one between gaps) makes no segment, so a line or area shows nothing
  // there: it gets a dot.
  const dots = shown.flatMap((s, k) => bands[k].flatMap((p, i) => (p && !bands[k][i - 1] && !bands[k][i + 1]
    ? [<circle key={`${s.name}:${i}`} cx={xs[i]} cy={y(p[1])} r={3} fill={s.color} data-chart-dot />]
    : [])))

  const move = (e: PointerEvent<SVGRectElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    setActive(leastIndex(xs, v => Math.abs(v - px)) ?? null)
  }
  const tipAt = (i: number) => ({
    x: frame.left + xs[i],
    y: PAD.top,
    title: words.title[i],
    rows: shown.map(s => ({ name: s.name, color: s.color, line: !isArea, value: s.values[i] === null ? 'No data' : model.format(s.values[i]!) })),
  })
  const tip = active === null ? null : tipAt(active)

  return (
    <>
      <PlotSvg
        frame={frame}
        label={`${isArea ? 'Area' : 'Line'} chart of ${listOf(shown.map(s => s.name))}, ${words.title[0]} to ${words.title[n - 1]}`}
        tipId={tipId}
        tipShown={tip !== null}
        onFocus={() => setActive(n - 1)}
        onBlur={() => { setActive(null); setSaid('') }}
        onKeyDown={e => {
          // With no point showing (the pointer left the plot), the keys start from the last, where focus starts.
          const to = keyedIndex(e, active ?? n - 1, n)
          if (to === null) return
          setActive(to)
          setSaid(tipWords(tipAt(to)))
        }}
        onPointerLeave={() => setActive(null)}
      >
        {!bare && <ValueGrid frame={frame} scale={y} ticks={axis.ticks} format={model.format} along="y" />}
        {!bare && <XLabels frame={frame} xs={xs} labels={words.axis} />}
        {isArea && (
          <defs>
            <clipPath id={clipId}>
              <m.rect x={-4} y={-4} height={frame.innerH + 8} initial={enter ? { width: 0 } : false} animate={{ width: frame.innerW + 8 }} transition={enter ? ENTER : SNAP} data-chart-reveal />
            </clipPath>
            {!stacked && shown.map((s, k) => (
              <linearGradient key={s.name} id={`${gradId}-${k}`} x1={0} x2={0} y1={0} y2={1}>
                <stop offset={0} stopColor={s.color} stopOpacity={0.32} />
                <stop offset={1} stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
        )}
        {isArea ? (
          <g clipPath={`url(#${clipId})`}>
            {shown.map((s, k) => <path key={s.name} d={fill(bands[k])} fill={stacked ? s.color : `url(#${gradId}-${k})`} fillOpacity={stacked ? 0.55 : 1} data-chart-area />)}
            {shown.map((s, k) => <path key={s.name} d={top(bands[k])} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" data-chart-line />)}
            {dots}
          </g>
        ) : (
          <>
            {shown.map((s, k) => <LinePath key={s.name} d={top(bands[k])} color={s.color} delay={0} enter={enter} />)}
            {dots}
          </>
        )}
        {ends.map((e, j) => {
          const s = shown[e.k]
          if (shown.length === 1) {
            const text = model.format(s.values[e.i]!)
            const at = loneEndLabel(text, xs[e.i]!, e.pointY, e.prev, frame.innerH)
            return <text key={s.name} x={at.x} y={at.y} textAnchor="end" className="fill-foreground text-xs font-semibold tabular-nums" data-chart-label>{text}</text>
          }
          return <text key={s.name} x={xs[e.i] + 8} y={endYs[j]} dy="0.32em" className="fill-foreground-2 text-xs" data-chart-label>{fit(s.name, frame.innerW + right - xs[e.i] - NAME_PAD)}</text>
        })}
        {active !== null && (
          <Crosshair
            x={xs[active]}
            innerH={frame.innerH}
            points={shown.flatMap((s, k) => { const p = bands[k][active]; return p ? [{ name: s.name, color: s.color, y: y(p[1]) }] : [] })}
          />
        )}
        <rect width={frame.innerW} height={frame.innerH} className="fill-transparent" onPointerMove={move} data-chart-hit />
      </PlotSvg>
      <ChartTooltip tip={tip} width={width} id={tipId} />
      {!bare && <Said text={said} />}
    </>
  )
}
