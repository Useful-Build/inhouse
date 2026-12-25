// The Permissions tab of Shopify's page, laid out as a connected tool's (Permissions.tsx): Read-only tools, then
// Write/delete tools, each a card of rows with its level at the end. The levels are what the server already holds for a
// built-in action: a read always runs; a change that is on asks before each use (Needs approval), one that is off is
// Blocked. Always allow isn't a level an Admin sets for a change: a person turns it on from an approval card, for one
// exact kind of change, and a change that moves money or reaches a customer always asks. So the menu shows it greyed with
// why. An Admin sets a row or a whole group; a Member reads the same levels. A change's limits are on Settings > Actions
// and limits.
import { useCallback, useId, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../../../agent'
import type { AgentErrorCode, CeilingRow, ToolList } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { CONFLICT } from '../../../../shared/contract/error-codes'
import { useUi } from '../../../state/store'
import { useLiveRead } from '../../../state/store-hooks'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Button } from '../../../ui'
import { Confirm } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { approvalFact, changeRefusal, limitParts, turnOffWords, valuesOf } from '../../settings/ceiling-words'
import { GROUP_TITLE, heldOf } from './levels'
import type { GroupLevel, Kind, Level } from './levels'
import { LevelMenu, LevelText } from './Permissions'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; list: ToolList }

const DESC = 'text-sm text-pretty text-muted-foreground'
const levelOf = (w: CeilingRow): Level => (w.enabled ? 'approve' : 'blocked')
/** An auto-approval somebody turned on still runs its kind of change without a card, so Needs approval says so. */
const COVERED = "Asks first, unless someone's auto-approval covers it"
/** A change's menu lines, by the server's rule for it: one an auto-approval can cover, or one that asks every time. */
const linesOf = (w: CeilingRow): { noAllow: string; approve: string } => {
  const fact = approvalFact(w)
  return fact.short === null ? { noAllow: 'Turned on from an approval card, for one kind of change at a time', approve: COVERED } : { noAllow: fact.long, approve: 'Asks every time' }
}
const GROUP_LINES = { noAllow: 'Set for one kind of change at a time, from its approval card', approve: COVERED }

/** `readTag`: the tool's own state as its reads show it ("On", "Paused"); a read has no level of its own to set. */
export function ShopifyPermissions({ readTag }: { readTag: string }) {
  const openSettings = useUi(s => s.openSettings)
  const showToast = useUi(s => s.showToast)
  const [state, setState] = useState<ListState>({ status: 'loading' })
  // The changes an Admin is about to block, waiting for their yes.
  const [blocking, setBlocking] = useState<CeilingRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  // Read again when the viewer's role changes (the demo's "View as"), so a Member never keeps an Admin's menus.
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)

  const read = useCallback(() => agent.shopifyTools().then(list => setState({ status: 'ready', list }), (e: unknown) => {
    console.warn("Inhouse: could not read the tool's abilities.", e)
    setState(s => (s.status === 'ready' ? s : { status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }))
  }), [])
  // Another role's list is never kept behind a failed read: a new role starts from nothing shown.
  const [readAs, setReadAs] = useState(role)
  if (readAs !== role) { setReadAs(role); setState({ status: 'loading' }) }
  // Read again when a limit or the connection changes elsewhere; never under a level that is still saving.
  useLiveRead(['permissions', 'tools'], read, { key: role, hold: blocking !== null || busy })

  /** The row as the server has it now. */
  const put = (row: CeilingRow) => setState(s => (s.status === 'ready' ? { status: 'ready', list: { ...s.list, writes: s.list.writes.map(w => (w.operation === row.operation ? row : w)) } } : s))

  /** Sets each change at the rev read, one after the other; the first refusal stops there, and a stale one shows the row as it is now. */
  async function save(rows: readonly CeilingRow[], level: Level): Promise<void> {
    const enabled = level !== 'blocked'
    setBusy(true)
    try {
      for (const [done, row] of rows.entries()) {
        try { put(await agent.setCeiling(row.operation, { ...valuesOf(row), enabled, ifRev: row.rev })) }
        catch (e) {
          const current = e instanceof AgentError && e.code === CONFLICT && e.current ? (e.current as unknown as CeilingRow) : null
          if (current) put(current)
          else if (e instanceof AgentError && e.code === CONFLICT) void read()
          const before = done > 0 ? `${done} of ${rows.length} tools ${enabled ? 'need approval' : 'are blocked'}. Stopped at ${row.title}: ` : ''
          showToast(before + changeRefusal(e), { icon: 'info', tier: 'error' })
          return
        }
      }
      const what = rows.length === 1 ? `${rows[0]!.title} ${enabled ? 'needs approval' : 'is blocked'}.` : `${rows.length} tools ${enabled ? 'need approval' : 'are blocked'}.`
      showToast(what, { icon: 'check' })
    } finally { setBusy(false) }
  }
  const pick = (rows: readonly CeilingRow[], level: Level) => {
    const changed = rows.filter(r => levelOf(r) !== level)
    if (changed.length === 0) return
    if (level === 'blocked') setBlocking(changed)
    else void save(changed, level)
  }

  if (state.status === 'loading') return <p role="status" className={cn(DESC, 'mt-5')}>Reading its tools.</p>
  if (state.status === 'error') return <LoadError what="Shopify's tools" error={state.error} onRetry={() => { setState({ status: 'loading' }); void read() }} />
  const { reads, writes, can } = state.list
  // Shopify paused or not connected: nothing runs, whatever a change's own level says, so every row shows that instead.
  const held = heldOf(readTag)
  const heldBadge = held !== null && <Badge variant="outline" size="lg" data-ability-held>{held}</Badge>
  const levels = new Set(writes.map(levelOf))
  const writeLevel: GroupLevel | null = levels.size === 0 ? null : levels.size === 1 ? [...levels][0]! : 'mixed'
  return (
    <div data-permissions aria-busy={busy || undefined}>
      <p className={cn(DESC, 'mt-5')}>{can.edit ? 'Choose when your Inhouse agent can use each tool in Shopify.' : 'An admin chooses when your Inhouse agent can use each tool in Shopify.'}</p>
      <Group kind="read" count={reads.length} level={held === null && <Fixed level="allow" />}>
        {reads.map(r => <Row key={r.key} id={r.key} title={r.title} text={r.text}>{heldBadge || <Fixed level="allow" />}</Row>)}
      </Group>
      <Group kind="write" count={writes.length} level={held === null && writeLevel !== null && (can.edit
        ? <LevelMenu value={writeLevel} label="Permission for every write/delete tool" disabled={busy} onPick={l => pick(writes, l)} builtIn={GROUP_LINES} />
        : <Fixed level={writeLevel} />)}>
        {writes.map(w => (
          <Row key={w.operation} id={w.operation} title={w.title} text={limitParts(w).join(' · ')}
            more={can.edit && <Button variant="link" size="sm" className="h-auto p-0 text-brand-text" aria-label={`Edit limits: ${w.title}`} onClick={() => openSettings('team-ceiling')}>Edit limits</Button>}>
            {heldBadge || (can.edit
              ? <LevelMenu value={levelOf(w)} label={`Permission for ${w.title}`} disabled={busy} onPick={l => pick([w], l)} builtIn={linesOf(w)} />
              : <Fixed level={levelOf(w)} />)}
          </Row>
        ))}
      </Group>
      {blocking && (() => {
        const one = blocking.length === 1 ? blocking[0]! : null
        const title = one ? `Block “${one.title}”?` : `Block ${blocking.length} tools?`
        return (
          <Confirm label={title} title={title} action="Block" onCancel={() => setBlocking(null)} onConfirm={() => { setBlocking(null); void save(blocking, 'blocked') }}>
            {one ? turnOffWords(one) : 'Your Inhouse agent stops doing these and nothing waiting for approval goes out. Existing auto-approvals for them are removed.'}
          </Confirm>
        )
      })()}
    </div>
  )
}

/** A level nobody sets here, in the menu's place and size. */
const Fixed = ({ level }: { level: GroupLevel }) => <span data-level={level} className="flex h-8 flex-none items-center gap-1.5 px-2 text-sm"><LevelText level={level} /></span>

function Group({ kind, count, level, children }: { kind: Kind; count: number; level: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} data-permission-group={kind} className="mt-6">
      <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 pr-2">
        <h2 id={id} className="min-w-0 flex-1 text-base font-semibold">{GROUP_TITLE[kind]} <span className="font-normal text-muted-foreground">{'·\u00a0'}{count}</span></h2>
        {level}
      </div>
      <ul className="m-0 list-none rounded-2xl border border-border bg-card p-0">{children}</ul>
    </section>
  )
}

function Row({ id, title, text, more, children }: { id: string; title: string; text: string; more?: ReactNode; children: ReactNode }) {
  return (
    <li data-ability={id} className="flex items-start gap-3 border-t border-divider py-2.5 pr-2 pl-4 first:border-t-0">
      <div className="w-1/4 min-w-36 flex-none pt-1 text-base font-strong wrap-anywhere">{title}</div>
      <div className={cn(DESC, 'min-w-0 flex-1 pt-1.5')}>{text}{more && <> {more}</>}</div>
      {children}
    </li>
  )
}
