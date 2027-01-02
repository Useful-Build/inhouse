// The chart's small form: a line by day in a card that is about something else (Today's low stock card). Its words sit on
// it, with no legend, value axis, tooltip or focus stop, so a card that is dragged and turned has nothing more to reach.
// What was read is a solid line over a light fill, and the last value, still to come, is an open dot at the end of a dashed
// one: told by shape, not by colour. Straight between the days, and there from the start: nothing in it moves.
import { fmtDay } from '@/lib/format'
import { scaleLinear } from 'd3-scale'
import { area, line } from 'd3-shape'
import { useRef } from 'react'
import { display } from '../state/display'
import { type ChartModel, checkModel, xTime } from './model'
import { useElementSize } from './parent-size'
import { CHAR_W, spacedLabels } from './x'

export interface SmallForm {
  /** What the chart says, in a sentence: its text for a screen reader. */
  label: string
  /** The words beside the last value that was read, the one before the end ("20 left today"). */
  note: string
}

/** Room round the line: a dot at the top, the dates under it, clear of its open dot and with air below them (`dates`), and half the last one beside it. */
const ROOM = { top: 9, right: 32, bottom: 22, left: 6, dates: 7 }
/** The note starts this far right of its dot, this far above the line, and no higher than its own letters allow. */
const NOTE = { gap: 9, rise: 6, top: 10 }
/** The days that were read take at least this share of the width, however far off the end is. */
const READ_SHARE = 1 / 3

export function SmallLine({ model, small }: { model: ChartModel; small: SmallForm }) {
  checkModel(model)
  const box = useRef<HTMLDivElement>(null)
  const width = useElementSize(box, 'width'), height = useElementSize(box, 'height')
  return <div ref={box} data-chart={model.type} className="h-full">{width > 0 && height > 0 && <Line model={model} small={small} width={width} height={height} />}</div>
}

function Line({ model, small, width, height }: { model: ChartModel; small: SmallForm; width: number; height: number }) {
  const [series] = model.series
  const values = series!.values.filter(v => v !== null)
  if (model.series.length !== 1 || values.length !== series!.values.length || values.length < 3) throw new Error('Chart: the small form draws one series of three days or more, with no gaps.')
  const times = model.x.values.map(v => xTime('date', v))
  // No year on a date even where the days cross one: the card's own words say none either.
  const words = times.map(ms => fmtDay(ms, { timeZone: 'UTC', locale: display().locale }))
  const last = values.length - 1
  const at = last - 1
  const base = height - ROOM.bottom
  // One scale for every day, unless that squeezes the days read into a sliver: then the dashed part runs on a shorter one.
  const end = width - ROOM.right
  const even = scaleLinear().domain([times[0]!, times[last]!]).range([ROOM.left, end])
  const x = scaleLinear().domain([times[0]!, times[at]!, times[last]!]).range([ROOM.left, Math.max(even(times[at]!), ROOM.left + (end - ROOM.left) * READ_SHARE), end])
  // Right of its dot, or as far right as it fits: then over every part of the line it covers, which sits lower to make room.
  const noteX = Math.min(x(times[at]!) + NOTE.gap, width - Math.ceil(small.note.length * CHAR_W))
  const highest = Math.max(...values.filter((_, i) => i === at || (i < at && x(times[i + 1]!) >= noteX)))
  const yFrom = (top: number) => scaleLinear().domain([0, Math.max(1, ...values)]).range([base, top])
  const y = yFrom(yFrom(ROOM.top)(highest) < NOTE.top + NOTE.rise ? NOTE.top + NOTE.rise : ROOM.top)
  const points = values.map((v, i): [number, number] => [x(times[i]!), y(v)])
  const read = points.slice(0, last)
  const [px, py] = points[at]!
  const [endX, endY] = points[last]!
  // The dot's own date gives way when the three don't fit: its note says which day it is. The first date starts at its day,
  // so its middle is half its words further on.
  const dates = [0, at, last]
  const shown = spacedLabels(dates.map(i => points[i]![0] + (i === 0 ? (words[0]!.length * CHAR_W) / 2 : 0)), dates.map(i => words[i]!)).length === dates.length ? dates : [0, last]
  return (
    <svg width={width} height={height} role="img" aria-label={small.label} className="block overflow-visible">
      <line x1={0} x2={width} y1={base} y2={base} className="stroke-border-strong" shapeRendering="crispEdges" />
      <path d={area<[number, number]>().y0(base)(read) ?? ''} fill={series!.color} fillOpacity={0.1} data-chart-area />
      <path d={line()(read) ?? ''} fill="none" stroke={series!.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" data-chart-line />
      <path d={line()(points.slice(at)) ?? ''} fill="none" className="stroke-muted-foreground" strokeWidth={1.5} strokeDasharray="5 4" data-chart-ahead />
      <circle cx={endX} cy={endY} r={4} className="fill-card stroke-muted-foreground" strokeWidth={1.5} data-chart-end />
      <circle cx={px} cy={py} r={4.5} fill={series!.color} className="stroke-card" strokeWidth={2} data-chart-dot />
      <text x={noteX} y={y(highest) - NOTE.rise} className="fill-foreground text-xs font-semibold tabular-nums" data-chart-label>{small.note}</text>
      {shown.map(i => <text key={i} x={points[i]![0]} y={height - ROOM.dates} textAnchor={i === 0 ? 'start' : 'middle'} className="fill-muted-foreground text-xs" data-chart-x>{words[i]}</text>)}
    </svg>
  )
}
