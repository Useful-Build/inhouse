// The store's toasts: the stack, its cap and the one toast that holds approvals going out.
import { agent } from '../agent'
import type { SetUi, GetUi, Toast, UiState, UiActions } from './store-types'
import { logFailure } from './store-helpers'

let toastSeq = 0
const MAX_TOASTS = 4
/** The key of the one toast for approvals going out: each new held approval joins it, so the stack stays capped. */
const HELD = 'held'
/** Every approval the held toast's Undo takes back (approved together or one after another while it showed). */
let heldIds: string[] = []
/** The held toast's text: how many it approved and how many of those are still waiting to go out. */
const heldText = (approved: number, waiting: number) => approved === 1 && waiting === 1
  ? 'Approved. It goes out in 10 seconds.'
  : `Approved ${approved} drafts. ${waiting === approved ? 'They go' : waiting === 1 ? '1 goes' : `${waiting} go`} out in 10 seconds.`

export function toastHelpers(set: SetUi, get: GetUi) {
  // ---------- toasts ----------
  const stack = (toasts: Toast[]): Pick<UiState, 'toasts'> => ({ toasts })
  const showToast: UiActions['showToast'] = (text, opts = {}) => {
    const t: Toast = { id: ++toastSeq, text, icon: opts.icon ?? 'check_circle', undo: opts.undo, ms: opts.ms ?? 7000, key: opts.key, holds: opts.holds }
    set(s => {
      const same = t.key === undefined ? -1 : s.toasts.findIndex(x => x.key === t.key)
      // The same key replaces that toast in place (a repeated "Saved", a second chat delete joining the first).
      if (same >= 0) return stack(s.toasts.map((x, i) => (i === same ? t : x)))
      // Over MAX_TOASTS the oldest toast without Undo leaves. A notice never pushes out a toast with Undo: over four
      // toasts that all have Undo it shows as one more. A new toast with Undo pushes out the oldest Undo toast that holds
      // nothing. A toast with `holds` leaves only when its approvals went out, on its Undo or on its close, never to
      // make room. (This replaces the design's "when all four have Undo, the oldest goes".)
      const list = [...s.toasts, t]
      while (list.length > MAX_TOASTS) {
        const older = list.slice(0, -1)
        let out = older.findIndex(x => !x.undo)
        if (out < 0 && t.undo) out = older.findIndex(x => !x.holds?.length)
        if (out < 0) break
        list.splice(out, 1)
      }
      return stack(list)
    })
    return t.id
  }
  const dismissToast: UiActions['dismissToast'] = idOrKey =>
    set(s => (s.toasts.some(x => x.id === idOrKey || x.key === idOrKey) ? stack(s.toasts.filter(x => x.id !== idOrKey && x.key !== idOrKey)) : {}))
  /** The held toast leaves once every approval it holds went out or was taken back; until then its count follows (same id). */
  const settleHolds = () => {
    const { approved, sent } = agent.getSnapshot()
    const waiting = (t: Toast) => t.holds?.filter(h => !sent[h] && approved[h]) ?? []
    // Also when an approval it counts but doesn't hold (a reversible draft, approved in the same tap) was taken back.
    const changed = (t: Toast) => !!t.holds?.length && (waiting(t).length !== t.holds.length || heldIds.some(id => !approved[id]))
    set(s => (s.toasts.some(changed) ? stack(s.toasts.flatMap(t => {
      if (!changed(t)) return [t]
      const holds = waiting(t)
      if (!holds.length) return []
      heldIds = heldIds.filter(id => approved[id])
      return [{ ...t, holds, text: heldText(heldIds.length, holds.length) }]
    })) : {}))
  }
  /**
   * Approvals going out join the one held toast (key HELD) instead of adding one each, so the stack has a hard cap.
   * `ids` are every approval this action made, `holds` those still waiting to go out. One Undo takes back all of them.
   */
  const showHeld = (ids: string[], holds: string[]) => {
    const current = get().toasts.find(t => t.key === HELD)
    heldIds = [...new Set([...(current ? heldIds : []), ...ids])]
    const all = [...new Set([...(current?.holds ?? []), ...holds])]
    const undo = () => {
      const { approved, sent } = agent.getSnapshot()
      for (const id of heldIds) if (approved[id] && !sent[id]) agent.undo(id).catch(logFailure('could not undo an approval'))
      settleHolds()
    }
    showToast(heldText(heldIds.length, all.length), { undo, icon: 'schedule_send', key: HELD, holds: all })
    settleHolds()
  }
  return { showToast, dismissToast, settleHolds, showHeld }
}
