// The Permissions tab of a tool connected by address (the rules are levels.ts). Read-only tools, then write/delete
// tools, each a card of rows: the tool's name, its description cut to one line, its level and a chevron that opens what
// the agent reads (the description in full and what it can be given). An Admin sets one tool from its row, or a whole
// group from its header; a Member reads the same levels and gets nothing to press. A change is one route 169 confirm at
// the generation, revision and hashes the page read, so a bulk change has the same per-tool checks as one tool, and the
// tab reads the tools again either way and names any that didn't change. Tools the agent can't use are listed last,
// closed, with the reason.
import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { agent } from '../../../agent'
import type { ConnectionTool, ConnectionToolsAnswer } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { notStoredText } from '../connect/words'
import { Icon } from '../../../ui'
import { Confirm } from '../../../ui/fields'
import { GROUP_TITLE, LEVELS, bulkChanges, confirmTools, groupLevel, levelLook, permissionGroups, savedToast, turnsOnWrites, unchanged, unchangedToast, unreadToast } from './levels'
import type { Change, GroupLevel, Kind, Level, NotUsedRow, PermRow } from './levels'
import type { State } from './view'

// A radio item that shows its own marks (the level's icon, then a check), not the menu's dot.
const OWN_MARK = 'pl-2.5 [&>span:first-child]:hidden'
const DESC = 'text-sm text-pretty text-muted-foreground'
const CARD = 'rounded-2xl border border-border bg-card'
const PRE = 'm-0 max-h-80 overflow-auto rounded-lg border border-border bg-card px-3.5 py-3 font-mono text-xs/relaxed text-foreground-2'

/** A level as the trigger or a Member's row shows it: its icon, then its name. */
function LevelText({ level }: { level: GroupLevel }) {
  const look = levelLook(level)
  return <><Icon name={look.icon} size={17} className="flex-none" /><span className="truncate">{look.label}</span></>
}

/**
 * The level's menu: the three levels, Needs approval with its line, a check by the one that holds. A group's trigger
 * may show Mixed; the menu never offers it.
 */
function LevelMenu({ value, label, disabled, onPick }: { value: GroupLevel; label: string; disabled: boolean; onPick: (l: Level) => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={disabled} aria-label={`${label}: ${levelLook(value).label}`} data-level={value}
        className="flex h-8 max-w-full flex-none cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm text-foreground hover:bg-accent disabled:cursor-default disabled:text-foreground-3 aria-expanded:bg-accent">
        <LevelText level={value} />
        <Icon name="expand_more" size={17} className="flex-none text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} aria-label={label} className="w-72 max-w-screen-gutter">
        {/* Mixed checks none of them. The item's own dot is hidden: the level's icon leads and the check follows (Composer's model menu). */}
        <DropdownMenuRadioGroup value={value} onValueChange={v => { const l = LEVELS.find(x => x.level === v); if (l && v !== value) onPick(l.level) }}>
        {LEVELS.map(l => (
          <DropdownMenuRadioItem key={l.level} value={l.level} className={cn(OWN_MARK, 'items-start text-base text-foreground')}>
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

/** What the agent reads for a tool: its description in full and what it can be given. The text is the server's, shown as plain text. */
function Detail({ id, tool }: { id: string; tool: ConnectionTool }) {
  const hasArgs = Object.keys(tool.inputSchema).length > 0
  return (
    <div id={id} data-permission-detail className="px-4 pb-4">
      <div className="mb-1.5 text-xs text-muted-foreground">What the agent reads <span className="font-mono">{tool.name}</span></div>
      <pre tabIndex={0} className={cn(PRE, 'wrap-anywhere whitespace-pre-wrap')}>{tool.description === '' ? '(no description)' : tool.description}</pre>
      {hasArgs && <>
        <div className="mt-3 mb-1.5 text-xs text-muted-foreground">What it can be given</div>
        <pre tabIndex={0} className={cn(PRE, 'whitespace-pre')}>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      </>}
    </div>
  )
}

function Row({ row, first, admin, busy, onPick }: { row: PermRow; first: boolean; admin: boolean; busy: boolean; onPick: (l: Level) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <li data-permission={row.name} data-level={row.level ?? undefined} className={cn(!first && 'border-t border-divider')}>
      <div className="flex min-h-13 items-center gap-3 py-2 pr-2 pl-4">
        <div className="w-1/3 min-w-0 flex-none">
          <div className="truncate text-base font-strong">{row.title}</div>
          {row.destructive && <div data-destructive className="text-sm text-warning-text">This tool can delete things.</div>}
        </div>
        <div className={cn(DESC, 'min-w-0 flex-1 truncate')}>{row.text}</div>
        {row.status !== null
          ? <Badge variant="outline" size="lg" className="flex-none">{row.status}</Badge>
          : admin && row.settable
            ? <LevelMenu value={row.level!} label={`Permission for ${row.title}`} disabled={busy} onPick={onPick} />
            : <span data-level={row.level!} className="flex h-8 flex-none items-center gap-1.5 px-2 text-sm"><LevelText level={row.level!} /></span>}
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${open ? 'Hide' : 'Show'} what the agent reads for ${row.title}`}
          onClick={() => setOpen(o => !o)} className="flex size-8 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
          <Icon name={open ? 'expand_more' : 'chevron_right'} size={18} />
        </button>
      </div>
      {open && <Detail id={id} tool={row.tool} />}
    </li>
  )
}

function Group({ kind, rows, admin, busy, onPick }: { kind: Kind; rows: PermRow[]; admin: boolean; busy: boolean; onPick: (changes: Change[]) => void }) {
  const id = useId()
  const title = GROUP_TITLE[kind]
  const level = groupLevel(rows)
  const settable = admin && rows.some(r => r.settable)
  return (
    <section aria-labelledby={id} data-permission-group={kind} data-level={level ?? undefined} className="mt-6">
      <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
        <h2 id={id} className="min-w-0 flex-1 text-base font-semibold">{title} <span className="font-normal text-muted-foreground">{'· '}{rows.length}</span></h2>
        {level !== null && (settable
          ? <LevelMenu value={level} label={`Permission for every ${title.toLowerCase().replace(' tools', ' tool')}`} disabled={busy} onPick={l => onPick(bulkChanges(rows, l))} />
          : <span className="flex h-8 items-center gap-1.5 px-2 text-sm"><LevelText level={level} /></span>)}
      </div>
      <ul className={cn(CARD, 'm-0 list-none p-0')}>
        {rows.map((r, i) => <Row key={r.name} row={r} first={i === 0} admin={admin} busy={busy} onPick={l => onPick([{ row: r, level: l }])} />)}
      </ul>
    </section>
  )
}

function NotUsed({ rows }: { rows: NotUsedRow[] }) {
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
              <span className="w-1/3 min-w-0 flex-none truncate text-base font-strong">{r.title}</span>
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
 * again after a change. `admin`: may change them (route 169); anyone else reads.
 */
export function Permissions({ connectionId, name, state, snap, admin, onRead }: {
  connectionId: string; name: string; state: State; snap: ConnectionToolsAnswer; admin: boolean
  onRead: (id: string, t: ConnectionToolsAnswer) => void
}) {
  const showToast = useUi(s => s.showToast)
  const [busy, setBusy] = useState(false)
  // Changes that let a write run without a card wait here for the Admin's yes.
  const [asking, setAsking] = useState<Change[] | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const groups = permissionGroups(snap.tools, state)

  /** Saves the changes in one confirm, reads the tools again whatever happened, and says what holds now. */
  async function save(changes: Change[]): Promise<void> {
    setAsking(null)
    if (changes.length === 0) return
    setBusy(true)
    // A refused confirm is not the last word: the read below says, tool by tool, what holds.
    let saved = false
    try {
      await agent.connections.confirmTools(connectionId, { generation: snap.generation, ifRev: snap.rev, tools: confirmTools(changes) })
      saved = true
    } catch (e) { console.warn("Inhouse: the tools' levels were not saved.", e) }
    let now: ConnectionToolsAnswer | null = null
    try {
      now = await agent.connections.tools(connectionId)
      if (alive.current) onRead(connectionId, now)
    } catch (e) { console.warn("Inhouse: the tools' levels could not be read again.", e) }
    if (!alive.current) return
    setBusy(false)
    // No fresh read: the rows still show the old levels, so the toast says whether the save went through and to reload.
    if (now === null) { showToast(unreadToast(changes, saved), { icon: 'info', ms: 8000 }); return }
    const missed = unchanged(changes, now.tools)
    if (missed.length === 0) showToast(savedToast(changes))
    else showToast(unchangedToast(missed), { icon: 'info', ms: 8000 })
  }
  const pick = (changes: Change[]) => {
    if (changes.length === 0) return
    if (turnsOnWrites(changes).length > 0) setAsking(changes)
    else void save(changes)
  }

  const intro = admin
    ? `Choose when your Inhouse agent can use each tool in ${name}.`
    : `An admin chooses when your Inhouse agent can use each tool in ${name}.`
  const empty = groups.read.length === 0 && groups.write.length === 0 && groups.notUsed.length === 0
  const writes = asking === null ? 0 : turnsOnWrites(asking).length
  const asked = asking === null ? '' : writes === 1 ? `Always allow ${turnsOnWrites(asking)[0]!.row.title}` : `Always allow ${writes} tools`
  return (
    <div data-permissions aria-busy={busy || undefined}>
      <p className={cn(DESC, 'mt-5')}>{empty ? `${name} offers no tools we can list.` : intro}</p>
      {groups.read.length > 0 && <Group kind="read" rows={groups.read} admin={admin} busy={busy} onPick={pick} />}
      {groups.write.length > 0 && <Group kind="write" rows={groups.write} admin={admin} busy={busy} onPick={pick} />}
      {groups.notUsed.length > 0 && <NotUsed rows={groups.notUsed} />}
      {/* Tools the server listed past what one connection holds: counted, so the list never reads as all of them. */}
      {(snap.notStored ?? 0) > 0 && <p data-not-stored className={cn(DESC, 'mt-3')}>{notStoredText(snap.notStored ?? 0)}</p>}
      {asking !== null && (
        <Confirm label={asked} title={`${asked}?`} action="Always allow" onCancel={() => setAsking(null)} onConfirm={() => { void save(asking) }}>
          Your Inhouse agent uses {writes === 1 ? 'it' : 'them'} in {name} without asking first. Each use waits 10 seconds so it can be
          undone, and after 10 uses in one reply, or 100 in a day, it asks again.
        </Confirm>
      )}
    </div>
  )
}
