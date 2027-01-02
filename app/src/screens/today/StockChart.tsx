// The room between a card's facts and its number: spare, or the low stock card's line. The line's words and drawing load with
// the first such card, outside Today's first load; until then the card holds its room, so nothing moves when it comes in.
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import type { Problem } from '../../agent'
import { dateOn } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { cn } from '@/lib/utils'
import { hasLine } from './has-line'
import type { StockLineProps } from './StockLine'

function NotLoaded({ onFail }: StockLineProps): ReactNode {
  useEffect(onFail, [onFail])
  return null
}
const StockLine = lazy(() => Promise.all([import('./StockLine'), import('../../charts')]).then(([{ lineWith }, { default: Chart }]) => ({ default: lineWith(Chart) })).catch((e: unknown) => {
  console.error("Inhouse: could not load a card's chart.", e)
  return { default: NotLoaded }
}))

/**
 * The line is as tall as the room is. 46px is the least it reads in; a card with less to spare has none (card-lines.ts), and
 * neither has one whose line can't be loaded or drawn.
 */
export function CardRoom({ p }: { p: Problem }) {
  const [failed, setFailed] = useState(false)
  const onFail = () => setFailed(true)
  const line = !failed && hasLine(p, dateOn(nowOf(), display()))
  return (
    <div data-card-room className={cn('min-h-2 flex-1', line && 'relative flex flex-col card-chart:min-h-11.5')}>
      {line && <div data-card-chart className="min-h-0 flex-1"><Suspense fallback={null}><StockLine p={p} onFail={onFail} /></Suspense></div>}
    </div>
  )
}
