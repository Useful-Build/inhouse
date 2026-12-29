// @vitest-environment jsdom
// A PDF too large for the panel. Ways it can fail, written first: the panel fetches and hands PDF.js a file of any size.
import { Suspense, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PanelView } from './SidePanel'
import { PDF_BYTES_READ } from './limits'
// The test-id listing also loads this file from a second checkout whose node_modules is a symlink. The worker then
// resolves outside that checkout, and Vite refuses a `?url` file from there. No test here draws a page.
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf.worker.min.mjs' }))
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('./PdfView')

const pdf = (bytes: number) => ({ fileId: 'f_pdf', name: 'Year review.pdf', contentType: 'application/pdf', bytes })
const render = (bytes: number) => renderToStaticMarkup(createElement(Suspense, { fallback: 'Loading the viewer' }, createElement(PanelView, { file: pdf(bytes) })))

describe('PanelView', () => {
  it('points a PDF past the cap to Download instead of loading it', () => {
    expect(render(PDF_BYTES_READ + 1)).toContain('This PDF is too large to show here. Download it to open it.')
  })

  it('loads a PDF at the cap', async () => {
    expect(render(PDF_BYTES_READ)).toBe('Loading the viewer')
    // The render started the viewer's lazy import: let it settle while this file's window is still there, or it can
    // finish after the environment is torn down and fail the run with "window is not defined".
    await import('./PdfView')
  })
})
