// The Permissions tab of a tool connected by address (the rules are levels.ts; the group and row parts are
// ActionRows.tsx). Reads, then Changes, each a card of rows (the first 5 until Show all, when there are more than 6): the
// action's name, its description cut to one line (Show more opens it as plain text), its level and an arrow that opens
// what the agent reads (the description in full and what it can be given). An Admin sets one action from its row, or a
// whole group from its title; a Member reads the same levels and gets nothing to press. A change is one route 169 confirm
// at the generation, revision and hashes the page read, so a bulk change has the same per-tool checks as one tool, and the
// tab reads the tools again either way and names any that didn't change. Actions the agent can't use are listed last,
// closed, with the reason. A long list gets a search over titles and descriptions; while it's on, a group's switch sets
// only its matches, and says so. A tool server can list hundreds of tools, so a row redraws only when its own props change
// (one stable pick for every row), the groups are worked out once per list, and past LAZY_PAST rows the browser skips
// laying out the rows off screen.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { agent } from '../../../agent'
import type { ConnectionTool, ConnectionToolsAnswer } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { notStoredText } from '../connect/words'
import { Button, Icon } from '../../../ui'
import { Confirm, SearchBox } from '../../../ui/fields'
import { Marked, ToolDescription } from '../ToolDescription'
import { ActionGroup, ActionRow, CARD } from './ActionRows'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'
import { SHOWN, SPENDS, SPENDS_GROUP_NOTE, SPENDS_NOTE, UNREAD_LINE, bulkChanges, confirmTools, folds, groupLevel, matching, offersReview, permissionGroups, savedToast, searchScope, searchWords, shownRows, spends, turnsOnWrites, unchanged, unchangedToast, unreadToast, withLevels } from './levels'
import type { Change, Kind, Level, NotUsedRow, PermRow } from './levels'
import type { State } from './view'

const DESC = 'text-sm text-pretty text-muted-foreground'
const PRE = 'm-0 max-h-80 overflow-auto rounded-lg border border-border bg-background px-3.5 py-3 font-mono text-xs/relaxed text-foreground-2'
/** Past this many rows in one list, a row off screen isn't laid out until it's scrolled near (`skip-offscreen`). */
export const LAZY_PAST = 60
const NO_WORDS: readonly string[] = []
const NEVER_ALLOW: LevelNotes = { allow: { tip: SPENDS_NOTE, off: true } }
const SOME_SPEND: LevelNotes = { allow: { tip: SPENDS_GROUP_NOTE } }

/** Reads one tool whole (route 168 for that tool): what a row opens when the page's list came without input schemas. */
export type ReadTool = (name: string) => Promise<ConnectionTool | null>

/**
 * What the agent reads for a tool: its description in full and what it can be given. The text is the server's, shown as plain text.
 * A tool listed without its input schema (the tool page's list) reads it when the row opens (`read`), and shows it only
 * for the definition the row stands for: a tool that changed since says so, never another definition's schema.
 */
function Detail({ tool, read }: { tool: ConnectionTool; read?: ReadTool }) {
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
    <>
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
            : <p data-schema-state="changed" className={NOTE}>This action changed after the page loaded. Reload the page to see what it can be given now.</p>}
    </>
  )
}

/** One action's row. Memoised: every prop is stable while the row's tool and the page's state stay the same (`onPick` takes the row). */
const Row = memo(function Row({ row, admin, busy, flush, lazy, words, onPick, onReview, readTool }: {
  row: PermRow; admin: boolean; busy: boolean; flush: boolean
  /** Its list is long: laid out only once near the screen. */
  lazy: boolean
  /** The words searched for (lower case), marked in its title and description. */
  words: readonly string[]
  onPick: (row: PermRow, l: Level) => void; onReview?: () => void; readTool?: ReadTool
}) {
  return (
    <ActionRow hooks={{ 'data-permission': row.name, 'data-level': row.level ?? undefined }} lazy={lazy} flush={flush}
      title={words.length > 0 ? <Marked text={row.title} words={words} /> : row.title}
      tag={row.status ?? (row.added ? 'New' : null)}
      text={<ToolDescription text={row.text} of={row.title} mark={words} />}
      warn={[...(row.destructive ? [{ hook: 'data-destructive', text: 'Can delete things' } as const] : []), ...(spends(row) ? [{ hook: 'data-spends', text: SPENDS } as const] : [])]}
      note={row.note}
      end={row.level === null
        // Still waiting for its first review, or for another look: an Admin's way in stands where the switch would.
        ? onReview !== undefined && <Button variant="outline" size="sm" data-review-tool aria-label={`Review ${row.title}`} onClick={onReview}>Review</Button>
        : admin && row.settable
          ? <LevelSwitch value={row.level} label={`Permission for ${row.title}`} busy={busy} onPick={l => onPick(row, l)} notes={spends(row) ? NEVER_ALLOW : undefined} />
          : <LevelText level={row.level} />}
      what={`what the agent reads for ${row.title}`}
      detail={<Detail tool={row.tool} {...(readTool !== undefined ? { read: readTool } : {})} />} />
  )
})

/**
 * One group (Reads, Changes): its title and count, its level (an Admin's switch sets every action in it, the rows Show
 * all hides included, and Mixed counts them too), then its rows. Past SHOWN + 1 rows only the first SHOWN show until
 * "Show all N". The Permissions tab shows it as a card; the connect review (`flush`) inside its own box. While a search is
 * on (`words`), `rows` are the group's matches and `total` its count: the count reads "5 of 142", and the switch sets the
 * matches only, and says so.
 */
export function PermissionGroup({ kind, rows, total = rows.length, words = NO_WORDS, admin, busy, onPick, onReview, readTool, flush = false }: {
  kind: Kind; rows: readonly PermRow[]; admin: boolean; busy: boolean; onPick: (changes: Change[]) => void; flush?: boolean
  /** How many actions the group holds, while `rows` are a search's matches. */
  total?: number
  /** The words searched for (lower case); none: no search. */
  words?: readonly string[]
  /** Reads a tool whole when its row opens: for a list that came without input schemas (the tab's). */
  readTool?: ReadTool
  /** Opens the review of an action waiting for one (the tab's rows only; the review itself is already there). */
  onReview?: () => void
}) {
  const [all, setAll] = useState(false)
  const searching = words.length > 0
  const pickRow = useCallback((row: PermRow, l: Level) => onPick([{ row, level: l }]), [onPick])
  const shown = shownRows(rows, all)
  const lazy = shown.length > LAZY_PAST
  return (
    <ActionGroup kind={kind} flush={flush} busy={busy} level={groupLevel(rows)} count={searching ? `${rows.length} of ${total}` : String(rows.length)}
      onPick={admin && rows.some(r => r.settable) ? l => onPick(bulkChanges(rows, l)) : undefined}
      notes={!rows.some(spends) ? undefined : rows.every(spends) ? NEVER_ALLOW : SOME_SPEND}
      scope={searching ? searchScope(kind, rows.length, total) : undefined}
      fold={folds(rows) ? { total: rows.length, all, toggle: () => setAll(a => !a) } : undefined}>
      {shown.map(r => <Row key={r.name} row={r} admin={admin} busy={busy} flush={flush} lazy={lazy} words={words} onPick={pickRow} {...(readTool !== undefined ? { readTool } : {})} {...(offersReview(r, admin) && onReview !== undefined ? { onReview } : {})} />)}
    </ActionGroup>
  )
}

/** The question before a change lets a write run without a card, the same on the tab and on connect. */
export function WritesConfirm({ changes, name, onCancel, onConfirm }: { changes: readonly Change[]; name: string; onCancel: () => void; onConfirm: () => void }) {
  const writes = turnsOnWrites(changes)
  const asked = writes.length === 1 ? `Always allow ${writes[0]!.row.title}` : `Always allow ${writes.length} actions`
  return (
    <Confirm label={asked} title={`${asked}?`} action="Always allow" onCancel={onCancel} onConfirm={onConfirm}>
      Your Inhouse agent uses {writes.length === 1 ? 'it' : 'them'} in {name} without asking first. Each use goes out at once, and after 10 uses in one reply, or 100 in a day, it asks again.
    </Confirm>
  )
}

function LeftOut({ rows }: { rows: readonly NotUsedRow[] }) {
  return (
    <Collapsible data-permission-group="not-used">
      <CollapsibleTrigger className="group -ml-1.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-base text-muted-foreground hover:text-foreground">
        <Icon name="chevron_right" size={18} className="transition-transform group-aria-expanded:rotate-90" />
        Left out <span className="tabular-nums">{rows.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className={cn(CARD, 'm-0 mt-2 list-none p-0')}>
          {rows.map(r => (
            <li key={r.name} data-permission={r.name} className="border-t border-divider px-5 py-2.75 first:border-t-0">
              <div className="line-clamp-2 text-base font-strong wrap-anywhere">{r.title}</div>
              <div className={DESC}>{r.reason}</div>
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

  /** Saves the changes in one confirm, reads the tools again whatever happened, and says what holds now. */
  const save = useCallback(async (changes: Change[]): Promise<void> => {
    setAsking(null)
    if (changes.length === 0) return
    setBusy(true); setUnread(null)
    const from = held.current
    // The rows show the new levels while the save is on its way, built on the levels held from any earlier save whose
    // read failed.
    const sending = { on: snap, rev: from.rev, tools: withLevels(from.tools, changes) }
    setPending(sending)
    // A refused confirm is not the last word: the read below says, tool by tool, what holds.
    let saved = false
    try {
      const { rev } = await agent.connections.confirmTools(connectionId, { generation: snap.generation, ifRev: from.rev, tools: confirmTools(changes) })
      saved = true
      // The confirm moved the revision even if the read after it fails: the next save starts here, with these levels.
      if (alive.current) setPending({ ...sending, rev })
    } catch (e) {
      console.warn("Inhouse: the tools' levels were not saved.", e)
      // Refused: the rows go back to the levels as held (or as read) until the read below says what holds.
      if (alive.current) setPending(from)
    }
    let now: ConnectionToolsAnswer | null = null
    try {
      // As stored: the confirm just wrote it, so nothing is gained by listing the server first.
      now = await agent.connections.tools(connectionId, { stored: true, brief: true })
      if (alive.current) { onRead(connectionId, now); setPending(null) }
    } catch (e) { console.warn("Inhouse: the tools' levels could not be read again.", e) }
    if (!alive.current) return
    setBusy(false)
    // No fresh read: the rows show the saved levels (or, refused, the old ones), so the toast says whether the save went
    // through, and Retry above the rows reads them.
    if (now === null) { setUnread({ on: snap, reading: false }); showToast(unreadToast(changes, saved), { icon: 'info', tier: 'error' }); return }
    const missed = unchanged(changes, now.tools)
    if (missed.length === 0) showToast(savedToast(changes))
    else showToast(unchangedToast(missed), { icon: 'info', tier: 'error' })
  }, [connectionId, snap, onRead, showToast])
  /** Retry: reads the levels as stored, after a save whose own read failed. */
  const readAgain = async (): Promise<void> => {
    setUnread(u => (u === null ? null : { ...u, reading: true }))
    try {
      const now = await agent.connections.tools(connectionId, { stored: true, brief: true })
      if (!alive.current) return
      onRead(connectionId, now); setPending(null); setUnread(null)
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

  const all = groups.read.length + groups.write.length + groups.notUsed.length
  const empty = all === 0
  // A search only where the groups fold: a short list is read at a glance.
  const searchable = groups.read.length + groups.write.length > SHOWN + 1
  const searching = searchable && words.length > 0
  const shown = searching ? found : groups
  const matches = found.read.length + found.write.length + found.notUsed.length
  const clear = () => { setQuery(''); document.querySelector<HTMLInputElement>('[data-permission-search] input')?.focus() }
  return (
    <div data-permissions aria-busy={busy || undefined} className="flex flex-col gap-7">
      {empty && <p className={DESC}>{name} offers no actions we can list.</p>}
      {unread !== null && unread.on === snap && (
        <p role="alert" data-levels-unread className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-pretty text-destructive-text">
          {UNREAD_LINE}
          <Button variant="outline" size="sm" disabled={unread.reading} onClick={() => { void readAgain() }}>Retry</Button>
        </p>
      )}
      {searchable && (
        // Stays at the top while the groups scroll under it.
        <div data-permission-search className="sticky top-0 z-10 -my-3 flex items-center gap-3.5 bg-background py-3">
          <SearchBox value={query} onChange={setQuery} placeholder={`Search ${all} actions`} label={`Search ${name}'s actions`} />
          {searching && <span role="status" data-search-count className="flex-none text-sm text-muted-foreground tabular-nums"><span className="font-strong text-foreground-2">{matches}</span> of {all} actions</span>}
        </div>
      )}
      {searching && matches === 0 && (
        <div data-permission-empty className={cn(CARD, 'px-5.5 py-5.5 text-center text-sm text-pretty text-foreground-3')}>
          No actions in {name} match “{query.trim()}”.
          <div className="mt-2"><Button variant="link" size="sm" className="text-brand-text" onClick={clear}>Clear search</Button></div>
        </div>
      )}
      {shown.read.length > 0 && <PermissionGroup kind="read" rows={shown.read} total={groups.read.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {shown.write.length > 0 && <PermissionGroup kind="write" rows={shown.write} total={groups.write.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {groups.read.length > 0 && groups.write.length === 0 && <p data-read-only className={DESC}>Read only. Inhouse can't change anything in {name}.</p>}
      {shown.notUsed.length > 0 && <LeftOut rows={shown.notUsed} />}
      {/* Actions the server listed past what one connection holds: counted, so the list never reads as all of them. */}
      {(snap.notStored ?? 0) > 0 && <p data-not-stored className={DESC}>{notStoredText(snap.notStored ?? 0)}</p>}
      {asking !== null && <WritesConfirm changes={asking} name={name} onCancel={() => setAsking(null)} onConfirm={() => { void save(asking) }} />}
    </div>
  )
}
