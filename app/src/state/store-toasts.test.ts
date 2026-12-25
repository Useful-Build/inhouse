// How long a toast shows comes from what it is, never from a caller's own number: a named tier wins, else Undo makes it
// an Undo toast, else the error glyph an error, else it's brief. Ways it could break: a toast with Undo leaving as fast
// as a confirmation, an error leaving before it's read, or a toast that should stay counting down.
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { TOAST_MS, toastHelpers } from './store-toasts'
import type { ToastTier, UiState } from './store-types'

const TIERS: ToastTier[] = ['brief', 'undo', 'error', 'stays']

/** A store holding only the stack, as toastHelpers sees it. */
function stack() {
  let s = { toasts: [] } as unknown as UiState
  const set = (u: Partial<UiState> | ((s: UiState) => Partial<UiState>)) => { s = { ...s, ...(typeof u === 'function' ? u(s) : u) } }
  return { ...toastHelpers(set as never), toasts: () => s.toasts }
}

describe('toast tiers', () => {
  test('the times: brief 3 s, Undo 6 s, error 8 s, and a toast that stays has none', () => {
    expect(TOAST_MS).toEqual({ brief: 3000, undo: 6000, error: 8000, stays: null })
  })

  test('a named tier wins; else Undo, else the error glyph, else brief', () => {
    fc.assert(fc.property(
      fc.option(fc.constantFrom(...TIERS), { nil: undefined }), fc.boolean(), fc.constantFrom('check_circle', 'info', 'error', 'delete', undefined),
      (tier, undo, icon) => {
        const s = stack()
        s.showToast('Words', { tier, undo: undo ? () => undefined : undefined, icon })
        const want = tier ?? (undo ? 'undo' : icon === 'error' ? 'error' : 'brief')
        expect(s.toasts().at(-1)!.ms).toBe(TOAST_MS[want])
      },
    ))
  })

  test('a keyed toast replaced in place takes its new tier: a waiting toast that stays gives way to a brief one', () => {
    const s = stack()
    s.showToast('Keep this page open until then.', { tier: 'stays', key: 'level:a' })
    s.showToast('Always allowed now.', { key: 'level:a' })
    expect(s.toasts().map(t => [t.text, t.ms])).toEqual([['Always allowed now.', 3000]])
  })
})
