// The parts both kinds of connector build their Permissions from: a group (Reads or Changes, with its count and level) and
// an action's row, which opens to its details. What a row says and what a level saves is the caller's (Permissions.tsx for
// a connection, ShopifyPermissions.tsx for Shopify).
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton } from '../../../ui'
import { PANEL, PART_TITLE } from '../../../ui/detail'
import { GROUP_TITLE, LEVEL_TONE, LEVELS, levelLook } from './levels'
import type { GroupLevel, Kind, Level } from './levels'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'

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
  /** While a search is on: heard with the switch, that it sets the matches only. */
  scope?: string | undefined
  /** The group hides its later rows: how many there are in all, and whether they show. */
  fold?: { total: number; all: boolean; toggle: () => void } | undefined
  flush?: boolean; children: ReactNode
}) {
  const id = useId()
  const Heading = flush ? 'h3' : 'h2'
  return (
    <section aria-labelledby={id} data-permission-group={kind} data-level={level ?? undefined} className={cn(flush && 'border-t border-border')}>
      {/* The switch sits over the rows' switches: right of it are a row's arrow (32px), its gap and the row's inset. */}
      <div className={cn('flex min-h-8 items-center gap-3 pr-14', flush ? 'pt-3 pb-1 pl-4.5' : 'mb-2.5')}>
        <Heading id={id} className={cn(PART_TITLE, 'min-w-0 flex-1')}>{GROUP_TITLE[kind]} <span className="ml-0.75 font-normal text-muted-foreground tabular-nums">{count}</span></Heading>
        {level !== null && (onPick === undefined ? <LevelText level={level} /> : <>
          <span className="flex-none text-sm text-muted-foreground">{levelLook(level).label}</span>
          <LevelSwitch value={level} label={groupLabel(kind, scope !== undefined)} busy={busy} onPick={onPick} notes={notes} describedBy={scope !== undefined ? `${id}-scope` : undefined} />
          {scope !== undefined && <span id={`${id}-scope`} data-search-scope hidden>{scope}</span>}
        </>)}
      </div>
      <div className={cn(!flush && PANEL)}>
        <ul id={`${id}-rows`} className="m-0 list-none p-0">{children}</ul>
        {fold !== undefined && (
          <div className="border-t border-border px-2.5 py-1.5">
            <Button variant="ghost" className="font-normal text-muted-foreground" aria-expanded={fold.all} aria-controls={`${id}-rows`} onClick={fold.toggle}>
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
  warn?: readonly { hook: `data-${string}`; text: string }[] | undefined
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
    <li {...hooks} className={cn('border-t border-border first:border-t-0', lazy && 'skip-offscreen')}>
      {/* The end is centred on the first two lines, so a text opened under Show more never moves the switch. */}
      <div className={cn('flex items-start gap-3 py-2.75 pr-3', inset)}>
        <div className="flex min-h-9.75 min-w-0 flex-1 flex-col justify-center">
          <div className="flex min-w-0 items-center gap-2">
            <span className="line-clamp-2 min-w-0 text-base font-medium wrap-anywhere">{title}</span>
            {tag != null && <span data-action-tag={tag} className={cn('h-4.75 flex-none rounded-sm px-1.75 text-xs leading-4.75 font-medium', tag === 'New' ? 'bg-brand-tint text-brand-text' : 'bg-warning-tint text-warning-text')}>{tag}</span>}
          </div>
          <div data-permission-text className="flex min-w-0 items-baseline gap-1 text-sm text-pretty text-muted-foreground">
            {text}
            {warn?.map(w => <span key={w.text} className="flex-none text-warning-text"><span aria-hidden="true">· </span><span {...{ [w.hook]: '' }}>{w.text}</span></span>)}
          </div>
        </div>
        <div className="flex h-9.75 flex-none items-center gap-3">
          {end}
          {detail === undefined ? <span className="size-8" /> : (
            <IconButton icon="expand_more" size={18} label={`${open ? 'Hide' : 'Show'} ${what}`} tip={false} aria-expanded={open} aria-controls={open ? id : undefined}
              onClick={() => setOpen(o => !o)} className={cn('text-muted-foreground hover:text-foreground [&>.ms]:transition-transform [&>.ms]:duration-200', open && '[&>.ms]:rotate-180')} />
          )}
        </div>
      </div>
      {note != null && <p data-note className={cn('m-0 -mt-1 pr-3 pb-2.5 text-sm text-pretty text-warning-text', inset)}>{note}</p>}
      {open && <div id={id} data-permission-detail className={cn('animate-plugin-fade pt-1 pr-5 pb-4.5', inset)}>{detail}</div>}
    </li>
  )
}

/** A row's opened details: a key over its value, side by side, and what can be done about them (`action`) at the end. */
export function RowFacts({ facts, action }: { facts: readonly { label: string; value: ReactNode; mono?: boolean }[]; action?: ReactNode }) {
  return (
    <div data-row-facts className="flex flex-wrap items-end gap-x-9 gap-y-3.5">
      {facts.map(f => (
        <div key={f.label} data-row-fact={f.label} className="min-w-0">
          <div className="text-xs text-muted-foreground">{f.label}</div>
          <div className={cn('mt-px text-base text-pretty wrap-anywhere', f.mono === true && 'font-mono text-xs')}>{f.value}</div>
        </div>
      ))}
      {action}
    </div>
  )
}

/** The rail beside Permissions: the three levels in words, and for a Member who sets them. `asksFirst`: what Ask first means where a change can also go without asking. */
export function LevelLegend({ ask, asksFirst }: { ask: string | null; asksFirst?: string | undefined }) {
  return (
    <section aria-label="What each one means">
      {/* As tall as the first group's title row, which its switch sets, so the two titles are level. */}
      <h2 className={cn(PART_TITLE, 'mb-2 flex min-h-8 items-center')}>What each one means</h2>
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {LEVELS.map(l => (
          <li key={l.level} className="flex gap-2.75">
            <Icon name={l.icon} size={20} className={cn('mt-px flex-none', LEVEL_TONE[l.level])} />
            <div>
              <div className="text-base font-medium">{l.label}</div>
              <div className="text-sm leading-normal text-pretty text-muted-foreground">{l.level === 'approve' ? asksFirst ?? l.means : l.means}</div>
            </div>
          </li>
        ))}
      </ul>
      {ask !== null && <p data-levels-ask className="mt-4 text-sm leading-normal text-pretty text-muted-foreground">An admin chooses these. {ask}</p>}
    </section>
  )
}
