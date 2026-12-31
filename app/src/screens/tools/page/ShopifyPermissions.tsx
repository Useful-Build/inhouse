// Shopify's Permissions, in the rows every connector's have (ActionRows.tsx): Reads, then Changes, at the levels a tool
// server's have (Permissions.tsx). A read always runs. A change an Admin set to Always allow runs without a card for the whole
// workspace, up to its limits; at Ask first it asks, unless somebody's own auto-approval (from an approval card, for one
// exact kind of change) covers it; at Block it never runs. A change that moves money, reaches a customer or can't be undone
// always asks, so its Always allow is held back with why (the server refuses it too). An Admin sets a row or a whole group;
// a Member reads the same levels. A change's limits are behind its arrow, and an Admin sets them there. The page holds the
// list (`useShopifyActions`), since its Overview and the tab's count read it too.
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
import { alwaysAsks, alwaysAsksNote, amount, valuesOf } from './ceiling-words'
import { DiscountLimits } from './DiscountLimits'
import { Limits, useOpenForms } from './Limits'
import { PriceDrop } from './PriceDrop'
import { shortLimit } from './limit-words'
import { saveCeiling, saveLimits } from './save-limits'
import { LevelSwitch, LevelText } from './LevelSwitch'
import type { LevelNotes } from './LevelSwitch'
import { heldOf, LEVEL_SAID, SHOWN } from './levels'
import type { GroupLevel, Level } from './levels'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; list: ToolList }

/** A built-in change's level. */
export const levelOf = (w: CeilingRow): Level => (!w.enabled ? 'blocked' : w.always ? 'allow' : 'approve')
/** An auto-approval somebody turned on still runs its kind of change without a card, so Ask first says so. */
const COVERED = "Ask first, unless someone's auto-approval covers it"
/** The same, where it's always in view: beside the levels. */
export const ASK_FIRST_MEANS = "It waits for your approval, unless someone's auto-approval covers it."
/** What a change's switch says, by the server's rule for it: one that can go ahead without a card, or one that asks every time. */
const notesOf = (w: CeilingRow): LevelNotes => (alwaysAsks(w)
  ? { allow: { tip: alwaysAsksNote(w), off: true }, approve: { tip: 'Asks every time' } }
  : { approve: { tip: COVERED } })
const GROUP_NOTES: LevelNotes = { allow: { tip: "Always allow. Actions that move money, reach a customer or can't be undone keep asking" }, approve: { tip: COVERED } }
const ALWAYS = 'Shopify reads are always allowed'
const READ_NOTES: LevelNotes = { approve: { tip: ALWAYS, off: true }, blocked: { tip: ALWAYS, off: true } }
const NOTHING = () => {}

/** One change to set to a level. */
interface Change { row: CeilingRow; level: Level }
/** What the changes come to, as a toast says it (`done`: how many of them were saved). Different levels are an undo of a group that was Mixed. */
const saidOf = (changes: readonly Change[], done?: number): string => {
  const { row, level } = changes[0]!
  const [one, many] = LEVEL_SAID[level]
  if (changes.length === 1) return `${row.title} ${one}`
  const n = done === undefined ? `${changes.length}` : `${done} of ${changes.length}`
  return `${n} actions ${changes.every(c => c.level === level) ? many : 'are back to what they were'}`
}

/** Shopify's actions, kept as the server has them, and what sets their levels. `on: false`: another tool's page, so nothing is read. */
export function useShopifyActions(on: boolean) {
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const [state, setState] = useState<ListState>({ status: 'loading' })
  // The changes an Admin is about to always allow, or to block, waiting for their yes.
  const [asking, setAsking] = useState<{ level: 'allow' | 'blocked'; rows: CeilingRow[] } | null>(null)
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
  useLiveRead(['permissions', 'tools'], read, { on, key: role, hold: asking !== null || busy || typing })

  /** The row as the server has it now. */
  const put = (row: CeilingRow) => setState(s => (s.status === 'ready' ? { status: 'ready', list: { ...s.list, writes: s.list.writes.map(w => (w.operation === row.operation ? row : w)) } } : s))

  /** Sets each change at the rev read, one after the other; the first refusal stops there, and a stale one shows the row as it is now. */
  async function save(changes: readonly Change[], undo = true): Promise<void> {
    const back: Change[] = []
    setBusy(true)
    try {
      for (const { row, level } of changes) {
        const before = back.length === 0 ? '' : `${saidOf(changes, back.length)}. Stopped at ${row.title}: `
        const saved = await saveCeiling(row, { ...valuesOf(row), enabled: level !== 'blocked', always: level === 'allow' }, { put, read }, before)
        if (!saved) return
        back.push({ row: saved, level: levelOf(row) })
      }
      // Blocking also removes people's own auto-approvals under it, which nothing here can bring back, so only the others have an undo.
      const undoes = undo && changes.every(c => c.level !== 'blocked')
      showToast(`${saidOf(changes)}.`, undoes ? { icon: 'check', undo: () => { clearToast(); void save(back, false) } } : { icon: 'check' })
    } finally { setBusy(false) }
  }
  const pick = (rows: readonly CeilingRow[], level: Level) => {
    const changed = rows.filter(r => levelOf(r) !== level && !(level === 'allow' && alwaysAsks(r)))
    if (changed.length === 0) return
    if (level === 'approve') void save(changed.map(row => ({ row, level })))
    else setAsking({ level, rows: changed })
  }

  const limit = async (row: CeilingRow, next: CeilingValues): Promise<boolean> => {
    setBusy(true)
    try { return await saveLimits(row, next, { put, read }) } finally { setBusy(false) }
  }

  const retry = () => { setState({ status: 'loading' }); void read() }
  const question = asking !== null && (() => {
    const { level, rows } = asking
    const one = rows.length === 1 ? rows[0]! : null
    const it = one ? 'it' : 'them'
    const allow = level === 'allow'
    const title = `${allow ? 'Always allow' : 'Block'} ${one ? `"${one.title}"` : `${rows.length} actions`}?`
    return (
      <Confirm label={title} title={title} action={allow ? 'Always allow' : 'Block'} tone={allow ? 'primary' : 'destructive'} onCancel={() => setAsking(null)}
        onConfirm={() => { setAsking(null); void save(rows.map(row => ({ row, level }))) }}>
        {allow
          ? `Inhouse uses ${it} in Shopify without asking first, for the whole team. After ${one ? `${amount(one, one.perDayMax)} in a day` : "an action's daily limit"}, it asks again.`
          : `Inhouse stops doing ${one ? 'this' : 'these'} and nothing waiting for approval goes out.${rows.some(r => !alwaysAsks(r)) ? ` Existing auto-approvals for ${it} are removed.` : ''}`}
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
      <ActionGroup kind="write" count={String(writes.length)} level={held === null || can.edit ? writeLevel : null} busy={busy} onPick={can.edit ? l => pick(writes, l) : undefined} notes={writes.some(alwaysAsks) ? GROUP_NOTES : { approve: { tip: COVERED } }}
        fold={folds ? { total: writes.length, all, toggle: () => setAll(a => !a) } : undefined}>
        {(folds && !all ? writes.slice(0, SHOWN) : writes).map(w => (
          <ActionRow key={w.operation} hooks={{ 'data-ability': w.operation }} title={w.title} text={shortLimit(w)}
            end={can.edit ? <LevelSwitch value={levelOf(w)} label={`Permission for ${w.title}`} busy={busy} onPick={l => pick([w], l)} notes={notesOf(w)} /> : heldBadge || <LevelText level={levelOf(w)} />}
            what={`limits for ${w.title}`}
            detail={<>
              <Limits row={w} busy={busy} onForm={onForm} onSave={can.edit ? next => limit(w, next) : undefined} />
              {w.operation === 'shopify.product.change_prices' && <PriceDrop mayChange={can.edit} />}
              {w.operation === 'shopify.discount.create' && <DiscountLimits mayChange={can.edit} />}
            </>} />
        ))}
      </ActionGroup>
    </div>
  )
}
