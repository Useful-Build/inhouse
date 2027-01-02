// Checking now: the store check is reading the brand's tools. One live card lists each tool (read, being read, next, or
// skipped with why) and how many problems it has found so far, with two dimmed cards turned toward it either side. The
// page polls while a run is live, so the rows move on their own.
import type { CheckingTool } from '../../../state/today-scene'
import { Icon, LogoTile } from '../../../ui'
import { cn } from '@/lib/utils'
import { Bar, Eyebrow, Ghost, Lead, SceneTitle, Slab, Spinner } from './parts'

/** The dimmed cards' placeholder lines, left then right (widths from the board). */
const GHOST_LINES = [
  ['w-39/50', 'w-23/25', 'w-3/5', 'w-2/5'],
  ['w-7/10', 'w-22/25', 'w-13/25', 'w-23/50'],
] as const

/** Two dimmed cards either side of the stage, turned toward the middle, with a highlight sweeping across. */
export function GhostStage({ children }: { children?: React.ReactNode }) {
  return (
    <div className="orbit-stage relative h-132.5">
      <div aria-hidden="true" className="absolute top-117.5 left-1/2 -ml-115 h-19 w-230 orbit-floor" />
      {GHOST_LINES.map((w, i) => (
        <Ghost key={i} className={cn('scene-shimmer absolute top-12.5 left-1/2 -ml-50 h-95 w-100 p-6 opacity-34', i === 0 ? 'scene-ghost-left' : 'scene-ghost-right')}>
          <Bar className="h-5 w-16" />
          <Bar className={cn('mt-4.5 h-5', w[0])} />
          <Bar className={cn('mt-2.5 h-3', w[1])} />
          <Bar className={cn('mt-2 h-3', w[2])} />
          <Bar className={cn('mt-28 h-7', w[3])} />
          <Bar className="mt-3.5 h-11 w-full rounded-xl" />
        </Ghost>
      ))}
      {children}
    </div>
  )
}

const END: Record<CheckingTool['state'], { word: string; tone: string }> = {
  done: { word: 'Read', tone: 'text-success' }, reading: { word: 'Reading now', tone: 'text-brand' },
  waiting: { word: 'Next', tone: 'text-brand' }, skipped: { word: 'Skipped', tone: 'text-warning' },
}

export function Checking({ tools, found, title, until }: {
  tools: CheckingTool[]
  /** How many problems it found so far; null when it can't say until it ends. */
  found: number | null
  /** "The 2:00 PM check". */
  title: string
  /** The check before it, whose cards stay until this one ends ("11:30 AM"); null when there was none. */
  until: string | null
}) {
  const toRead = tools.filter(t => t.state !== 'skipped')
  return (
    <GhostStage>
      <Slab label={title} data-scene-card="checking" className="absolute top-0 left-1/2 -ml-57.5 w-115 px-6 pt-5.5 pb-4.5">
        <div className="flex items-center gap-3">
          <Spinner size={18} className="text-brand" />
          <Eyebrow className="flex-1">Checking Now</Eyebrow>
          <span className="text-note text-muted-foreground tabular-nums">{toRead.filter(t => t.state === 'done').length} of {toRead.length} {toRead.length === 1 ? 'tool' : 'tools'}</span>
        </div>
        <SceneTitle className="mt-3">Reading your connected tools</SceneTitle>
        <Lead className="mt-1.25">Cards show up here when the check ends. You can ask something meanwhile.</Lead>
        <ul className="m-0 mt-3 list-none border-t border-border p-0">
          {tools.map(t => (
            <li key={t.tool} data-source={t.state} data-source-tool={t.tool} className="flex h-10.5 items-center gap-3 border-b border-border">
              <LogoTile k={t.tool} size="row" className={cn(t.state === 'skipped' && 'opacity-55')} />
              <span className="ellipsis min-w-0 flex-1"><span className="text-base font-medium">{t.name}</span><span className={cn('ml-2 text-note', t.state === 'skipped' ? 'text-warning-text' : 'text-muted-foreground')}>{t.note}</span></span>
              <span className={cn('grid size-5.5 flex-none place-items-center', END[t.state].tone)}>
                {t.state === 'done' && <Icon name="check" size={16} weight={600} />}
                {t.state === 'reading' && <Spinner size={15} />}
                {t.state === 'skipped' && <Icon name="error" size={16} />}
                {t.state === 'waiting' && <span aria-hidden="true" className="size-1.5 rounded-full bg-fill-hover" />}
                <span className="sr-only">{END[t.state].word}</span>
              </span>
            </li>
          ))}
        </ul>
        <div role="status" className="mt-3 flex items-center gap-3 text-sm text-foreground-3">
          {found !== null && (
            <span className={cn('inline-flex h-6 flex-none items-center rounded-full px-2.25 text-xs font-semibold tabular-nums', found > 0 ? 'bg-brand-tint text-brand-text' : 'bg-fill text-foreground-3')}>{found} found so far</span>
          )}
          {until && <span>The cards from {until} stay until this ends.</span>}
        </div>
      </Slab>
    </GhostStage>
  )
}
