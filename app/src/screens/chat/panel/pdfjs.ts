// PDF.js as the app sets it up, for the side panel's PdfView and the Library's gallery cards: its worker beside it, the
// character maps and standard fonts from the app's own origin (shared/files/pdfjs-data.ts), no WebAssembly (the app's
// CSP allows none; PDF.js 6 has no eval path) and no XFA forms. Only ever imported from a chunk loaded later, never with
// Today (scripts/check-product-build.mjs, part 11).
import { pdfjs } from 'react-pdf'
import type { DocumentProps } from 'react-pdf'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { PDFJS_DATA_DIRS } from '../../../../shared/files/pdfjs-data'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

export const PDF_OPTIONS = {
  cMapUrl: PDFJS_DATA_DIRS.cmaps,
  standardFontDataUrl: PDFJS_DATA_DIRS.standard_fonts,
  useWasm: false,
  enableXfa: false,
} satisfies NonNullable<DocumentProps['options']>

export { pdfjs }
