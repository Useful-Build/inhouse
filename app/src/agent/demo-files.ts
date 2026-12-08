// The files the demo's answers save (mock-script.ts `SAVED_FILES_ASK`), served from the demo build's own sample files
// (public-demo/library/, with the same sandbox headers as the product's preview route). The demo keeps no other file:
// these are the only ids its download and preview addresses answer for.

export interface DemoFile {
  fileId: string; name: string; contentType: string; bytes: number; path: string
  /** A deck's PDF preview beside it in the demo build (route 174's answer), and its page count. */
  preview?: { path: string; pages: number }
}

export const DEMO_FILES: readonly DemoFile[] = [
  { fileId: 'f_demoWeeklyDashboard0001', name: 'weekly-numbers-dashboard.html', contentType: 'text/html', bytes: 6331, path: '/library/weekly-numbers-dashboard.html' },
  { fileId: 'f_demoWeeklyNumbersCsv001', name: 'weekly-numbers.csv', contentType: 'text/csv', bytes: 252, path: '/library/weekly-numbers.csv' },
  { fileId: 'f_demoRefundsByProduct001', name: 'refunds-by-product.svg', contentType: 'image/svg+xml', bytes: 2020, path: '/library/refunds-by-product.svg' },
  { fileId: 'f_demoRefundsChartPage001', name: 'refunds-chart.html', contentType: 'text/html', bytes: 1865, path: '/library/refunds-chart.html' },
  // One of each other kind the side panel shows (mock-script.ts `EVERY_FORMAT_ASK`): a workbook with two sheets and a
  // hidden one, a two-page PDF in a standard font, Markdown notes, compact JSON and a plain text log. Invented numbers.
  { fileId: 'f_demoWeeklyWorkbook00001', name: 'weekly-numbers.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: 11083, path: '/library/weekly-numbers.xlsx' },
  { fileId: 'f_demoWeeklySummaryPdf001', name: 'weekly-summary.pdf', contentType: 'application/pdf', bytes: 2341, path: '/library/weekly-summary.pdf' },
  { fileId: 'f_demoWeeklyNotesMd00001', name: 'weekly-notes.md', contentType: 'text/markdown', bytes: 732, path: '/library/weekly-notes.md' },
  { fileId: 'f_demoWeeklyNumbersJson01', name: 'weekly-numbers.json', contentType: 'application/json', bytes: 559, path: '/library/weekly-numbers.json' },
  { fileId: 'f_demoSyncLogText0000001', name: 'sync-log.txt', contentType: 'text/plain', bytes: 237, path: '/library/sync-log.txt' },
  // A deck as the slides skill makes it (mock-script.ts `SLIDES_ASK`), with the PDF LibreOffice made of it in the runner
  // image (the PR's spike run), so the panel shows the real conversion. Invented numbers.
  {
    fileId: 'f_demoWeeklySlidesPptx01', name: 'weekly-numbers.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    bytes: 116560, path: '/library/weekly-numbers.pptx', preview: { path: '/library/weekly-numbers.pptx.pdf', pages: 6 },
  },
]

export const demoFile = (id: string): DemoFile | undefined => DEMO_FILES.find(f => f.fileId === id)
