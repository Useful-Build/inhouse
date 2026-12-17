// The files the demo's answers save (mock-script.ts `SAVED_FILES_ASK`), served from the demo build's own sample files
// (public-demo/library/, with the same sandbox headers as the product's preview route). The demo keeps no other file:
// these are the only ids its download and preview addresses answer for, each the length the contract's file ids are.

export interface DemoFile {
  fileId: string; name: string; contentType: string; bytes: number; path: string
  /** A deck's PDF preview beside it in the demo build (route 174's answer), and its page count. */
  preview?: { path: string; pages: number }
}

export const DEMO_FILES: readonly DemoFile[] = [
  { fileId: 'f_demoWeeklyDashboard001', name: 'weekly-numbers-dashboard.html', contentType: 'text/html', bytes: 7322, path: '/library/weekly-numbers-dashboard.html' },
  { fileId: 'f_demoWeeklyNumbersCsv01', name: 'weekly-numbers.csv', contentType: 'text/csv', bytes: 252, path: '/library/weekly-numbers.csv' },
  { fileId: 'f_demoRefundsByProduct01', name: 'refunds-by-product.svg', contentType: 'image/svg+xml', bytes: 2020, path: '/library/refunds-by-product.svg' },
  { fileId: 'f_demoRefundsChartPage01', name: 'refunds-chart.html', contentType: 'text/html', bytes: 4071, path: '/library/refunds-chart.html' },
  // One of each other kind the side panel shows (mock-script.ts `EVERY_FORMAT_ASK`): a workbook with two sheets and a
  // hidden one, a two-page PDF in a standard font, Markdown notes, compact JSON and a plain text log. Invented numbers.
  { fileId: 'f_demoWeeklyWorkbook0001', name: 'weekly-numbers.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: 11083, path: '/library/weekly-numbers.xlsx' },
  { fileId: 'f_demoWeeklySummaryPdf01', name: 'weekly-summary.pdf', contentType: 'application/pdf', bytes: 2341, path: '/library/weekly-summary.pdf' },
  { fileId: 'f_demoWeeklyNotesMd00001', name: 'weekly-notes.md', contentType: 'text/markdown', bytes: 819, path: '/library/weekly-notes.md' },
  { fileId: 'f_demoWeeklyNumbersJson1', name: 'weekly-numbers.json', contentType: 'application/json', bytes: 559, path: '/library/weekly-numbers.json' },
  { fileId: 'f_demoSyncLogText0000001', name: 'sync-log.txt', contentType: 'text/plain', bytes: 237, path: '/library/sync-log.txt' },
  // A deck as the slides skill makes it (mock-script.ts `SLIDES_ASK`), with the PDF LibreOffice made of it in the runner
  // image (the PR's spike run), so the panel shows the real conversion. Invented numbers.
  {
    fileId: 'f_demoWeeklySlidesPptx01', name: 'weekly-numbers.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    bytes: 116560, path: '/library/weekly-numbers.pptx', preview: { path: '/library/weekly-numbers.pptx.pdf', pages: 6 },
  },
  // A product shot and a short clip of the jacket's colours (mock-script.ts `MEDIA_ASK`): what a connected image or video
  // tool hands back. The clip is saved in both formats a browser may play. Invented: drawn from the demo's own pictures.
  { fileId: 'f_demoJacketShotPng00001', name: 'trail-shell-jacket.png', contentType: 'image/png', bytes: 66514, path: '/library/trail-shell-jacket.png' },
  { fileId: 'f_demoJacketColoursMp401', name: 'trail-shell-jacket-colours.mp4', contentType: 'video/mp4', bytes: 82266, path: '/library/trail-shell-jacket-colours.mp4' },
  { fileId: 'f_demoJacketColoursWebm1', name: 'trail-shell-jacket-colours.webm', contentType: 'video/webm', bytes: 57213, path: '/library/trail-shell-jacket-colours.webm' },
]

export const demoFile = (id: string): DemoFile | undefined => DEMO_FILES.find(f => f.fileId === id)
