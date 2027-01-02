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
import { allIntegers, bandsOf, barPath, extentOf, type Frame, frameOf, leftFor, listOf, MAX_DIRECT_LABELS, PAD, type Rect, segmentIntersectsRect } from './geometry'
import { LinePath } from './line-area'
import { keyedIndex, Said } from './keys'
import { type ChartModel, type ChartSeries, isLineSeries } from './model'
import { barDelay, GROW, LINE_AFTER_BARS_S, SNAP, useEntered } from './motion'
import { valueAxis } from './ticks'
import { ChartTooltip, tipWords } from './tooltip'
import { CHAR_W, xWords } from './x'

/** Value labels on bars only while the categories are few enough to read them all. */
const MAX_LABELLED_CATEGORIES = 12
/** Sideways bars: the longest a category label column gets, as a share of the width. */
const MAX_LABEL_SHARE = 0.35
/** Between a sideways bar's label and the plot: the label's 8 px offset and a little air on the svg's left edge. */
const LABEL_GAP = 10
/** bklit's round cap, at most this many pixels. */
const MAX_RADIUS = 6
/**
 * Past this many bars they're drawn without Motion. On a 640 px card each bar is then under 2 px across, too thin for
 * its grow to read, and a tween per bar (8,000 at the row and series limits) would hold the main thread through the entry.
 */
const MAX_MOVING_BARS = 400

interface Bar { key: string; series: ChartSeries; i: number; base: number; end: number; at: number; w: number; r: number; delay: number }

interface LineSeg { x1: number; y1: number; x2: number; y2: number }

/** A text label's height (text-xs) and the gap it keeps from the bar's end. */
const LABEL_H = 12
const VALUE_GAP = 6
/** Extra space kept between a label's box and a line point or segment. */
const LINE_CLEAR = 2

/**
 * Where an upright bar's value or stack total sits: above (or below) the bar's end, lifted above any line series that
 * would run through it, or dropped when there is no room left in the plot for the lifted label.
 */
function uprightLabel(text: string, at: number, end: number, out: number, segments: readonly LineSeg[], innerH: number): { y: number; dy?: '0.8em' } | null {
  const width = Math.ceil(text.length * CHAR_W)
  const left = at - width / 2
  const right = at + width / 2
  const y = end - out * VALUE_GAP
  const dyShift = out < 0 ? 0.8 * LABEL_H : 0
  const baseline = y + dyShift
  const box: Rect = { left, top: baseline - LABEL_H, right, bottom: baseline }
  const hit = (b: Rect) => segments.some(s => segmentIntersectsRect(s.x1, s.y1, s.x2, s.y2, { left: b.left - LINE_CLEAR, top: b.top - LINE_CLEAR, right: b.right + LINE_CLEAR, bottom: b.bottom + LINE_CLEAR }))
  if (!hit(box)) return out > 0 ? { y } : { y, dy: '0.8em' }
  if (out > 0) {
    let topY = Infinity
    for (const s of segments) {
      if (Math.max(s.x1, s.x2) < left - LINE_CLEAR || Math.min(s.x1, s.x2) > right + LINE_CLEAR) continue
      const xa = Math.max(left - LINE_CLEAR, Math.min(s.x1, s.x2))
      const xb = Math.min(right + LINE_CLEAR, Math.max(s.x1, s.x2))
      const yAt = (x: number) => (s.x2 === s.x1 ? Math.min(s.y1, s.y2) : s.y1 + (s.y2 - s.y1) * ((x - s.x1) / (s.x2 - s.x1)))
      topY = Math.min(topY, yAt(xa), yAt(xb))
    }
    if (!Number.isFinite(topY)) return { y }
    const next = topY - LINE_CLEAR - 2
    return next - LABEL_H < -PAD.top ? null : { y: next }
  }
  let bottomY = -Infinity
  for (const s of segments) {
    if (Math.max(s.x1, s.x2) < left - LINE_CLEAR || Math.min(s.x1, s.x2) > right + LINE_CLEAR) continue
    const xa = Math.max(left - LINE_CLEAR, Math.min(s.x1, s.x2))
    const xb = Math.min(right + LINE_CLEAR, Math.max(s.x1, s.x2))
    const yAt = (x: number) => (s.x2 === s.x1 ? Math.max(s.y1, s.y2) : s.y1 + (s.y2 - s.y1) * ((x - s.x1) / (s.x2 - s.x1)))
    bottomY = Math.max(bottomY, yAt(xa), yAt(xb))
  }
  if (!Number.isFinite(bottomY)) return { y, dy: '0.8em' }
  const nextBaseline = bottomY + LINE_CLEAR + 2 + LABEL_H
  return nextBaseline > innerH + 4 ? null : { y: nextBaseline - dyShift, dy: '0.8em' }
}

/** `enter`: grow from the baseline with the stagger (the chart's first render); otherwise go straight to the new shape. */
function BarMark({ bar, zero, horizontal, enter }: { bar: Bar; zero: number; horizontal: boolean; enter: boolean }) {
  return (
    <m.path
      fill={bar.series.color}
      data-chart-bar={bar.series.name}
      initial={enter ? { d: barPath(zero, zero, bar.at, bar.w, 0, horizontal) } : false}
      animate={{ d: barPath(bar.base, bar.end, bar.at, bar.w, bar.r, horizontal) }}
      transition={enter ? { ...GROW, delay: bar.delay } : SNAP}
    />
  )
}

export function Bars({ model, shown, width, height, still, bare }: { model: ChartModel; shown: ChartSeries[]; width: number; height: number; still: boolean; bare: boolean }) {
  const tipId = useId()
  const entered = useEntered()
  const [active, setActive] = useState<number | null>(null)
  const [said, setSaid] = useState('')
  const words = useMemo(() => xWords(model), [model])
  const n = model.x.values.length
  const horizontal = !!model.horizontal
  const integer = useMemo(() => allIntegers(shown), [shown])
  const barSeries = useMemo(() => shown.filter(s => !isLineSeries(model, s)), [model, shown])
  const lineSeries = useMemo(() => shown.filter(s => isLineSeries(model, s)), [model, shown])
  const stacked = !!model.stacked && barSeries.length > 1
  const bands = useMemo(() => bandsOf(barSeries, n, stacked), [barSeries, n, stacked])
  const lineBands = useMemo(() => bandsOf(lineSeries, n, false), [lineSeries, n])
  const axis = useMemo(() => {
    const [lo, hi] = extentOf(bands, true)
    const [llo, lhi] = lineSeries.length ? extentOf(lineBands, false) : [lo, hi]
    return valueAxis(Math.min(lo, llo), Math.max(hi, lhi), true, integer)
  }, [bands, lineBands, lineSeries.length, integer])
  const tickLabels = axis.ticks.map(model.format)

  // Value labels: each bar's value, or a stack's total, at its end, when every one of them fits its bar.
  const labelValues: (number | null)[][] = stacked
    ? [Array.from({ length: n }, (_, i) => (barSeries.some(s => s.values[i] !== null) ? barSeries.reduce((t, s) => t + (s.values[i] ?? 0), 0) : null))]
    : barSeries.map(s => s.values)
  const labelTexts = labelValues.map(vs => vs.map(v => (v === null ? '' : model.format(v))))
  const longest = Math.max(0, ...labelTexts.flat().map(t => t.length)) * CHAR_W
  // Sideways, the category column is as wide as its longest label up to its share of the width; YLabels cuts the rest.
  const left = bare ? 0 : horizontal ? Math.min(Math.ceil(Math.max(...words.axis.map(l => l.length)) * CHAR_W) + LABEL_GAP, Math.round(width * MAX_LABEL_SHARE)) : leftFor(tickLabels)
  const wantLabels = !bare && barSeries.length <= MAX_DIRECT_LABELS && n <= MAX_LABELLED_CATEGORIES
  const right = bare ? 0 : horizontal && wantLabels ? Math.ceil(longest) + 14 : PAD.right
  // Where a value label hangs from, on the value axis: its bar's data end, or the far end of its side of the stack.
  const labelEnd = (v: number, i: number) => (stacked ? bands.reduce((e, b) => (b[i] ? (v < 0 ? Math.min(e, b[i]![1]) : Math.max(e, b[i]![1])) : e), 0) : v)
  // A negative label runs left from its bar's end. Where that would pass the plot's edge, the plot gives up what's
  // missing, and since that also moves the bar's end (`f` of the way along the plot), the room solves for both.
  const [lo, hi] = axis.domain
  const plotW = width - left - right
  const labelRoom = horizontal && wantLabels
    ? Math.ceil(Math.max(0, ...labelValues.flatMap((vs, k) => vs.map((v, i) => {
      if (v === null || v >= 0) return 0
      const f = (labelEnd(v, i) - lo) / (hi - lo)
      return (labelTexts[k][i]!.length * CHAR_W + VALUE_GAP - f * plotW) / (1 - f)
    }))))
    : 0
  const frame: Frame = frameOf(width, height, left + labelRoom, right)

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
  const moving = !still && bars.length <= MAX_MOVING_BARS
  const centre = (i: number) => band(i)! + band.bandwidth() / 2
  const centres = Array.from({ length: n }, (_, i) => centre(i))
  const linePath = (b: ([number, number] | null)[]) => line<[number, number] | null>().defined(p => p !== null).x((_, i) => centres[i]).y(p => value(p![1])).curve(curveMonotoneX)(b) ?? ''
  const lineSegments: LineSeg[] = !horizontal && showLabels && lineSeries.length > 0
    ? lineBands.flatMap(b => b.flatMap((p, i) => {
      const prev = i > 0 ? b[i - 1] : null
      return p && prev ? [{ x1: centres[i - 1]!, y1: value(prev[1]), x2: centres[i]!, y2: value(p[1]) }] : []
    }))
    : []

  const tipAt = (i: number) => ({
    x: horizontal ? frame.left + frame.innerW / 2 : frame.left + centre(i),
    y: horizontal ? PAD.top + centre(i) : PAD.top,
    title: words.title[i],
    rows: shown.map(s => ({ name: s.name, color: s.color, line: isLineSeries(model, s), value: s.values[i] === null ? 'No data' : model.format(s.values[i]!) })),
  })
  const tip = active === null ? null : tipAt(active)

  return (
    <>
      <PlotSvg
        frame={frame}
        label={`Bar chart of ${listOf(shown.map(s => s.name))}, ${words.title[0]} to ${words.title[n - 1]}`}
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
        {active !== null && (
          <rect
            aria-hidden
            className="fill-fill"
            rx={4}
            {...(horizontal ? { x: 0, width: frame.innerW, y: band(active)!, height: band.bandwidth() } : { y: 0, height: frame.innerH, x: band(active)!, width: band.bandwidth() })}
            data-chart-column
          />
        )}
        {!bare && <ValueGrid frame={frame} scale={value} ticks={axis.ticks} format={model.format} along={horizontal ? 'x' : 'y'} />}
        {bare ? null : horizontal ? <YLabels ys={centres} labels={words.axis} step={band.step()} room={left - LABEL_GAP} offset={labelRoom} /> : <XLabels frame={frame} xs={centres} labels={words.axis} />}
        {moving
          ? bars.map(bar => <BarMark key={bar.key} bar={bar} zero={zero} horizontal={horizontal} enter={!entered} />)
          : bars.map(bar => <path key={bar.key} d={barPath(bar.base, bar.end, bar.at, bar.w, bar.r, horizontal)} fill={bar.series.color} data-chart-bar={bar.series.name} />)}
        {showLabels && labelValues.flatMap((vs, k) => vs.map((v, i) => {
          if (v === null) return null
          const at = band(i)! + (stacked ? 0 : inner(k)!) + w / 2
          const end = value(labelEnd(v, i))
          const out = v < 0 ? -1 : 1
          if (horizontal) {
            return <text key={`${k}:${i}`} x={end + out * VALUE_GAP} y={at} dy="0.32em" textAnchor={out > 0 ? 'start' : 'end'} className="fill-foreground-2 text-xs tabular-nums" data-chart-label>{labelTexts[k][i]}</text>
          }
          const placed = uprightLabel(labelTexts[k][i]!, at, end, out, lineSegments, frame.innerH)
          return placed && <text key={`${k}:${i}`} x={at} y={placed.y} dy={placed.dy} textAnchor="middle" className="fill-foreground-2 text-xs tabular-nums" data-chart-label>{labelTexts[k][i]}</text>
        }))}
        {lineSeries.map((s, k) => <LinePath key={s.name} d={linePath(lineBands[k])} color={s.color} delay={LINE_AFTER_BARS_S} enter={!still && !entered} />)}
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
      {!bare && <Said text={said} />}
    </>
  )
}
