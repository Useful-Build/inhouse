// The store's toasts: the stack and its cap.
import type { SetUi, Toast, UiState, UiActions } from './store-types'

let toastSeq = 0
const MAX_TOASTS = 4

export function toastHelpers(set: SetUi) {
  // ---------- toasts ----------
  const stack = (toasts: Toast[]): Pick<UiState, 'toasts'> => ({ toasts })
  const showToast: UiActions['showToast'] = (text, opts = {}) => {
    const t: Toast = { id: ++toastSeq, text, icon: opts.icon ?? 'check_circle', undo: opts.undo, ms: opts.ms ?? 7000, key: opts.key }
    set(s => {
      const same = t.key === undefined ? -1 : s.toasts.findIndex(x => x.key === t.key)
      // The same key replaces that toast in place (a repeated "Saved", a second chat delete joining the first).
      if (same >= 0) return stack(s.toasts.map((x, i) => (i === same ? t : x)))
      // Over MAX_TOASTS the oldest toast without Undo leaves. A notice never pushes out a toast with Undo: over four
      // toasts that all have Undo it shows as one more. A new toast with Undo pushes out the oldest one. (This replaces
      // the design's "when all four have Undo, the oldest goes".)
      const list = [...s.toasts, t]
      while (list.length > MAX_TOASTS) {
        const older = list.slice(0, -1)
        let out = older.findIndex(x => !x.undo)
        if (out < 0 && t.undo) out = 0
        if (out < 0) break
        list.splice(out, 1)
      }
      return stack(list)
    })
    return t.id
  }
  const dismissToast: UiActions['dismissToast'] = idOrKey =>
    set(s => (s.toasts.some(x => x.id === idOrKey || x.key === idOrKey) ? stack(s.toasts.filter(x => x.id !== idOrKey && x.key !== idOrKey)) : {}))
  return { showToast, dismissToast }
}
