// @vitest-environment jsdom
// A PDF that opens but whose first page can't be read. The way it can fail, written first: the panel stays blank and
// says nothing, or we never hear of it.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const pdf = { numPages: 1, getPage: () => Promise.reject(new Error('The page dictionary is missing')) }
vi.mock('react-pdf', async () => {
  const { useEffect } = await import('react')
  const Document = ({ onLoadSuccess }: { onLoadSuccess: (loaded: typeof pdf) => void }) => {
    useEffect(() => onLoadSuccess(pdf), [onLoadSuccess])
    return null
  }
  return { Document, Page: () => null, pdfjs: { GlobalWorkerOptions: {} } }
})
const reportError = vi.hoisted(() => vi.fn())
vi.mock('../../../report-error', async original => ({ ...await original<object>(), reportError }))
vi.mock('./download', () => ({ panelDownload: () => Promise.resolve({ blob: new Blob(['%PDF-']), name: null }) }))
vi.stubGlobal('ResizeObserver', class {
  tell: (entries: { contentRect: { width: number } }[]) => void
  constructor(tell: (entries: { contentRect: { width: number } }[]) => void) { this.tell = tell }
  observe() { this.tell([{ contentRect: { width: 400 } }]) }
  disconnect() {}
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

test('a PDF whose first page can’t be read says so, points to Download and is reported', async () => {
  const { default: PdfView } = await import('./PdfView')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(createElement(PdfView, { fileId: 'f_pdf', name: 'Year review.pdf', source: 'chat' })))
  await act(async () => { await new Promise(done => setTimeout(done)) })
  expect(host.textContent).toContain("Couldn't load the PDF. Download it instead.")
  expect(reportError).toHaveBeenCalledWith('failure', expect.any(Error), 'could not read a PDF in the side panel')
  act(() => root.unmount())
})
