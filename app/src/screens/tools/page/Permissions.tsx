// The Permissions tab of a tool connected by address (the rules are levels.ts; the group and row parts are
// ActionRows.tsx). Reads, then Changes, each a card of rows (the first 6 until Show all, when there are more than 7): the
// action's name, its description cut to one line (Show more opens it as plain text), its level and an arrow that opens
// its details (the name the agent sees, what it can be given and, where there's more to read, the server's own text). An
// Admin sets one action from its row, or a whole group from its title, and can undo it; a Member reads the same levels and
// gets nothing to press. A change is one route 169 confirm
// at the generation, revision and hashes the page read, so a bulk change has the same per-tool checks as one tool, and the
// tab reads the tools again either way and names any that didn't change. Actions the agent can't use are listed last,
// closed, with the reason. Actions the server added after connect that only read are allowed together, by name
// (`AllowNewReads`). A list past SEARCH_PAST gets a search over titles and descriptions; while it's on, a group's
// switch sets only its matches, and says so. A tool server can list hundreds of tools, so a row redraws only when its own props change
// (one stable pick for every row), the groups are worked out once per list, and past LAZY_PAST rows the browser skips
// laying out the rows off screen.
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../../agent'
import type { ConnectionTool, ConnectionToolsAnswer } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { notStoredText } from '../connect/words'
import { Button, Icon } from '../../../ui'
import { Confirm, SearchBox } from '../../../ui/fields'
import { PANEL } from '../../../ui/detail'
import { Marked, ToolDescription } from '../ToolDescription'
import { ActionGroup, ActionRow, RowFacts } from './ActionRows'
import { inputNames, saysMore } from './inputs'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'
import { ALWAYS_ASK_GROUP_NOTE, BULK, BULK_NOTE, SPENDS, SPENDS_GROUP_NOTE, SPENDS_NOTE, UNREAD_LINE, addedLine, alwaysAsks, askingReadsLine, blocksWrites, bulkChanges, confirmTools, folds, groupLevel, isBulk, lateRead, matching, newReads, offersReview, permissionGroups, savedToast, searchScope, searchWords, shownRows, spends, turnsOnWrites, unchanged, undoOf, unchangedToast, unreadToast, withLevels } from './levels'
import type { Change, Kind, Level, NotUsedRow, PermRow } from './levels'
import type { State } from './view'

const PRE = 'm-0 max-h-80 overflow-auto rounded-lg border border-border bg-background px-3.5 py-3 font-mono text-xs/relaxed text-foreground-2'
/** Past this many rows in one list, a row off screen isn't laid out until it's scrolled near (`skip-offscreen`). */
export const LAZY_PAST = 60
/** Past this many actions the tab has a search: fewer are read at a glance. */
export const SEARCH_PAST = 20
const NO_WORDS: readonly string[] = []
/** Why these actions hold Always allow back, or, when only some of them do, that those keep asking. */
function allowNotes(rows: readonly PermRow[]): LevelNotes | undefined {
  if (!rows.some(alwaysAsks)) return undefined
  if (rows.every(alwaysAsks)) return { allow: { tip: rows.some(spends) ? SPENDS_NOTE : BULK_NOTE, off: true } }
  return { allow: { tip: rows.some(isBulk) ? ALWAYS_ASK_GROUP_NOTE : SPENDS_GROUP_NOTE } }
}

/** Reads one tool whole (route 168 for that tool): what a row opens when the page's list came without input schemas. */
export type ReadTool = (name: string) => Promise<ConnectionTool | null>

/**
 * An action's details: the name the agent sees and what it can be given, by name. Where its server wrote more than the row
 * and those names show, a button opens it all as the agent reads it. The text is the server's, shown as plain text.
 * A tool listed without its input schema (the tool page's list) reads it when the row opens (`read`), and shows it only
 * for the definition the row stands for: a tool that changed since says so, never another definition's schema.
 */
function Detail({ tool, read }: { tool: ConnectionTool; read?: ReadTool }) {
  const [tries, setTries] = useState(0)
  // In a review an Admin decides on this text, so it's open from the start.
  const [whole, setWhole] = useState(read === undefined)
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
  const same = answer !== undefined && answer !== 'failed' && answer !== null && answer.defHash === tool.defHash ? answer : null
  const schema = listed ?? same?.inputSchema
  const names = schema === undefined ? null : inputNames(schema)
  const given = schema !== undefined ? (names === null ? null : names.length > 0 ? { value: names.join(', '), mono: true } : { value: 'Nothing' })
    : answer === undefined ? { value: <span data-schema-state="loading" role="status" className="text-sm text-muted-foreground">Loading</span> }
      : answer === 'failed' ? { value: <span data-schema-state="failed" className="text-sm text-muted-foreground">We couldn't load it. <Button variant="link" size="sm" className="text-sm font-normal text-brand" onClick={() => setTries(n => n + 1)}>Try again</Button></span> }
        : { value: <span data-schema-state="changed" className="text-sm text-muted-foreground">This action changed after the page loaded. Reload the page to see it.</span> }
  const more = saysMore(tool.description, schema ?? {})
  return (
    <>
      <RowFacts facts={[{ label: 'Name your agent sees', value: tool.name, mono: true }, ...(given === null ? [] : [{ label: 'What it can be given', ...given }])]}
        action={more && <Button variant="outline" aria-expanded={whole} onClick={() => setWhole(w => !w)}>{whole ? 'Hide the full text' : 'See the full text'}</Button>} />
      {more && whole && (
        <div className="mt-3.5 flex flex-col gap-3.5">
          <div>
            <div className="mb-1.5 text-xs text-muted-foreground">What your agent reads</div>
            <pre data-model-text tabIndex={0} className={cn(PRE, 'wrap-anywhere whitespace-pre-wrap')}>{tool.description === '' ? '(no description)' : tool.description}</pre>
          </div>
          {schema !== undefined && Object.keys(schema).length > 0 && (
            <div>
              <div className="mb-1.5 text-xs text-muted-foreground">What it can be given</div>
              <pre data-model-schema tabIndex={0} className={cn(PRE, 'whitespace-pre')}>{JSON.stringify(schema, null, 2)}</pre>
            </div>
          )}
        </div>
      )}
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
      warn={[...(row.destructive ? [{ hook: 'data-destructive', text: 'Can delete things' } as const] : []), ...(spends(row) ? [{ hook: 'data-spends', text: SPENDS } as const] : []), ...(isBulk(row) ? [{ hook: 'data-bulk', text: BULK } as const] : [])]}
      note={row.note}
      end={row.level === null
        // Still waiting for its first review, or for another look: an Admin's way in stands where the switch would.
        ? onReview !== undefined && <Button variant="outline" data-review-tool aria-label={`Review ${row.title}`} onClick={onReview}>Review</Button>
        : admin && row.settable
          ? <LevelSwitch value={row.level} label={`Permission for ${row.title}`} busy={busy} onPick={l => onPick(row, l)} notes={allowNotes([row])} />
          : <LevelText level={row.level} />}
      what={`details for ${row.title}`}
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
      notes={allowNotes(rows)}
      scope={searching ? searchScope(kind, rows.length, total) : undefined}
      fold={folds(rows) ? { total: rows.length, all, toggle: () => setAll(a => !a) } : undefined}>
      {shown.map(r => <Row key={r.name} row={r} admin={admin} busy={busy} flush={flush} lazy={lazy} words={words} onPick={pickRow} {...(readTool !== undefined ? { readTool } : {})} {...(offersReview(r, admin) && onReview !== undefined ? { onReview } : {})} />)}
    </ActionGroup>
  )
}

/** The actions a question is about, by name, under a heading each when there is more than one kind. Spans: a question's text is a paragraph, which holds no list element. */
function Named({ kinds }: { kinds: readonly { label: string; changes: readonly Change[] }[] }) {
  const shown = kinds.filter(k => k.changes.length > 0)
  return (
    <span role="group" aria-label="The actions" tabIndex={0} className="mt-3.5 block max-h-60 overflow-y-auto rounded-lg border border-border px-3.5 py-2 text-foreground">
      {shown.map((k, i) => (
        <span key={k.label} className={cn('block', i > 0 && 'mt-2')}>
          {shown.length > 1 && <span aria-hidden="true" className="block py-1 text-sm text-muted-foreground">{k.label}</span>}
          <span role="list" aria-label={k.label} className="block">
            {k.changes.map(c => <span key={c.row.name} role="listitem" data-named-action={c.row.name} className="block py-1 wrap-anywhere">{c.row.title}</span>)}
          </span>
        </span>
      ))}
    </span>
  )
}

/**
 * The question before a change lets a write run without a card, the same on the tab and on connect. For more than one it
 * names each action, the ones that can change things first and apart from those the server says only read: one switch
 * sets both, so its yes has to be to both.
 */
export function WritesConfirm({ changes, manifest, name, onCancel, onConfirm }: { changes: readonly Change[]; manifest: boolean; name: string; onCancel: () => void; onConfirm: () => void }) {
  const writes = turnsOnWrites(changes)
  const one = writes.length === 1
  const reads = writes.filter(c => lateRead(c.row, manifest))
  const alters = writes.filter(c => !lateRead(c.row, manifest))
  const count = (n: number, what: string) => (n === 0 ? [] : [`${n} ${n === 1 ? 'action' : 'actions'} that ${what}`])
  const title = `Always allow ${one ? `"${writes[0]!.row.title}"` : [...count(alters.length, 'can change things'), ...count(reads.length, reads.length === 1 ? 'only reads' : 'only read')].join(' and ')}?`
  return (
    <Confirm label={title} title={title} action="Always allow" tone="primary" onCancel={onCancel} onConfirm={onConfirm}>
      Inhouse uses {one ? 'it' : 'them'} in {name} without asking first. After 10 uses in one reply, or 100 in a day, it asks again.
      {!one && <Named kinds={[{ label: 'Can change things', changes: alters }, { label: `${name} says these only read`, changes: reads }]} />}
    </Confirm>
  )
}

/**
 * "Allow the N that only read": the late actions the server marks read-only (levels.ts `newReads`), named in one question
 * and allowed together, the same on the tab and in a review. What the question names is exactly what `onAllow` gets.
 * Nothing shows when there are none.
 */
export function AllowNewReads({ rows, manifest, name, busy, className, onAllow }: {
  rows: readonly PermRow[]; manifest: boolean; name: string; busy: boolean; className?: string; onAllow: (changes: Change[]) => void
}) {
  const [asking, setAsking] = useState<Change[] | null>(null)
  const reads = newReads(rows, manifest)
  const one = asking?.length === 1
  const title = asking === null ? '' : `Always allow ${one ? `"${asking[0]!.row.title}"` : `${asking.length} actions that only read`}?`
  return (
    <>
      {reads.length > 0 && <Button variant="outline" data-allow-new-reads disabled={busy} className={className} onClick={() => setAsking(reads)}>{reads.length === 1 ? 'Allow the one that only reads' : `Allow the ${reads.length} that only read`}</Button>}
      {asking !== null && (
        <Confirm label={title} title={title} action="Always allow" tone="primary" onCancel={() => setAsking(null)} onConfirm={() => { setAsking(null); onAllow(asking) }}>
          {name} says {one ? 'it only reads' : 'they only read'}. Inhouse uses {one ? 'it' : 'them'} without asking first. Every other action stays as it is.
          {!one && <Named kinds={[{ label: 'Actions that only read', changes: asking }]} />}
        </Confirm>
      )}
    </>
  )
}

/** The question before a change Inhouse makes is blocked: one already waiting for approval then never goes out. */
function BlockConfirm({ changes, onCancel, onConfirm }: { changes: readonly Change[]; onCancel: () => void; onConfirm: () => void }) {
  const writes = blocksWrites(changes)
  const one = writes.length === 1 && changes.length === 1
  const title = `Block ${one ? `"${writes[0]!.row.title}"` : `${changes.length} actions`}?`
  return (
    <Confirm label={title} title={title} action="Block" onCancel={onCancel} onConfirm={onConfirm}>
      Inhouse stops doing {one ? 'this' : 'these'} and nothing waiting for approval goes out.
    </Confirm>
  )
}

function LeftOut({ rows }: { rows: readonly NotUsedRow[] }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <section data-permission-group="not-used" className="-mt-3.5">
      <Button variant="ghost" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(o => !o)} className="-ml-3 gap-1.75 font-normal text-muted-foreground">
        Left out {rows.length}<Icon name={open ? 'expand_less' : 'expand_more'} size={18} />
      </Button>
      {open && (
        <ul id={id} className={cn(PANEL, 'm-0 mt-2 list-none p-0')}>
          {rows.map(r => (
            <li key={r.name} data-permission={r.name} className="border-t border-border px-5 py-2.75 first:border-t-0">
              <div className="line-clamp-2 text-base font-medium wrap-anywhere">{r.title}</div>
              <div className="text-sm text-pretty text-muted-foreground">{r.reason}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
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
  const clearToast = useUi(s => s.clearToast)
  const [busy, setBusy] = useState(false)
  // Changes that let a write run without a card, or that block one, wait here for the Admin's yes.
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
  const save = useCallback(async (changes: Change[], undo = true): Promise<void> => {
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
    if (missed.length === 0) {
      const back = undoOf(changes)
      showToast(savedToast(changes), !undo || back.length < changes.length ? undefined : { undo: () => { clearToast(); void saveRef.current(back, false) } })
    }
    else showToast(unchangedToast(missed), { icon: 'info', tier: 'error' })
  }, [connectionId, snap, onRead, showToast, clearToast])
  // An undo comes after the read its own save made, so it goes through the save that holds that list.
  const saveRef = useRef(save)
  useEffect(() => { saveRef.current = save }, [save])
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
    if (turnsOnWrites(changes).length + blocksWrites(changes).length > 0) setAsking(changes)
    else void save(changes)
  }, [save])

  // The tab's own count: what Inhouse can use. A search covers the ones left out too, and counts those apart.
  const all = groups.read.length + groups.write.length
  const empty = all + groups.notUsed.length === 0
  const searchable = all > SEARCH_PAST
  const searching = searchable && words.length > 0
  const shown = searching ? found : groups
  const usable = found.read.length + found.write.length
  const matches = usable + found.notUsed.length
  const rows = useMemo(() => [...groups.read, ...groups.write], [groups])
  // Why actions still ask: to anyone for the new ones, and to an Admin for the ones that only read, who can allow them.
  const lateLine = [addedLine(rows, name), admin ? askingReadsLine(newReads(rows, snap.manifest), name) : null].filter(l => l !== null).join(' ')
  return (
    <div data-permissions aria-busy={busy || undefined} className="flex flex-col gap-8.5">
      {empty && <p className="text-base text-pretty text-muted-foreground">{name} offers no actions we can list.</p>}
      {unread !== null && unread.on === snap && (
        <p role="alert" data-levels-unread className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-pretty text-destructive-text">
          {UNREAD_LINE}
          <Button variant="outline" disabled={unread.reading} onClick={() => { void readAgain() }}>Retry</Button>
        </p>
      )}
      {searchable && (
        <div data-permission-search className="-mb-2.5 flex">
          <SearchBox value={query} onChange={setQuery} placeholder={`Search ${all} actions`} label={`Search ${name}'s actions`} className="h-10 rounded-plugin-control" />
          {/* Each group's own count shows it; this says it once for a screen reader. */}
          <span role="status" data-search-count className="sr-only">{searching && matches > 0 && `${usable} of ${all} actions${found.notUsed.length > 0 ? ` and ${found.notUsed.length} left out` : ''}`}</span>
        </div>
      )}
      {searching && matches === 0 && (
        <p role="status" data-permission-empty className="py-7 text-center text-base text-pretty text-muted-foreground">No actions match "{query.trim()}"</p>
      )}
      {lateLine !== '' && !searching && (
        <div className="-mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2.5 px-0.5">
          <p data-added-note className="min-w-0 flex-1 basis-60 text-sm text-pretty text-muted-foreground">{lateLine}</p>
          {admin && <AllowNewReads rows={rows} manifest={snap.manifest} name={name} busy={busy} onAllow={pick} />}
        </div>
      )}
      {shown.read.length > 0 && <PermissionGroup kind="read" rows={shown.read} total={groups.read.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {shown.write.length > 0 && <PermissionGroup kind="write" rows={shown.write} total={groups.write.length} words={searching ? words : NO_WORDS} admin={admin} busy={busy} onPick={pick} onReview={onReview} readTool={readTool} />}
      {groups.read.length > 0 && groups.write.length === 0 && <p data-read-only className="-mt-3.5 px-0.5 text-base text-pretty text-muted-foreground">Read only. Inhouse can't change anything in {name}.</p>}
      {shown.notUsed.length > 0 && <LeftOut rows={shown.notUsed} />}
      {/* Actions the server listed past what one connection holds: counted, so the list never reads as all of them. */}
      {(snap.notStored ?? 0) > 0 && <p data-not-stored className="text-sm text-pretty text-muted-foreground">{notStoredText(snap.notStored ?? 0)}</p>}
      {asking !== null && (turnsOnWrites(asking).length > 0
        ? <WritesConfirm changes={asking} manifest={snap.manifest} name={name} onCancel={() => setAsking(null)} onConfirm={() => { void save(asking) }} />
        : <BlockConfirm changes={asking} onCancel={() => setAsking(null)} onConfirm={() => { void save(asking) }} />)}
    </div>
  )
}
