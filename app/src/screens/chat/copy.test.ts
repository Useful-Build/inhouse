// Copy leaves the screen with plain spaces: the screen keeps "9 AM" together with a no-break space, and a pasted one
// wouldn't match a search for "9 AM" (e2e/mock-behaviour.spec.ts proved it through a browser's clipboard; CH-37).
import { afterEach, describe, expect, it, vi } from 'vitest'

const showToast = vi.fn()
vi.mock('../../state/store', () => ({ useUi: { getState: () => ({ showToast }) } }))
const { copyText } = await import('./copy')

afterEach(() => { vi.unstubAllGlobals(); showToast.mockClear() })

describe('copyText', () => {
  it('writes a plain space where the screen has a no-break one, then says it copied', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    copyText('Tell me the day and the time, like "every Friday at 9\u00a0AM"')
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied to clipboard'))
    expect(writeText).toHaveBeenCalledWith('Tell me the day and the time, like "every Friday at 9 AM"')
  })
  it('says so when the clipboard is missing or refuses', async () => {
    vi.stubGlobal('navigator', {})
    copyText('x')
    expect(showToast).toHaveBeenCalledWith("Couldn't copy. Select the text instead.", { icon: 'error' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } })
    copyText('y')
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2))
  })
})
