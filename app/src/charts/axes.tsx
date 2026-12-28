// The frame of a line, area or bar chart: a recessive grid on round ticks, the value labels beside it, the x labels that
// fit under it and the baseline. Colours are the app's own tokens (the grid is the divider, the baseline the strong
// border, the words the third ink), so a chart sits in the card like the rest of the answer.
import type { ScaleLinear } from 'd3-scale'
import type { KeyboardEvent, ReactNode } from 'react'
import { type Frame, PAD } from './geometry'
import { CHAR_W, fit, spacedLabels, spacedRows } from './x'

/** From a label's centre line to its baseline, for text-xs. */
const DY = '0.32em'

/** Grid lines across the plot at each tick, with the tick's value beside it. `along` 'y' for an upright value axis. */
export function ValueGrid({ frame, scale, ticks, format, along }: { frame: Frame; scale: ScaleLinear<number, number>; ticks: number[]; format: (n: number) => string; along: 'x' | 'y' }) {
  // The line through 0 is the baseline marks grow from; with no 0 on the axis, the bottom (or left) edge is.
  const base = ticks.includes(0) ? 0 : ticks[0]
  return (
    <g aria-hidden data-chart-grid>
      {ticks.map(t => {
        const p = scale(t)
        const cls = t === base ? 'stroke-border-strong' : 'stroke-divider'
        return along === 'y' ? (
          <g key={t}>
            <line x1={0} x2={frame.innerW} y1={p} y2={p} className={cls} shapeRendering="crispEdges" />
            <text x={-8} y={p} dy={DY} textAnchor="end" className="fill-foreground-3 text-xs tabular-nums" data-chart-tick>{format(t)}</text>
          </g>
        ) : (
          <g key={t}>
            <line x1={p} x2={p} y1={0} y2={frame.innerH} className={cls} shapeRendering="crispEdges" />
            <text x={p} y={frame.innerH + 18} textAnchor="middle" className="fill-foreground-3 text-xs tabular-nums" data-chart-tick>{format(t)}</text>
          </g>
        )
      })}
    </g>
  )
}

/** The x labels that fit, each under its point; the first and last lean inward when centring would push them off the chart. */
export function XLabels({ frame, xs, labels }: { frame: Frame; xs: number[]; labels: string[] }) {
  const kept = spacedLabels(xs, labels)
  return (
    <g aria-hidden>
      {kept.map(i => {
        const half = (labels[i].length * CHAR_W) / 2
        const anchor = xs[i] - half < -frame.left ? 'start' : xs[i] + half > frame.innerW + frame.right ? 'end' : 'middle'
        const x = anchor === 'start' ? Math.max(xs[i] - half, -frame.left) : anchor === 'end' ? Math.min(xs[i] + half, frame.innerW + frame.right) : xs[i]
        return <text key={i} x={x} y={frame.innerH + 18} textAnchor={anchor} className="fill-foreground-3 text-xs" data-chart-x>{labels[i]}</text>
      })}
    </g>
  )
}

/**
 * Category labels left of sideways bars, centred on each bar's band: as many as fit down the axis (`step` px a row),
 * each cut to the `room` px of the column so none runs off the svg. `offset`: how far left of the plot the column ends.
 */
export function YLabels({ ys, labels, step, room, offset }: { ys: number[]; labels: string[]; step: number; room: number; offset: number }) {
  return (
    <g aria-hidden>
      {spacedRows(labels.length, step).map(i => <text key={i} x={-8 - offset} y={ys[i]} dy={DY} textAnchor="end" className="fill-foreground-3 text-xs" data-chart-x>{fit(labels[i], room)}</text>)}
    </g>
  )
}

/**
 * The plot's svg: a focus stop whose name says what's drawn. Key, pointer and focus handlers come from the chart.
 */
export function PlotSvg({ frame, label, tipId, tipShown, onFocus, onBlur, onKeyDown, onPointerLeave, children }: {
  frame: Frame
  label: string
  tipId: string
  tipShown: boolean
  onFocus: () => void
  onBlur: () => void
  onKeyDown: (e: KeyboardEvent<SVGSVGElement>) => void
  onPointerLeave: () => void
  children: ReactNode
}) {
  return (
    <svg
      width={frame.width}
      height={frame.height}
      role="img"
      aria-label={label}
      aria-describedby={tipShown ? tipId : undefined}
      tabIndex={0}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      onPointerLeave={onPointerLeave}
      className="block overflow-visible rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <g transform={`translate(${frame.left},${PAD.top})`}>{children}</g>
    </svg>
  )
}
