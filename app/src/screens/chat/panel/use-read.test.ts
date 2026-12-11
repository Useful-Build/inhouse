// @vitest-environment jsdom
// Reading a file for the side panel. Ways it could break, written first:
//  - a read that fails leaves the panel on "Loading…", or says so with no way to read it again;
//  - Try again shows the old failure instead of loading, or never reads again;
//  - the panel's message for a failed read has no Try again, or a file that can't be opened offers one.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Failed } from './parts'
import { useRead } from './use-read'
import type { Load } from './use-read'

vi.mock('../../../ui', () => ({ Button: ({ children, onClick }: { children: string; onClick: () => void }) => createElement('button', { onClick }, children) }))

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })

describe('useRead', () => {
  it('a failed read offers Try again, which loads and reads it again', async () => {
    const answers: { resolve: (v: string) => void; reject: (e: Error) => void }[] = []
    const read = vi.fn((_key: string) => new Promise<string>((resolve, reject) => { answers.push({ resolve, reject }) }))
    let latest: Load<string> = { state: 'loading' }
    // Read through a call, so the checks see each render's value (not the one narrowed at the first check).
    const now = (): Load<string> => latest
    function Probe() { latest = useRead('f_1', read); return null }
    await act(async () => root.render(createElement(Probe)))
    expect(now().state).toBe('loading')
    await act(async () => { answers[0].reject(new Error('offline')) })
    await settle()
    const failed = now()
    if (failed.state !== 'failed') throw new Error(`not failed: ${failed.state}`)
    await act(async () => { failed.retry() })
    expect(now().state).toBe('loading')
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { answers[1].resolve('a,b\n1,2') })
    await settle()
    expect(now()).toEqual({ state: 'ready', value: 'a,b\n1,2' })
  })
})

describe('Failed', () => {
  it('a failed read says so with Try again; a file that cannot be opened points to Download only', async () => {
    const onRetry = vi.fn()
    await act(async () => root.render(createElement(Failed, { what: 'sheet', onRetry })))
    expect(host.textContent).toContain("Couldn't load the sheet. Try again, or download it instead.")
    await act(async () => { host.querySelector('button')!.click() })
    expect(onRetry).toHaveBeenCalledTimes(1)
    await act(async () => root.render(createElement(Failed, { what: 'PDF' })))
    expect(host.textContent).toBe("Couldn't load the PDF. Download it instead.")
    expect(host.querySelector('button')).toBeNull()
  })
})
