// @vitest-environment jsdom
// The Library viewer draws a real file through the chat side panel's views (from its bytes), and keeps the demo's
// invented doc and table for its sample files (which have no bytes to read).
import { Suspense, createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import type { PanelFile } from '../../state/side-panel'

const views = vi.hoisted(() => ({ got: [] as PanelFile[], sources: [] as (string | undefined)[] }))
vi.mock('../chat/panel/SidePanel', () => ({
  PanelView: ({ file, source }: { file: PanelFile; source?: string }) => {
    views.got.push(file)
    views.sources.push(source)
    return createElement('div', { 'data-panel-view': file.contentType }, file.name)
  },
}))
vi.mock('../../state/store', () => ({
  useAgentData: () => ({ meta: { brand: { name: 'Inhouse' } } }),
  useAgentState: () => ({}),
  useUi: (pick: (s: { phone: boolean }) => unknown) => pick({ phone: false }),
}))

import { Preview } from './Viewer'
import { XLSX_TYPE } from '../../state/side-panel'
import { PPTX_TYPE } from '../../../shared/files/preview'
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await vi.importActual('../chat/panel/SidePanel')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  views.got = []
  views.sources = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const file = (o: Partial<LibraryFile>): LibraryFile => ({
  id: 'f1', name: 'report.pdf', type: 'PDF', kind: 'documents', place: 'chats', from: 'Task: Numbers',
  by: 'Inhouse agent', madeByAgent: true, size: '2 KB', at: '2026-01-01T00:00:00.000Z', rev: 1, ...o,
} as LibraryFile)

/** Render Preview and let its lazy PanelView chunk settle. */
async function render(f: LibraryFile, first = false) {
  act(() => root.render(createElement(Suspense, { fallback: null }, createElement(Preview, { file: f, phone: false }))))
  if (first) expect(host.querySelector('[data-preview-loading]')).not.toBeNull()
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
}

describe('a real Library file in the viewer', () => {
  test("opens PDF, XLSX, CSV, Markdown, JSON and a deck in the side panel's view with its content type and bytes", async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/f1/download')
    const cases: [Partial<LibraryFile>, string][] = [
      [{ type: 'PDF', name: 'report.pdf' }, 'application/pdf'],
      [{ type: 'XLSX', name: 'numbers.xlsx' }, XLSX_TYPE],
      [{ type: 'CSV', name: 'orders.csv' }, 'text/csv'],
      [{ type: 'MD', name: 'notes.md' }, 'text/markdown'],
      [{ type: 'JSON', name: 'data.json' }, 'application/json'],
      [{ type: 'PPTX', name: 'deck.pptx' }, PPTX_TYPE],
    ]
    for (const [i, [o, contentType]] of cases.entries()) {
      views.got = []
      views.sources = []
      await render(file(o), i === 0)
      expect(views.got).toEqual([{ fileId: 'f1', name: o.name, contentType, bytes: 2048, ...(o.type === 'PPTX' ? { previewPages: 1 } : {}) }])
      expect(views.sources).toEqual(['library'])
      expect(host.querySelector('[data-panel-view]')?.getAttribute('data-panel-view')).toBe(contentType)
    }
  })
})

test.each([['video', 'MP4'], ['audio', 'M4A']] as const)('a %s that will not play asks the client, which knows an ended sign-in', async (media, type) => {
  const check = vi.spyOn(agent, 'checkLibraryFile').mockResolvedValue()
  await render(file({ type, name: `clip.${type.toLowerCase()}`, kind: 'media', media, src: '/api/library/f1/download' }))
  expect(check).not.toHaveBeenCalled()
  act(() => { host.querySelector(media)!.dispatchEvent(new Event('error')) })
  expect(check.mock.calls).toEqual([['f1']])
})

test('a Word file says it has no preview', async () => {
  vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue('/api/library/f1/download')
  await render(file({ type: 'DOCX', name: 'letter.docx' }))
  expect(host.textContent).toBe('No preview for this file. Download it to open it.')
})

describe('a demo Library file in the viewer', () => {
  test('keeps its invented document page and table instead of reading bytes', async () => {
    vi.spyOn(agent, 'fileDownloadUrl').mockReturnValue(null)
    await render(file({
      id: 'a-po-1187', name: 'PO-1187.pdf', type: 'PDF',
      doc: { tag: 'Purchase order', title: 'PO-1187 Kestrel Summit fleece', meta: [['Supplier', 'Kestrel Supply']] },
    }))
    expect(host.textContent).toContain('PO-1187 Kestrel Summit fleece')
    expect(host.textContent).toContain('Kestrel Supply')
    expect(views.got).toEqual([])

    await render(file({
      id: 'c-stuck', name: 'stuck-orders.csv', type: 'CSV',
      table: { head: ['Order', 'Qty'], rows: [['ORD-4807', '12']], total: '1 row' },
    }))
    expect(host.querySelector('table')?.textContent).toContain('ORD-4807')
    expect(views.got).toEqual([])
  })
})
