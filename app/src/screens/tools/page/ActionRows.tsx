// The parts both kinds of connector build their Permissions from: a group (Reads or Changes, with its count and level) and
// an action's row, which opens to its details. What a row says and what a level saves is the caller's (Permissions.tsx for
// a connection, ShopifyPermissions.tsx for Shopify).
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button, Icon } from '../../../ui'
import { DetailSection } from '../../../ui/detail'
import { GROUP_TITLE, LEVEL_TONE, LEVELS, levelLook } from './levels'
import type { GroupLevel, Kind, Level } from './levels'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'

export const CARD = 'rounded-2xl border border-border bg-card'

/** Always one name for a group's switch: "Permission for all reads", or for the matches while a search is on. */
const groupLabel = (kind: Kind, searching: boolean): string => `Permission for ${searching ? 'matching' : 'all'} ${GROUP_TITLE[kind].toLowerCase()}`

/**
 * One group: its title and count, its level (a switch for every action in it, or the level in words when `onPick` is
 * absent), then its rows and "Show all" when it folds. A card on the page; `flush` inside the connect review's own box.
 */
export function ActionGroup({ kind, count, level, busy, onPick, notes, scope, fold, flush = false, children }: {
  kind: Kind
  /** "6", or "2 of 5" while a search is on. */
  count: string
  /** Null: no action in it has a level now, so the group shows none. */
  level: GroupLevel | null
  busy: boolean; onPick?: ((l: Level) => void) | undefined; notes?: LevelNotes | undefined
  /** While a search is on: what the switch sets ("For 5 matches"), and the line heard with it. */
  scope?: { label: string; note: string } | undefined
  /** The group hides its later rows: how many there are in all, and whether they show. */
  fold?: { total: number; all: boolean; toggle: () => void } | undefined
  flush?: boolean; children: ReactNode
}) {
  const id = useId()
  const Heading = flush ? 'h3' : 'h2'
  return (
    <section aria-labelledby={id} data-permission-group={kind} data-level={level ?? undefined} className={cn(flush && 'border-t border-divider')}>
      {/* The switch sits over the rows' switches: right of it are a row's arrow (32px), its gap and the row's inset. */}
      <div className={cn('flex min-h-8 items-center gap-3 pr-14', flush ? 'pt-3 pb-1 pl-4.5' : 'mb-2.5')}>
        <Heading id={id} className="min-w-0 flex-1 text-md font-medium">{GROUP_TITLE[kind]} <span className="ml-0.5 font-normal text-muted-foreground tabular-nums">{count}</span></Heading>
        {level !== null && (onPick === undefined ? <LevelText level={level} /> : <>
          {scope !== undefined && <span data-search-scope className="flex-none text-sm text-muted-foreground">{scope.label}</span>}
          <span className="flex-none text-sm text-muted-foreground">{levelLook(level).label}</span>
          <LevelSwitch value={level} label={groupLabel(kind, scope !== undefined)} busy={busy} onPick={onPick} notes={notes} describedBy={scope !== undefined ? `${id}-scope` : undefined} />
          {scope !== undefined && <span id={`${id}-scope`} hidden>{scope.note}</span>}
        </>)}
      </div>
      <div className={cn(!flush && CARD)}>
        <ul id={`${id}-rows`} className="m-0 list-none p-0">{children}</ul>
        {fold !== undefined && (
          <div className={cn('border-t border-divider py-1.5', flush ? 'pl-4.5' : 'pl-5')}>
            <Button variant="link" size="sm" className="h-8 text-sm text-foreground-3" aria-expanded={fold.all} aria-controls={`${id}-rows`} onClick={fold.toggle}>
              {fold.all ? 'Show fewer' : `Show all ${fold.total}`}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

/** One action: its name and tag, a line on what it does, its level at the end and an arrow that opens `detail`. */
export function ActionRow({ hooks, title, tag, text, warn, note, end, detail, what, lazy = false, flush = false }: {
  /** The row's data attributes, its key and level for tests. */
  hooks: Record<`data-${string}`, string | undefined>
  title: ReactNode; tag?: 'New' | 'Changed' | null
  text: ReactNode
  /** Amber words at the end of the line, each with its test hook. */
  warn?: readonly { hook: `data-${string}`; text: string }[]
  /** Why the action is back in a review, on the row's whole width. */
  note?: string | null
  end: ReactNode
  detail?: ReactNode
  /** What the arrow opens, in its name: "limits for Refund orders". */
  what?: string
  /** Its list is long: laid out only once near the screen. */
  lazy?: boolean
  flush?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const inset = flush ? 'pl-4.5' : 'pl-5'
  return (
    <li {...hooks} className={cn('border-t border-divider first:border-t-0', lazy && 'skip-offscreen')}>
      {/* The end is centred on the first two lines, so a text opened under Show more never moves the switch. */}
      <div className={cn('flex items-start gap-3 py-2.75 pr-3', inset)}>
        <div className="flex min-h-10.5 min-w-0 flex-1 flex-col justify-center">
          <div className="flex min-w-0 items-center gap-2">
            <span className="line-clamp-2 min-w-0 text-base font-strong wrap-anywhere">{title}</span>
            {tag != null && <Badge variant={tag === 'New' ? 'brand' : 'warning'} data-action-tag={tag} className="flex-none">{tag}</Badge>}
          </div>
          <div data-permission-text className="flex min-w-0 items-baseline gap-1.5 text-sm text-pretty text-muted-foreground">
            {text}
            {warn?.map(w => <span key={w.text} {...{ [w.hook]: '' }} className="flex-none text-warning-text">{w.text}</span>)}
          </div>
        </div>
        <div className="flex h-10.5 flex-none items-center gap-3">
          {end}
          {detail === undefined ? <span className="size-8" /> : (
            <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${open ? 'Hide' : 'Show'} ${what}`}
              onClick={() => setOpen(o => !o)} className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent">
              <Icon name="expand_more" size={18} className={cn('transition-transform', open && 'rotate-180')} />
            </button>
          )}
        </div>
      </div>
      {note != null && <p data-note className={cn('m-0 -mt-1 pr-3 pb-2.5 text-sm text-pretty text-warning-text', inset)}>{note}</p>}
      {open && <div id={id} data-permission-detail className={cn('pr-5 pb-4', inset)}>{detail}</div>}
    </li>
  )
}

/** The rail beside Permissions: the three levels in words, and for a Member who sets them. `asksFirst`: what Ask first means where a change can also go without asking. */
export function LevelLegend({ ask, asksFirst }: { ask: string | null; asksFirst?: string | undefined }) {
  return (
    <DetailSection title="What each one means">
      <ul className="flex flex-col gap-4">
        {LEVELS.map(l => (
          <li key={l.level} className="flex gap-2.75">
            <Icon name={l.icon} size={20} className={cn('mt-0.5 flex-none', LEVEL_TONE[l.level])} />
            <div>
              <div className="text-base font-strong">{l.label}</div>
              <div className="text-sm text-pretty text-muted-foreground">{l.level === 'approve' ? asksFirst ?? l.means : l.means}</div>
            </div>
          </li>
        ))}
      </ul>
      {ask !== null && <p data-levels-ask className="mt-4 text-sm text-pretty text-muted-foreground">An admin chooses these. {ask}</p>}
    </DetailSection>
  )
}
