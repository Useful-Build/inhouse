// The chart drawing an answer's chart card loads on demand (`React.lazy(() => import('../charts'))`): Motion, d3 and every
// chart type stay in this chunk, out of Today's first load. Nothing outside this folder may import a file inside it up
// front. Motion runs through LazyMotion with the DOM animation features only, and honours the person's reduced-motion
// setting (each mark also checks it, so geometry tweens stop too, not only transforms).
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { useMemo, useRef, useState } from 'react'
import { Bars } from './bars'
import { Funnel } from './funnel'
import { Legend } from './legend'
import { LineArea } from './line-area'
import { type ChartModel, checkModel, isLineSeries } from './model'
import { useStill } from './motion'
import { useElementWidth } from './parent-size'
import { Pie } from './pie'
import { type SmallForm, SmallLine } from './small-line'

export type { ChartModel, ChartSeries } from './model'
export { modelOfBlock } from './block-model'
export { ChartTable } from './table'

/** The drawing's height; the legend, when there is one, sits above it. Fixed, so the card never jumps as it draws. */
export const CHART_HEIGHT = 260

function Drawing({ model, height, drawn, small }: { model: ChartModel; height: number; drawn: boolean; small?: SmallForm }) {
  checkModel(model)
  const box = useRef<HTMLDivElement>(null)
  const width = useElementWidth(box)
  const reduced = useStill()
  const still = reduced || drawn
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const shown = useMemo(() => model.series.filter(s => !hidden.has(s.name)), [model, hidden])
  const toggle = (name: string) => setHidden(h => {
    const next = new Set(h)
    if (!next.delete(name)) next.add(name)
    return next
  })
  const cartesian = model.type === 'line' || model.type === 'area' || model.type === 'bar'
  const plot = { model, shown, width, height, still }
  return (
    <div data-chart={model.type}>
      {cartesian && model.series.length >= 2 && (
        <Legend entries={model.series.map(s => ({ name: s.name, color: s.color, line: isLineSeries(model, s) }))} hidden={hidden} onToggle={toggle} />
      )}
      <div ref={box} className="relative w-full" style={{ height }}>
        {width > 0 && (
          small ? <SmallLine model={model} small={small} width={width} height={height} />
            : model.type === 'bar' ? <Bars {...plot} />
            : model.type === 'pie' ? <Pie {...plot} hidden={hidden} onToggle={toggle} />
              : model.type === 'funnel' ? <Funnel model={model} width={width} height={height} still={still} />
                : <LineArea {...plot} />
        )}
      </div>
    </div>
  )
}

/**
 * `drawn`: this chart was drawn before in this page (an answer mounted again, the enlarged window), so it starts in
 * place: the entrance plays once, when a finished chart first draws. `small`: one line with its words on it and nothing to
 * press or point at, for a card that isn't about the chart (small-line.tsx).
 */
export default function Chart({ model, height = CHART_HEIGHT, drawn = false, small }: { model: ChartModel; height?: number; drawn?: boolean; small?: SmallForm }) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <Drawing model={model} height={height} drawn={drawn} small={small} />
      </MotionConfig>
    </LazyMotion>
  )
}
