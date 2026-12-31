// Shopify's Permissions, in the rows every connector's have (ActionRows.tsx): Reads, then Changes. The levels are what the
// server already holds for a built-in action: a read always runs; a change that is on asks before each use (Ask first),
// one that is off is Blocked. Always allow isn't a level an Admin sets for a change: a person turns it on from an approval
// card, for one exact kind of change, and a change that moves money or reaches a customer always asks. So the switch
// shows it greyed with why. An Admin sets a row or a whole group; a Member reads the same levels. A change's limits are
// behind its arrow, and an Admin sets them there. The page holds the list (`useShopifyActions`), since its
// Overview and the tab's count read it too.
import { useCallback, useState, useSyncExternalStore } from 'react'
import { agent } from '../../../agent'
import type { AgentErrorCode, CeilingRow, CeilingValues, ToolList } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { useLiveRead } from '../../../state/store-hooks'
import { Badge } from '@/components/ui/badge'
import { CustomerDetailsLevel, useCustomerDetailsLevel } from './CustomerDetailsLevel'
import { Confirm } from '../../../ui/fields'
import { ActionGroup, ActionRow } from './ActionRows'
import { approvalFact, valuesOf } from './ceiling-words'
import { Limits, useOpenForms } from './Limits'
import { shortLimit } from './limit-words'
import { saveCeiling, saveLimits } from './save-limits'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'
import { heldOf, SHOWN } from './levels'
import type { GroupLevel, Level } from './levels'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; list: ToolList }

/** A built-in change's level. */
export const levelOf = (w: CeilingRow): Level => (w.enabled ? 'approve' : 'blocked')
/** An auto-approval somebody turned on still runs its kind of change without a card, so Ask first says so. */
const COVERED = "Ask first, unless someone's auto-approval covers it"
/** The same, where it's always in view: beside the levels. */
export const ASK_FIRST_MEANS = "It waits for your approval, unless someone's auto-approval covers it."
/** What a change's switch says, by the server's rule for it: one an auto-approval can cover, or one that asks every time. */
const notesOf = (w: CeilingRow): LevelNotes => {
  const fact = approvalFact(w)
  return fact.short === null
    ? { allow: { tip: 'Turn this on from an approval card', off: true }, approve: { tip: COVERED } }
    : { allow: { tip: fact.long, off: true }, approve: { tip: 'Asks every time' } }
}
const GROUP_NOTES: LevelNotes = { allow: { tip: 'Turn this on from an approval card', off: true }, approve: { tip: COVERED } }
const ALWAYS = 'Shopify reads are always allowed'
const READ_NOTES: LevelNotes = { approve: { tip: ALWAYS, off: true }, blocked: { tip: ALWAYS, off: true } }
const NOTHING = () => {}

/** Shopify's actions, kept as the server has them, and what sets their levels. `on: false`: another tool's page, so nothing is read. */
export function useShopifyActions(on: boolean) {
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const [state, setState] = useState<ListState>({ status: 'loading' })
  // The changes an Admin is about to block, waiting for their yes.
  const [blocking, setBlocking] = useState<CeilingRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  // Read again when the viewer's role changes (the demo's "View as"), so a Member never keeps an Admin's switches.
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)

  const read = useCallback(() => agent.shopifyTools().then(list => setState({ status: 'ready', list }), (e: unknown) => {
    console.warn("Inhouse: could not read the tool's abilities.", e)
    setState(s => (s.status === 'ready' ? s : { status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }))
  }), [])
  // Another role's list is never kept behind a failed read: a new role starts from nothing shown.
  const [readAs, setReadAs] = useState(role)
  if (readAs !== role) { setReadAs(role); setState({ status: 'loading' }) }
  const { typing, onForm } = useOpenForms()
  // Read again when a limit or the connection changes elsewhere; never under a level that is still saving or limits being typed.
  useLiveRead(['permissions', 'tools'], read, { on, key: role, hold: blocking !== null || busy || typing })

  /** The row as the server has it now. */
  const put = (row: CeilingRow) => setState(s => (s.status === 'ready' ? { status: 'ready', list: { ...s.list, writes: s.list.writes.map(w => (w.operation === row.operation ? row : w)) } } : s))

  /** Sets each change at the rev read, one after the other; the first refusal stops there, and a stale one shows the row as it is now. */
  async function save(rows: readonly CeilingRow[], level: Level): Promise<void> {
    const enabled = level !== 'blocked'
    const now: CeilingRow[] = []
    setBusy(true)
    try {
      for (const [done, row] of rows.entries()) {
        const saved = await saveCeiling(row, { ...valuesOf(row), enabled }, { put, read }, done > 0 ? `${done} of ${rows.length} actions ${enabled ? 'ask first' : 'are blocked'}. Stopped at ${row.title}: ` : '')
        if (!saved) return
        now.push(saved)
      }
      const what = rows.length === 1 ? `${rows[0]!.title} ${enabled ? 'asks first' : 'is blocked'}.` : `${rows.length} actions ${enabled ? 'ask first' : 'are blocked'}.`
      // Blocking also removes the auto-approvals under it, which nothing here can bring back, so only the other way has an undo.
      showToast(what, enabled ? { icon: 'check', undo: () => { clearToast(); void save(now, 'blocked') } } : { icon: 'check' })
    } finally { setBusy(false) }
  }
  const pick = (rows: readonly CeilingRow[], level: Level) => {
    const changed = rows.filter(r => levelOf(r) !== level)
    if (changed.length === 0) return
    if (level === 'blocked') setBlocking(changed)
    else void save(changed, level)
  }

  const limit = async (row: CeilingRow, next: CeilingValues): Promise<boolean> => {
    setBusy(true)
    try { return await saveLimits(row, next, { put, read }) } finally { setBusy(false) }
  }

  const retry = () => { setState({ status: 'loading' }); void read() }
  const question = blocking !== null && (() => {
    const one = blocking.length === 1 ? blocking[0]! : null
    const it = one ? 'it' : 'them'
    const title = one ? `Block "${one.title}"?` : `Block ${blocking.length} actions?`
    return (
      <Confirm label={title} title={title} action="Block" onCancel={() => setBlocking(null)} onConfirm={() => { setBlocking(null); void save(blocking, 'blocked') }}>
        Inhouse stops doing {one ? 'this' : 'these'} and nothing waiting for approval goes out.{blocking.some(r => approvalFact(r).short === null) && ` Existing auto-approvals for ${it} are removed.`}
      </Confirm>
    )
  })()
  return { state, retry, busy, pick, limit, onForm, question }
}

/** `readTag`: Shopify's own state as its reads show it ("On", "Paused"). */
export function ShopifyPermissions({ list, busy, pick, limit, onForm, readTag }: { list: ToolList; busy: boolean; pick: (rows: readonly CeilingRow[], level: Level) => void; limit: (row: CeilingRow, next: CeilingValues) => Promise<boolean>; onForm: (by: 1 | -1) => void; readTag: string }) {
  const [all, setAll] = useState(false)
  const { reads, writes, can } = list
  // The one read an Admin can block: with it blocked, the reads aren't all at one level.
  const readLevel: GroupLevel = useCustomerDetailsLevel() === 'blocked' && reads.some(r => r.customerDetails) ? 'mixed' : 'allow'
  // Shopify paused or not connected: nothing runs, whatever a level says, so a row shows that instead. An Admin's changes keep
  // their switch: what must not run once it's back is blocked before it is.
  const held = heldOf(readTag)
  const heldBadge = held !== null && <Badge variant="outline" size="lg" data-ability-held>{held}</Badge>
  const levels = new Set(writes.map(levelOf))
  const writeLevel: GroupLevel | null = levels.size === 0 ? null : levels.size === 1 ? [...levels][0]! : 'mixed'
  const folds = writes.length > SHOWN + 1
  return (
    <div data-permissions aria-busy={busy || undefined} className="flex flex-col gap-8.5">
      <ActionGroup kind="read" count={String(reads.length)} level={held === null ? readLevel : null} busy={false} onPick={can.edit ? NOTHING : undefined} notes={READ_NOTES}>
        {reads.map(r => (
          <ActionRow key={r.key} hooks={{ 'data-ability': r.key }} title={r.title} text={r.text}
            end={r.customerDetails ? (can.edit ? null : heldBadge) || <CustomerDetailsLevel title={r.title} edits={can.edit} />
              : heldBadge || (can.edit ? <LevelSwitch value="allow" label={`Permission for ${r.title}`} busy={false} onPick={NOTHING} notes={READ_NOTES} /> : <LevelText level="allow" />)} />
        ))}
      </ActionGroup>
      <ActionGroup kind="write" count={String(writes.length)} level={held === null || can.edit ? writeLevel : null} busy={busy} onPick={can.edit ? l => pick(writes, l) : undefined} notes={GROUP_NOTES}
        fold={folds ? { total: writes.length, all, toggle: () => setAll(a => !a) } : undefined}>
        {(folds && !all ? writes.slice(0, SHOWN) : writes).map(w => (
          <ActionRow key={w.operation} hooks={{ 'data-ability': w.operation }} title={w.title} text={shortLimit(w)}
            end={can.edit ? <LevelSwitch value={levelOf(w)} label={`Permission for ${w.title}`} busy={busy} onPick={l => pick([w], l)} notes={notesOf(w)} /> : heldBadge || <LevelText level={levelOf(w)} />}
            what={`limits for ${w.title}`}
            detail={<Limits row={w} busy={busy} onForm={onForm} onSave={can.edit ? next => limit(w, next) : undefined} />} />
        ))}
      </ActionGroup>
    </div>
  )
}
