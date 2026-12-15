// Checking now: the morning check is reading the store. One live card lists each source it reads (read, being read,
// next) and how many problems it has found so far, with two dimmed cards turned toward it either side. The page polls
// while a run is live, so the rows move on their own.
import type { TodayProgress } from '../../../../shared/contract/today'
import { TOOL_NAMES } from '../../../../shared/picks'
import { Icon, LogoTile } from '../../../ui'
import { cn } from '@/lib/utils'
import { Bar, Eyebrow, Ghost, Lead, SceneTitle, Slab, Spinner } from './parts'

const toolName = (k: string): string => (Object.hasOwn(TOOL_NAMES, k) ? TOOL_NAMES[k as keyof typeof TOOL_NAMES] : k.charAt(0).toUpperCase() + k.slice(1))

/** The dimmed cards' placeholder lines, left then right (widths from the board). */
const GHOST_LINES = [
  ['w-39/50', 'w-23/25', 'w-3/5', 'w-2/5'],
  ['w-7/10', 'w-22/25', 'w-13/25', 'w-23/50'],
] as const

/** Two dimmed cards either side of the stage, turned toward the middle, with a highlight sweeping across. */
export function GhostStage({ children }: { children?: React.ReactNode }) {
  return (
    <div className="orbit-stage relative h-117.5">
      <div aria-hidden="true" className="absolute top-100 left-1/2 -ml-115 h-19 w-230 orbit-floor" />
      {GHOST_LINES.map((w, i) => (
        <Ghost key={i} className={cn('scene-shimmer absolute top-7.5 left-1/2 -ml-50 h-95 w-100 p-6 opacity-38', i === 0 ? 'scene-ghost-left' : 'scene-ghost-right')}>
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

export function Checking({ progress }: { progress: TodayProgress }) {
  const read = progress.sources.filter(s => s.state === 'done').length
  const found = progress.found
  return (
    <GhostStage>
      <Slab label="The morning check" data-scene-card="checking" className="absolute top-4.5 left-1/2 -ml-55 w-110 px-6 pt-6 pb-5">
        <div className="flex items-center gap-3">
          <Spinner size={18} className="text-brand" />
          <Eyebrow>CHECKING NOW</Eyebrow>
          <span className="text-note text-muted-foreground tabular-nums">{read} of {progress.sources.length}</span>
        </div>
        <SceneTitle className="mt-3.5">Reading your store</SceneTitle>
        <Lead className="mt-1.5">Cards land here as I find them. You can ask something meanwhile.</Lead>
        <ul className="m-0 mt-4 list-none border-t border-border p-0">
          {progress.sources.map((s, i) => {
            const name = toolName(s.tool)
            const note = s.state === 'done' ? s.reads ?? name : s.state === 'reading' ? `${name}, reading` : name
            return (
              <li key={`${s.tool}-${s.label}-${i}`} data-source={s.state} className="flex h-11.5 items-center gap-3 border-b border-border">
                <LogoTile k={s.tool} size="row" />
                <span className="min-w-0 flex-1"><span className="text-base font-medium">{s.label}</span><span className="ml-2 text-note text-muted-foreground">{note}</span></span>
                <span className={cn('grid size-5.5 flex-none place-items-center', s.state === 'done' ? 'text-success' : 'text-brand')}>
                  {s.state === 'done' && <Icon name="check" size={16} weight={600} />}
                  {s.state === 'reading' && <Spinner size={15} />}
                  {s.state === 'waiting' && <span aria-hidden="true" className="size-1.5 rounded-full bg-fill-hover" />}
                  <span className="sr-only">{s.state === 'done' ? 'Read' : s.state === 'reading' ? 'Reading now' : 'Next'}</span>
                </span>
              </li>
            )
          })}
        </ul>
        <div role="status" className="mt-3.5 flex items-center gap-3 text-sm text-foreground-3">
          {found !== null && (
            <span className="inline-flex h-6 items-center rounded-full bg-destructive-tint px-2.25 text-xs font-semibold text-destructive-text tabular-nums">{found} found</span>
          )}
          <span>{found === null ? 'Cards show here when the check ends.' : found === 0 ? 'Nothing so far.' : 'They show as cards when the check ends.'}</span>
        </div>
      </Slab>
    </GhostStage>
  )
}
