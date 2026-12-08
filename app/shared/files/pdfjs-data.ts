// Where the app serves PDF.js's data files from its own origin (the side panel's PDF view reads them; no CDN, so the
// app's `connect-src 'self'` holds): the Adobe character maps a PDF in Chinese, Japanese or Korean needs, and the
// standard fonts a PDF names without embedding (Helvetica, Times). build-support/pdfjs-data.ts copies them from
// pdfjs-dist at build and serves them in dev.
export const PDFJS_DATA_DIRS = { cmaps: '/pdfjs/cmaps/', standard_fonts: '/pdfjs/standard_fonts/' } as const
