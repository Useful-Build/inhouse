// The Permissions tab of a tool connected by address (the rules are levels.ts). Read-only tools, then write/delete
// tools, each a card of rows (the first 5 until Show all, when there are more than 6): the tool's name, its description
// cut to one line (Show more opens it as plain text), its level and a chevron that opens what
// the agent reads (the description in full and what it can be given). An Admin sets one tool from its row, or a whole
// group from its header; a Member reads the same levels and gets nothing to press. A change is one route 169 confirm at
// the generation, revision and hashes the page read, so a bulk change has the same per-tool checks as one tool, and the
// tab reads the tools again either way and names any that didn't change. Tools the agent can't use are listed last,
// closed, with the reason. A long list gets a search over the tools' titles and descriptions; while it's on, a group's
// menu sets only its matches, and says so. A tool server can list hundreds of tools, so a row redraws only when its own
// props change (one stable pick for every row), the groups are worked out once per list, and past LAZY_PAST rows the
// browser skips laying out the rows off screen.
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { agent } from '../../../agent'
import type { ConnectionTool, ConnectionToolsAnswer } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { notStoredText } from '../connect/words'
import { Button, Icon } from '../../../ui'
import { triggerTogglesMenu } from '../../../ui/dialogs'
import { Confirm, SearchBox } from '../../../ui/fields'
import { Marked, ToolDescription } from '../ToolDescription'
import { GROUP_TITLE, LEVELS, SHOWN, SPENDS_GROUP_NOTE, SPENDS_NOTE, UNREAD_LINE, bulkChanges, confirmTools, folds, groupLevel, levelLook, matching, offersReview, permissionGroups, savedToast, searchScope, searchWords, shownRows, spends, turnsOnWrites, unchanged, unchangedToast, unreadToast, withLevels } from './levels'
import type { Change, GroupLevel, Kind, Level, NotUsedRow, PermRow } from './levels'
import type { State } from './view'

// A radio item that shows its own marks (the level's icon, then a check), not the menu's dot.
const OWN_MARK = 'pl-2.5 [&>span:first-child]:hidden'
const DESC = 'text-sm text-pretty text-muted-foreground'
const CARD = 'rounded-2xl border border-border bg-card'
const PRE = 'm-0 max-h-80 overflow-auto rounded-lg border border-border bg-card px-3.5 py-3 font-mono text-xs/relaxed text-foreground-2'
/** Past this many rows in one list, a row off screen isn't laid out until it's scrolled near (`skip-offscreen`). */
export const LAZY_PAST = 60
const NO_WORDS: readonly string[] = []

/** A level as the trigger or a Member's row shows it: its icon, then its name. */
export function LevelText({ level }: { level: GroupLevel }) {
  const look = levelLook(level)
  return <><Icon name={look.icon} size={17} className="flex-none" /><span className="truncate">{look.label}</span></>
}

/**
 * The level's menu: the three levels, Needs approval with its line, a check by the one that holds. A group's trigger
 * may show Mixed; the menu never offers it.
 */
export function LevelMenu({ value, label, disabled, onPick, scope, className, spending = 'none', builtIn }: {
  value: GroupLevel; label: string; disabled: boolean; onPick: (l: Level) => void; className?: string
  /** Which of the tools it sets spend money or credits: `all` offers no Always allow and says why, `some` says those keep asking. */
  spending?: 'none' | 'some' | 'all'
  /** A built-in change's own lines: why Always allow can't be picked (it shows greyed), and when Needs approval asks. */
  builtIn?: { noAllow: string; approve: string }
  /** While a search is on, a group's menu: what the trigger says it sets ("For 5 matches") and the line atop the menu. */
  scope?: { label: string; note: string }
}) {
  const id = useId()
  const never = builtIn?.noAllow ?? (spending === 'all' ? SPENDS_NOTE : null)
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={disabled} aria-label={`${label}: ${levelLook(value).label}`} data-level={value} data-level-menu={id}
        className={cn('flex h-8 max-w-full flex-none cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm text-foreground hover:bg-accent disabled:cursor-default disabled:text-foreground-3 aria-expanded:bg-accent', className)}>
        {scope !== undefined && <span data-search-scope className="mr-0.5 flex-none border-r border-fill-hover pr-1.5 text-muted-foreground">{scope.label}</span>}
        <LevelText level={value} />
        <Icon name="expand_more" size={17} className="flex-none text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} aria-label={label} onInteractOutside={triggerTogglesMenu(`[data-level-menu="${id}"]`)} className="w-72 max-w-screen-gutter">
        {scope !== undefined && <DropdownMenuLabel data-search-note className="text-sm font-normal text-pretty text-muted-foreground">{scope.note}</DropdownMenuLabel>}
        {/* Mixed checks none of them. The item's own dot is hidden: the level's icon leads and the check follows (Composer's model menu). */}
        <DropdownMenuRadioGroup value={value} onValueChange={v => { const l = LEVELS.find(x => x.level === v); if (l && v !== value) onPick(l.level) }}>
        {LEVELS.map(l => ({ ...l, off: l.level === 'allow' && never !== null, hint: l.level === 'approve' ? builtIn?.approve ?? l.hint : l.level !== 'allow' ? l.hint : never ?? (spending === 'some' ? SPENDS_GROUP_NOTE : l.hint) })).map(l => (
          <DropdownMenuRadioItem key={l.level} value={l.level} disabled={l.off} className={cn(OWN_MARK, 'items-start text-base text-foreground')}>
            <Icon name={l.icon} size={18} className="mt-0.5 flex-none" />
            <span className="min-w-0 flex-1">
              <span className="block">{l.label}</span>
              {l.hint !== null && <span className="block text-sm text-muted-foreground">{l.hint}</span>}
            </span>
            {value === l.level && <Icon name="check" size={18} className="mt-0.5 flex-none text-brand" />}
          </DropdownMenuRadioItem>
        ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Reads one tool whole (route 168 for that tool): what a row opens when the page's list came without input schemas. */
export type ReadTool = (name: string) => Promise<ConnectionTool | null>

/**
 * What the agent reads for a tool: its description in full and what it can be given. The text is the server's, shown as plain text.
 * A tool listed without its input schema (the tool page's list) reads it when the row opens (`read`), and shows it only
 * for the definition the row stands for: a tool that changed since says so, never another definition's schema.
 */
function Detail({ id, tool, read }: { id: string; tool: ConnectionTool; read?: ReadTool }) {
  const [tries, setTries] = useState(0)
  const key = `${tool.name}|${tool.defHash}|${tries}`
  const [got, setGot] = useState<{ key: string; tool: ConnectionTool | null | 'failed' } | null>(null)
  const listed = tool.inputSchema
  useEffect(() => {
    if (listed !== undefined || read === undefined) return
    let current = true
    read(tool.name).then(t => { if (current) setGot({ key, tool: t }) }, () => { if (current) setGot({ key, tool: 'failed' }) })
    return () => { current = false }
  }, [listed, read, tool.name, key])
  const answer = got !== null && got.key === key ? got.tool : undefined
  const whole = answer !== undefined && answer !== 'failed' && answer !== null && answer.defHash === tool.defHash ? answer : null
  const schema = listed ?? whole?.inputSchema
  const NOTE = 'mt-3 mb-0 text-xs text-muted-foreground'
  return (
    <div id={id} data-permission-detail className="px-4 pb-4">
      <div className="mb-1.5 text-xs text-muted-foreground">What the agent reads <span className="font-mono">{tool.name}</span></div>
      <pre data-model-text tabIndex={0} className={cn(PRE, 'wrap-anywhere whitespace-pre-wrap')}>{tool.description === '' ? '(no description)' : tool.description}</pre>
      {schema !== undefined
        ? Object.keys(schema).length > 0 && <>
          <div className="mt-3 mb-1.5 text-xs text-muted-foreground">What it can be given</div>
          <pre data-model-schema tabIndex={0} className={cn(PRE, 'whitespace-pre')}>{JSON.stringify(schema, null, 2)}</pre>
        </>
        : answer === undefined
          ? <p data-schema-state="loading" aria-live="polite" className={NOTE}>Loading what it can be given…</p>
          : answer === 'failed'
            ? <p data-schema-state="failed" className={NOTE}>We couldn't load what it can be given. <Button variant="link" size="sm" className="h-auto p-0 text-xs text-brand-text" onClick={() => setTries(n => n + 1)}>Try again</Button></p>
            : <p data-schema-state="changed" className={NOTE}>This tool changed after the page loaded. Reload the page to see what it can be given now.</p>}
    </div>
  )
}

/** One tool's row. Memoised: every prop is stable while the row's tool and the page's state stay the same (`onPick` takes the row). */
const Row = memo(function Row({ row, first, admin, busy, flush, lazy, words, onPick, onReview, readTool }: {
  row: PermRow; first: boolean; admin: boolean; busy: boolean; flush: boolean
  /** Its list is long: laid out only once near the screen. */
  lazy: boolean
  /** The words searched for (lower case), marked in its title and description. */
  words: readonly string[]
  onPick: (row: PermRow, l: Level) => void; onReview?: () => void; readTool?: ReadTool
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <li data-permission={row.name} data-level={row.level ?? undefined} className={cn(!first && 'border-t border-divider', lazy && 'skip-offscreen')}>
      {/* Top-aligned, each part centred on the first 32px line: a description opened under Show more grows the row
          downwards and the level and chevron stay where they were. */}
      <div className={cn('flex items-start gap-3 py-2.5 pr-2', flush ? 'pl-4.5' : 'pl-4')}>
        {/* A quarter of the row (never under 9rem): the description gets the room, about 260px at 1100px wide. */}
        <div className="w-1/4 min-w-36 flex-none pt-1">
          <div className="line-clamp-2 text-base font-strong wrap-anywhere">{words.length > 0 ? <Marked text={row.title} words={words} /> : row.title}</div>
          {row.destructive && <div data-destructive className="text-sm text-warning-text">This tool can delete things.</div>}
          {spends(row) && <div data-spends className="text-sm text-pretty text-muted-foreground">{SPENDS_NOTE}</div>}
        </div>
        <div data-permission-text className={cn(DESC, 'min-w-0 flex-1 pt-1.5')}>
          <ToolDescription text={row.text} of={row.title} mark={words} />
        </div>
        {row.status !== null
          ? (
            <span className="flex h-8 flex-none items-center gap-2">
              <Badge variant="outline" size="lg">{row.status}</Badge>
              {/* A tool waiting for its first review is reviewed in the connect dialog, so an Admin gets the way in from its row. */}
              {onReview !== undefined && <Button variant="secondary" size="sm" data-review-tool aria-label={`Review ${row.title}`} onClick={onReview}>Review</Button>}
            </span>
          )
          : admin && row.settable
            ? <LevelMenu value={row.level!} label={`Permission for ${row.title}`} disabled={busy} onPick={l => onPick(row, l)} spending={spends(row) ? 'all' : 'none'} />
            : <span data-level={row.level!} className="flex h-8 flex-none items-center gap-1.5 px-2 text-sm"><LevelText level={row.level!} /></span>}
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${open ? 'Hide' : 'Show'} what the agent reads for ${row.title}`}
          onClick={() => setOpen(o => !o)} className="flex size-8 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
          <Icon name={open ? 'expand_more' : 'chevron_right'} size={18} />
        </button>
      </div>
      {/* Why the tool is back in a review, under the title on the row's whole width, not wrapped in its narrow column. */}
      {row.note !== null && <p data-note className={cn('m-0 -mt-1 pr-2 pb-2.5 text-sm text-pretty text-warning-text', flush ? 'pl-4.5' : 'pl-4')}>{row.note}</p>}
      {open && <Detail id={id} tool={row.tool} {...(readTool !== undefined ? { read: readTool } : {})} />}
    </li>
  )
})

/**
 * One group (Read-only tools, Write/delete tools): its title and count, its level (an Admin's menu sets every tool in it,
 * the rows Show all hides included, and Mixed counts them too), then its rows. Past SHOWN + 1 rows only the first SHOWN
 * show until "Show all N". The Permissions tab shows it as a card; the connect review (`flush`) inside its own box.
 * While a search is on (`words`), `rows` are the group's matches and `total` its count: the count reads "5 of 142", and the
 * menu sets the matches only, and says so.
 */
export function PermissionGroup({ kind, rows, total = rows.length, words = NO_WORDS, admin, busy, onPick, onReview, readTool, flush = false }: {
  kind: Kind; rows: readonly PermRow[]; admin: boolean; busy: boolean; onPick: (changes: Change[]) => void; flush?: boolean
  /** How many tools the group holds, while `rows` are a search's matches. */
  total?: number
  /** The words searched for (lower case); none: no search. */
  words?: readonly string[]
  /** Reads a tool whole when its row opens: for a list that came without input schemas (the tab's). */
  readTool?: ReadTool
  /** Opens the review of a tool still waiting for its first one (the tab's rows only; the review itself is already there). */
  onReview?: () => void
}) {
  const id = useId()
  const [all, setAll] = useState(false)
  const title = GROUP_TITLE[kind]
  const level = groupLevel(rows)
  const settable = admin && rows.some(r => r.settable)
  const Heading = flush ? 'h3' : 'h2'
  const searching = words.length > 0
  const scope = searching ? searchScope(kind, rows.length, total) : undefined
  const pickRow = useCallback((row: PermRow, l: Level) => onPick([{ row, level: l }]), [onPick])
  const shown = shownRows(rows, all)
  const lazy = shown.length > LAZY_PAST
  return (
    <section aria-labelledby={id} data-permission-group={kind} data-level={level ?? undefined} className={flush ? 'border-t border-divider' : 'mt-6'}>
      {/* The level sits over the rows' levels: right of it are the rows' chevron (32px), its gap and the row's inset. */}
      <div className={cn('flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 pr-2', flush ? 'pt-3 pb-1 pl-4.5' : 'mb-2')}>
        <Heading id={id} className="min-w-0 flex-1 text-base font-semibold">{title} <span className="font-normal text-muted-foreground">{'·\u00a0'}{searching ? `${rows.length} of ${total}` : rows.length}</span></Heading>
        {level !== null && (settable
          ? <LevelMenu value={level} label={`Permission for every ${searching ? 'matching ' : ''}${title.toLowerCase().replace(' tools', ' tool')}`} disabled={busy} onPick={l => onPick(bulkChanges(rows, l))} spending={!rows.some(spends) ? 'none' : rows.every(spends) ? 'all' : 'some'} className="mr-11" {...(scope !== undefined ? { scope } : {})} />
          : <span className="mr-11 flex h-8 items-center gap-1.5 px-2 text-sm"><LevelText level={level} /></span>)}
      </div>
      <div className={cn(!flush && CARD)}>
        <ul id={`${id}-rows`} className="m-0 list-none p-0">
          {shown.map((r, i) => <Row key={r.name} row={r} first={i === 0} admin={admin} busy={busy} flush={flush} lazy={lazy} words={words} onPick={pickRow} {...(readTool !== undefined ? { readTool } : {})} {...(offersReview(r, admin) && onReview !== undefined ? { onReview } : {})} />)}
        </ul>
        {folds(rows) && (
          <div className={cn('border-t border-divider py-1.5', flush ? 'pl-4.5' : 'pl-4')}>
            <Button variant="link" size="sm" className="h-8 text-brand-text" aria-expanded={all} aria-controls={`${id}-rows`} onClick={() => setAll(a => !a)}>
              {all ? 'Show fewer' : `Show all ${rows.length}`}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

/** The question before a change lets a write run without a card, the same on the tab and on connect. */
export function WritesConfirm({ changes, name, onCancel, onConfirm }: { changes: readonly Change[]; name: string; onCancel: () => void; onConfirm: () => void }) {
  const writes = turnsOnWrites(changes)
  const asked = writes.length === 1 ? `Always allow ${writes[0]!.row.title}` : `Always allow ${writes.length} tools`
  return (
    <Confirm label={asked} title={`${asked}?`} action="Always allow" onCancel={onCancel} onConfirm={onConfirm}>
      Your Inhouse agent uses {writes.length === 1 ? 'it' : 'them'} in {name} without asking first. Each use goes out at once, and after 10 uses in one reply, or 100 in a day, it asks again.
    </Confirm>
  )
}

function NotUsed({ rows }: { rows: readonly NotUsedRow[] }) {
  return (
    <Collapsible className="mt-6" data-permission-group="not-used">
      <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1.5 rounded-md text-base font-semibold">
        <Icon name="chevron_right" size={18} className="transition-transform group-aria-expanded:rotate-90" />
        Not used <span className="font-normal text-muted-foreground">{'· '}{rows.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className={cn(CARD, 'm-0 mt-2 list-none p-0')}>
          {rows.map((r, i) => (
            <li key={r.name} data-permission={r.name} className={cn('flex min-h-13 flex-wrap items-center gap-x-3 px-4 py-2', i > 0 && 'border-t border-divider')}>
              <span className="line-clamp-2 w-1/4 min-w-36 flex-none text-base font-strong wrap-anywhere">{r.title}</span>
              <span className={cn(DESC, 'min-w-0 flex-1')}>{r.reason}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * The tab. `snap`: the tools as the page read them (route 168); `onRead` keeps the page's copy when the tab reads them
 * again after a change. `admin`: may change them (route 169); anyone else reads. `onRead` and `onReview` should be stable
 * (the rows are memoised on them).
 */
export function Permissions({ connectionId, name, state, snap, admin, onRead, onReview }: {
  connectionId: string; name: string; state: State; snap: ConnectionToolsAnswer; admin: boolean
  onRead: (id: string, t: ConnectionToolsAnswer) => void
  /** Opens the connect dialog's review: the way in for a tool waiting for its first one. */
  onReview: () => void
}) {
  const showToast = useUi(s => s.showToast)
  const [busy, setBusy] = useState(false)
  // Changes that let a write run without a card wait here for the Admin's yes.
  const [asking, setAsking] = useState<Change[] | null>(null)
  const [query, setQuery] = useState('')
  // The levels a save is sending (or sent, when it couldn't be read back), for the list it was made on, with the
  // revision the confirm returned: the rows show them at once and the next save starts from them. A newer list from
  // the page replaces both.
  const [pending, setPending] = useState<{ on: ConnectionToolsAnswer; rev: number; tools: ConnectionTool[] } | null>(null)
  const base = useMemo(() => (pending !== null && pending.on === snap ? pending : { on: snap, rev: snap.rev, tools: snap.tools }), [pending, snap])
  // `save` stays stable for the memoised rows, so it holds the current base here rather than in its closure.
  const held = useRef(base)
  useEffect(() => { held.current = base }, [base])
  // The read after a save failed, for the list it was made on: the rows may be out of date until Retry, or a newer list
  // from the page, reads them.
  const [unread, setUnread] = useState<{ on: ConnectionToolsAnswer; reading: boolean } | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const tools = base.tools
  // Once per list read (and state), never on a busy flip or a keystroke.
  const groups = useMemo(() => permissionGroups(tools, state), [tools, state])
  const words = useMemo(() => searchWords(query), [query])
  const found = useMemo(() => ({ read: matching(groups.read, words), write: matching(groups.write, words), notUsed: matching(groups.notUsed, words) }), [groups, words])
  const readTool = useCallback<ReadTool>(name => agent.connections.tool(connectionId, name), [connectionId])

  /** A fresh list from the page or a read wins over the levels and revision held after an unread save. */
  const accept = useCallback((now: ConnectionToolsAnswer) => {
    held.current = { on: now, rev: now.rev, tools: now.tools }
    onRead(connectionId, now); setPending(null)
  }, [connectionId, onRead])
  /** Saves the changes in one confirm, reads the tools again whatever happened, and says what holds now. */
  const save = useCallback(async (changes: Change[]): Promise<void> => {
    setAsking(null)
    if (changes.length === 0) return
    setBusy(true); setUnread(null)
    const from = held.current.on === snap ? held.current : { on: snap, rev: snap.rev, tools: snap.tools }
    // The rows show the new levels while the save is on its way, built on the levels held from any earlier save whose
    // read failed.
    const sending = { on: snap, rev: from.rev, tools: withLevels(from.tools, changes) }
    held.current = sending; setPending(sending)
    // A refused confirm is not the last word: the read below says, tool by tool, what holds.
    let saved = false
    try {
      const { rev } = await agent.connections.confirmTools(connectionId, { generation: snap.generation, ifRev: from.rev, tools: confirmTools(changes) })
      saved = true
      // The confirm moved the revision even if the read after it fails: the next save starts here, with these levels.
      if (alive.current) { const heldNow = { ...sending, rev }; held.current = heldNow; setPending(heldNow) }
    } catch (e) {
      console.warn("Inhouse: the tools' levels were not saved.", e)
      // Refused: the rows go back to the levels as held (or as read) until the read below says what holds.
      if (alive.current) { held.current = from; setPending(from) }
    }
    let now: ConnectionToolsAnswer | null = null
    try {
      // As stored: the confirm just wrote it, so nothing is gained by listing the server first.
      now = await agent.connections.tools(connectionId, { stored: true, brief: true })
      if (alive.current) accept(now)
    } catch (e) { console.warn("Inhouse: the tools' levels could not be read again.", e) }
    if (!alive.current) return
    setBusy(false)
    // No fresh read: the rows show the saved levels (or, refused, the old ones), so the toast says whether the save went
    // through, and Retry above the rows reads them.
    if (now === null) { setUnread({ on: snap, reading: false }); showToast(unreadToast(changes, saved), { icon: 'info', tier: 'error' }); return }
    const missed = unchanged(changes, now.tools)
    if (missed.length === 0) showToast(savedToast(changes))
    else showToast(unchangedToast(missed), { icon: 'info', tier: 'error' })
  }, [connectionId, snap, accept, showToast])
  /** Retry: reads the levels as stored, after a save whose own read failed. */
  const readAgain = async (): Promise<void> => {
    setUnread(u => (u === null ? null : { ...u, reading: true }))
    try {
      const now = await agent.connections.tools(connectionId, { stored: true, brief: true })
      if (!alive.current) return
      accept(now); setUnread(null)
    } catch (e) {
      console.warn("Inhouse: the tools' levels could not be read again.", e)
      if (alive.current) setUnread(u => (u === null ? null : { ...u, reading: false }))
    }
  }
  const pick = useCallback((changes: Change[]) => {
    if (changes.length === 0) return
    if (turnsOnWrites(changes).length > 0) setAsking(changes)
    else void save(changes)
  }, [save])

  const intro = admin
    ? `Choose when your Inhouse agent can use each tool in ${name}.`
    : `An admin chooses when your Inhouse agent can use each tool in ${name}.`
  const all = groups.read.length + groups.write.length + groups.notUsed.length
  const empty = all === 0
  // A search only where the groups fold: a short list is read at a glance.
  const searchable = groups.read.length + groups.write.length > SHOWN + 1
  const searching = searchable && words.length > 0
  const shown = searching ? found : groups
  const matches = found.read.length + found.write.length + found.notUsed.length
  const clear = () => { setQuery(''); document.querySelector<HTMLInputElement>('[data-permission-search] input')?.focus() }
  return (
    <div data-permissions aria-busy={busy || undefined}>
      <p className={cn(DESC, 'mt-5')}>{empty ? `${name} offers no tools we can list.` : intro}</p>
      {unread !== null && unread.on === snap && (
        <p role="alert" data-levels-unread className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-pretty text-destructive-text">
          {UNREAD_LINE}
          <Button variant="outline" size="sm" disabled={unread.reading} onClick={() => { void readAgain() }}>Retry</Button>
        </p>
      )}
      {searchable && (
        // Stays at the top while the groups scroll under it.
        <div data-permission-search className="sticky top-0 z-10 mt-1 flex items-center gap-3.5 bg-background py-3">
          <SearchBox value={query} onChange={setQuery} placeholder={`Search ${all} tools`} label={`Search ${name}'s tools`} />
          {searching && <span role="status" data-search-count className="flex-none text-sm text-muted-foreground tabular-nums"><span className="font-strong text-foreground-2">{matches}</span> of {all} tools</span>}
        </div>
      )}
      {searching && matches === 0 && (
        <div data-permission-empty className={cn(CARD, 'mt-2 px-5.5 py-5.5 text-center text-sm text-pretty text-foreground-3')}>
          No tools in {name} match “{query.trim()}”.
          <div className="mt-2"><Button variant="link" size="sm" className="text-brand-text" onClick={clear}>Clear search</Button></div>
        </div>
      )}
      {shown.read.length > 0 && <PermissionGroup kind="read" rows={shown.read} total={groups.read.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {shown.write.length > 0 && <PermissionGroup kind="write" rows={shown.write} total={groups.write.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {shown.notUsed.length > 0 && <NotUsed rows={shown.notUsed} />}
      {/* Tools the server listed past what one connection holds: counted, so the list never reads as all of them. */}
      {(snap.notStored ?? 0) > 0 && <p data-not-stored className={cn(DESC, 'mt-3')}>{notStoredText(snap.notStored ?? 0)}</p>}
      {asking !== null && <WritesConfirm changes={asking} name={name} onCancel={() => setAsking(null)} onConfirm={() => { void save(asking) }} />}
    </div>
  )
}
