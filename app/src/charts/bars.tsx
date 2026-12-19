// Bar charts: grouped or stacked, upright or sideways, with a line series drawn over upright bars on the same axis.
// Adapted from bklit-ui's bar.tsx and series-bar-layout.ts (MIT, see LICENSE-bklit-ui): each bar grows from the baseline
// with bklit's stagger (the delays spread over 40% of the entry), round data ends capped at half the bar's width, a gap
// between grouped bars, and a line over bars drawn once they're on their way. Changed from bklit: only the data end is
// rounded (the base stays square on the axis), a stack has a hairline between its parts, a null is no bar, the axis
// always starts at 0, and the hover shows the whole category (every bar and the line), so a thin bar is still easy to read.
import { scaleBand, scaleLinear } from 'd3-scale'
import { curveMonotoneX, line } from 'd3-shape'
import * as m from 'motion/react-m'
import { useId, useMemo, useState } from 'react'
import { PlotSvg, ValueGrid, XLabels, YLabels } from './axes'
import { bandsOf, barPath, extentOf, type Frame, frameOf, leftFor, listOf, MAX_DIRECT_LABELS, PAD } from './geometry'
import { LinePath } from './line-area'
import { type ChartModel, type ChartSeries, isLineSeries } from './model'
import { barDelay, GROW, LINE_AFTER_BARS_S } from './motion'
import { valueAxis } from './ticks'
import { ChartTooltip } from './tooltip'
import { CHAR_W, xWords } from './x'

/** Value labels on bars only while the categories are few enough to read them all. */
const MAX_LABELLED_CATEGORIES = 12
/** Sideways bars: the longest a category label column gets, as a share of the width. */
const MAX_LABEL_SHARE = 0.35
/** bklit's round cap, at most this many pixels. */
const MAX_RADIUS = 6

interface Bar { key: string; series: ChartSeries; i: number; base: number; end: number; at: number; w: number; r: number; delay: number }

function BarMark({ bar, zero, horizontal, still }: { bar: Bar; zero: number; horizontal: boolean; still: boolean }) {
  return (
    <m.path
      fill={bar.series.color}
      data-chart-bar={bar.series.name}
      initial={still ? false : { d: barPath(zero, zero, bar.at, bar.w, 0, horizontal) }}
      animate={{ d: barPath(bar.base, bar.end, bar.at, bar.w, bar.r, horizontal) }}
      transition={{ ...GROW, delay: still ? 0 : bar.delay }}
    />
  )
}

export function Bars({ model, shown, width, height, still }: { model: ChartModel; shown: ChartSeries[]; width: number; height: number; still: boolean }) {
  const tipId = useId()
  const [active, setActive] = useState<number | null>(null)
  const words = useMemo(() => xWords(model), [model])
  const n = model.x.values.length
  const horizontal = !!model.horizontal
  const barSeries = useMemo(() => shown.filter(s => !isLineSeries(model, s)), [model, shown])
  const lineSeries = useMemo(() => shown.filter(s => isLineSeries(model, s)), [model, shown])
  const stacked = !!model.stacked && barSeries.length > 1
  const bands = useMemo(() => bandsOf(barSeries, n, stacked), [barSeries, n, stacked])
  const lineBands = useMemo(() => bandsOf(lineSeries, n, false), [lineSeries, n])
  const axis = useMemo(() => {
    const [lo, hi] = extentOf(bands, true)
    const [llo, lhi] = lineSeries.length ? extentOf(lineBands, false) : [lo, hi]
    return valueAxis(Math.min(lo, llo), Math.max(hi, lhi), true)
  }, [bands, lineBands, lineSeries.length])
  const tickLabels = axis.ticks.map(model.format)

  // Value labels: each bar's value, or a stack's total, at its end, when every one of them fits its bar.
  const labelValues: (number | null)[][] = stacked
    ? [Array.from({ length: n }, (_, i) => (barSeries.some(s => s.values[i] !== null) ? barSeries.reduce((t, s) => t + (s.values[i] ?? 0), 0) : null))]
    : barSeries.map(s => s.values)
  const labelTexts = labelValues.map(vs => vs.map(v => (v === null ? '' : model.format(v))))
  const longest = Math.max(0, ...labelTexts.flat().map(t => t.length)) * CHAR_W
  const left = horizontal ? Math.min(Math.ceil(Math.max(...words.axis.map(l => l.length)) * CHAR_W) + 10, Math.round(width * MAX_LABEL_SHARE)) : leftFor(tickLabels)
  const wantLabels = barSeries.length <= MAX_DIRECT_LABELS && n <= MAX_LABELLED_CATEGORIES
  const frame: Frame = frameOf(width, height, left, horizontal && wantLabels ? Math.ceil(longest) + 14 : PAD.right)

  const along = horizontal ? frame.innerW : frame.innerH
  const across = horizontal ? frame.innerH : frame.innerW
  const value = scaleLinear().domain(axis.domain).range(horizontal ? [0, along] : [along, 0])
  const band = scaleBand<number>().domain(Array.from({ length: n }, (_, i) => i)).range([0, across]).paddingInner(0.2).paddingOuter(0.1)
  const groups = stacked ? 1 : barSeries.length
  const inner = scaleBand<number>().domain(Array.from({ length: groups }, (_, k) => k)).range([0, band.bandwidth()]).paddingInner(groups > 1 ? 0.08 : 0)
  const w = inner.bandwidth()
  const zero = value(0)
  const radius = Math.min(MAX_RADIUS, w / 2)
  const showLabels = wantLabels && (horizontal || longest <= w + 4)

  // The outermost part of a stack on each side of 0 keeps the round end; the parts inside it end square, a pixel short.
  const outer = (i: number, k: number, sign: number) => !stacked || !bands.some((b, j) => j > k && b[i] && Math.sign(b[i]![1] - b[i]![0]) === sign && b[i]![1] !== b[i]![0])
  const bars: Bar[] = bands.flatMap((b, k) => b.flatMap((p, i) => {
    if (!p || p[0] === p[1]) return []
    const sign = Math.sign(p[1] - p[0])
    const isOuter = outer(i, k, sign)
    const base = value(p[0]), endRaw = value(p[1])
    const end = isOuter ? endRaw : endRaw + (endRaw < base ? 1 : -1) * Math.min(1, Math.abs(endRaw - base) / 2)
    return [{ key: `${barSeries[k].name}:${i}`, series: barSeries[k], i, base, end, at: band(i)! + inner(stacked ? 0 : k)!, w, r: isOuter ? radius : 0, delay: barDelay(i, n) }]
  }))
  const centre = (i: number) => band(i)! + band.bandwidth() / 2
  const centres = Array.from({ length: n }, (_, i) => centre(i))
  const linePath = (b: ([number, number] | null)[]) => line<[number, number] | null>().defined(p => p !== null).x((_, i) => centres[i]).y(p => value(p![1])).curve(curveMonotoneX)(b) ?? ''

  const tip = active === null ? null : {
    x: horizontal ? frame.left + frame.innerW / 2 : frame.left + centre(active),
    y: horizontal ? PAD.top + centre(active) : PAD.top,
    title: words.title[active],
    rows: shown.map(s => ({ name: s.name, color: s.color, line: isLineSeries(model, s), value: s.values[active] === null ? 'No data' : model.format(s.values[active]!) })),
  }

  return (
    <>
      <PlotSvg
        frame={frame}
        label={`Bar chart of ${listOf(shown.map(s => s.name))}, ${words.title[0]} to ${words.title[n - 1]}`}
        tipId={tipId}
        tipShown={tip !== null}
        onFocus={() => setActive(n - 1)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {active !== null && (
          <rect
            aria-hidden
            className="fill-fill"
            rx={4}
            {...(horizontal ? { x: 0, width: frame.innerW, y: band(active)!, height: band.bandwidth() } : { y: 0, height: frame.innerH, x: band(active)!, width: band.bandwidth() })}
            data-chart-column
          />
        )}
        <ValueGrid frame={frame} scale={value} ticks={axis.ticks} format={model.format} along={horizontal ? 'x' : 'y'} />
        {horizontal ? <YLabels ys={centres} labels={words.axis} /> : <XLabels frame={frame} xs={centres} labels={words.axis} />}
        {bars.map(bar => <BarMark key={bar.key} bar={bar} zero={zero} horizontal={horizontal} still={still} />)}
        {showLabels && labelValues.flatMap((vs, k) => vs.map((v, i) => {
          if (v === null) return null
          const at = band(i)! + (stacked ? 0 : inner(k)!) + w / 2
          const end = value(stacked ? (bands.reduce((e, b) => (b[i] ? (v < 0 ? Math.min(e, b[i]![1]) : Math.max(e, b[i]![1])) : e), 0)) : v)
          const out = v < 0 ? -1 : 1
          return horizontal
            ? <text key={`${k}:${i}`} x={end + out * 6} y={at} dy="0.32em" textAnchor={out > 0 ? 'start' : 'end'} className="fill-foreground-2 text-xs tabular-nums" data-chart-label>{labelTexts[k][i]}</text>
            : <text key={`${k}:${i}`} x={at} y={end - out * 6} dy={out > 0 ? undefined : '0.8em'} textAnchor="middle" className="fill-foreground-2 text-xs tabular-nums" data-chart-label>{labelTexts[k][i]}</text>
        }))}
        {lineSeries.map((s, k) => <LinePath key={s.name} d={linePath(lineBands[k])} color={s.color} delay={LINE_AFTER_BARS_S} still={still} />)}
        {Array.from({ length: n }, (_, i) => (
          <rect
            key={i}
            className="fill-transparent"
            onPointerEnter={() => setActive(i)}
            {...(horizontal ? { x: 0, width: frame.innerW, y: band(i)! - (band.step() - band.bandwidth()) / 2, height: band.step() } : { y: 0, height: frame.innerH, x: band(i)! - (band.step() - band.bandwidth()) / 2, width: band.step() })}
            data-chart-hit={i}
          />
        ))}
      </PlotSvg>
      <ChartTooltip tip={tip} width={width} id={tipId} />
    </>
  )
}
