// @vitest-environment jsdom
// The gallery draws a PDF's first page onto a canvas and hands the card a picture source. Ways it could break: the
// source is a blob: URL, which the app's img-src 'self' data: CSP blocks, so the card shows a blank page.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'

const task = vi.hoisted(() => ({ destroy: vi.fn() }))
vi.mock('../chat/panel/pdfjs', () => ({
  PDF_OPTIONS: {},
  pdfjs: {
    getDocument: () => {
      task.destroy.mockClear()
      return {
        destroy: task.destroy,
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 640 * scale, height: 900 * scale }),
            render: () => ({ promise: Promise.resolve() }),
          }),
        }),
      }
    },
  },
}))
vi.mock('../chat/panel/xlsx-run', () => ({ readWorkbookBlob: vi.fn(), startXlsxReader: vi.fn() }))

const { default: RenderedFace } = await import('./RenderedFace')

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = '' })

describe('a gallery card drawn from a PDF', () => {
  test('hands the card a data:image/png source, not a blob URL the app CSP blocks', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/f1/download')
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(png)
    const blob = { arrayBuffer: async () => new ArrayBuffer(8) } as Blob
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => blob })))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const file = { id: 'f1', rev: 1, name: 'report.pdf', type: 'PDF', size: '2 KB' } as unknown as LibraryFile
    act(() => root.render(createElement(RenderedFace, { file, kind: 'pdf' })))
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
    expect(host.querySelector('img')?.getAttribute('src')).toBe(png)
    expect(toDataURL).toHaveBeenCalledWith('image/png')
    expect(task.destroy).toHaveBeenCalled()
    act(() => root.unmount())
  })
})

describe('a gallery card while the Library list is read again', () => {
  test('a new file object with the same id and revision keeps its one fetch, never aborted and started again', async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/f-same/download')
    const signals: AbortSignal[] = []
    // The fetch stays open, as a preview still on its way when the list's next read lands.
    vi.stubGlobal('fetch', vi.fn((_url: string, init: { signal: AbortSignal }) => { signals.push(init.signal); return new Promise(() => {}) }))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const fileAt = () => ({ id: 'f-same', rev: 3, name: 'report.pdf', type: 'PDF', size: '2 KB' }) as unknown as LibraryFile
    act(() => root.render(createElement(RenderedFace, { file: fileAt(), kind: 'pdf' })))
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    act(() => root.render(createElement(RenderedFace, { file: fileAt(), kind: 'pdf' })))
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)
    act(() => root.unmount())
    expect(signals[0].aborted).toBe(true)
  })
})
