// The helper rows (Wasim's pick 2026-12-13, version A with the spark): under the status line while a helper works, and
// at the top of the steps row's list once the turn ended. Each row: a 22px glyph box (a twinkling spark while it works,
// then a check, a warning or a stop), the helper's name (the main agent's own words, shown only as text) with its kind
// word, and a second line with its newest step and its seconds, or how it ended. A row that comes in while the list is
// open fades up (`animate-step-in`); with reduced motion nothing moves and the spark rests at full size.
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { frames } from '../../state/frame-clock'
import { useCtx } from '../../state/store'
import { Icon } from '../../ui'
import { TraceLine, TraceTitle } from '../../ui/agent'
import { WORK_WORDS, helperLine, isWorking, type HelperInfo, type HelperState, type HelperStep } from './helpers'
import { stepWords, toolOfCall } from './step-data'

const GLYPH: Readonly<Record<HelperState, { icon: string; className: string }>> = {
  working: { icon: 'spark', className: 'text-foreground-3 animate-spark motion-reduce:animate-none' },
  done: { icon: 'check', className: 'text-foreground-3' },
  failed: { icon: 'error', className: 'text-warning' },
  stopped: { icon: 'stop', className: 'text-faint' },
}

/** The browser's clock, a tick each second while `on`: a working helper's seconds (on the frames' clock). */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

export function HelperRows({ helpers, id, className }: { helpers: readonly HelperInfo[]; id?: string; className?: string }) {
  const ctx = useCtx()
  const now = useNow(helpers.some(isWorking))
  // A step's words as the status line says them: the server's "Using one of your tools" names the tool its call went to.
  const words = (s: HelperStep) => stepWords(ctx.data, s.label, s.tool === undefined ? null : toolOfCall(ctx.data, s.tool))
  // The rows there when the list opened come in with it; only a helper that starts later fades up.
  const [first] = useState(() => new Set(helpers.map(h => h.id)))
  return (
    <ul id={id} data-helpers className={cn('grid gap-2.25', className)}>
      {helpers.map(h => {
        const line = helperLine(h, now, frames, words)
        const g = GLYPH[h.state]
        const quiet = h.state === 'done' || h.state === 'stopped'
        return (
          <li key={h.id} data-helper={h.state} className={cn('flex min-w-0 items-start gap-2.5', !first.has(h.id) && 'animate-step-in motion-reduce:animate-none')}>
            <span aria-hidden="true" className={cn('grid size-5.5 flex-none place-items-center', g.className)}>
              <Icon name={g.icon} size={16} weight={400} />
            </span>
            <div className="flex min-w-0 flex-col">
              <div className="flex min-w-0 items-baseline gap-1.5 leading-5.5">
                <span data-helper-name className={cn('ellipsis min-w-0 text-base', quiet ? 'font-book text-muted-foreground' : 'font-medium text-foreground')}>{h.name}</span>
                <span className="flex-none text-xs text-muted-foreground">{WORK_WORDS[h.work]}</span>
              </div>
              <TraceLine status={h.state === 'working' ? 'running' : undefined} className="gap-1.5 text-sm leading-4.5 text-muted-foreground">
                <TraceTitle data-helper-step className={cn(h.state === 'failed' && 'text-destructive-text')}>{line.text}</TraceTitle>
                {/* A real space before the dot, so the row reads "Done · 7s", not "Done· 7s" (the gap is the line's own). */}
                {line.secs !== null && <span className="flex-none tabular-nums">{' · '}{line.secs}</span>}
              </TraceLine>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
