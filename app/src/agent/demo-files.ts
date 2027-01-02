// The files the demo's answers save (mock-script.ts `SAVED_FILES_ASK`), served from the demo build's own sample files
// (public-demo/library/, with the same sandbox headers as the product's preview route). The demo keeps no other file:
// these are the only ids its download and preview addresses answer for, each the length the contract's file ids are.

export interface DemoFile {
  fileId: string; name: string; contentType: string; bytes: number; path: string
  /** A deck's PDF preview beside it in the demo build (route 174's answer), and its page count. */
  preview?: { path: string; pages: number }
  /** The sample file's shown sheets or pages, as the runner counts them at save. */
  parts?: number
}

export const DEMO_FILES: readonly DemoFile[] = [
  { fileId: 'f_demoWeeklyDashboard001', name: 'weekly-numbers-dashboard.html', contentType: 'text/html', bytes: 7322, path: '/library/weekly-numbers-dashboard.html' },
  { fileId: 'f_demoWeeklyNumbersCsv01', name: 'weekly-numbers.csv', contentType: 'text/csv', bytes: 252, path: '/library/weekly-numbers.csv' },
  { fileId: 'f_demoRefundsByProduct01', name: 'refunds-by-product.svg', contentType: 'image/svg+xml', bytes: 2020, path: '/library/refunds-by-product.svg' },
  { fileId: 'f_demoRefundsChartPage01', name: 'refunds-chart.html', contentType: 'text/html', bytes: 4071, path: '/library/refunds-chart.html' },
  // One of each other kind the side panel shows (mock-script.ts `EVERY_FORMAT_ASK`): a workbook with two sheets and a
  // hidden one, a two-page PDF in a standard font, Markdown notes, compact JSON and a plain text log. Invented numbers.
  { fileId: 'f_demoWeeklyWorkbook0001', name: 'weekly-numbers.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: 11083, path: '/library/weekly-numbers.xlsx', parts: 2 },
  { fileId: 'f_demoWeeklySummaryPdf01', name: 'weekly-summary.pdf', contentType: 'application/pdf', bytes: 2341, path: '/library/weekly-summary.pdf', parts: 2 },
  { fileId: 'f_demoWeeklyNotesMd00001', name: 'weekly-notes.md', contentType: 'text/markdown', bytes: 819, path: '/library/weekly-notes.md' },
  // The chart of the weekly numbers report, kept as the product keeps one (server/routines/report-charts.ts).
  { fileId: 'f_demoRevenueByDayChart1', name: 'Revenue by day.chart.md', contentType: 'text/markdown', bytes: 293, path: '/library/revenue-by-day.chart.md' },
  { fileId: 'f_demoWeeklyNumbersJson1', name: 'weekly-numbers.json', contentType: 'application/json', bytes: 559, path: '/library/weekly-numbers.json' },
  { fileId: 'f_demoSyncLogText0000001', name: 'sync-log.txt', contentType: 'text/plain', bytes: 237, path: '/library/sync-log.txt' },
  // A deck as the slides skill makes it (mock-script.ts `SLIDES_ASK`), with the PDF LibreOffice made of it in the runner
  // image (the PR's spike run), so the panel shows the real conversion. Invented numbers.
  {
    fileId: 'f_demoWeeklySlidesPptx01', name: 'weekly-numbers.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    bytes: 116560, path: '/library/weekly-numbers.pptx', preview: { path: '/library/weekly-numbers.pptx.pdf', pages: 6 },
  },
  // A product shot and a short clip of the jacket's colours (mock-script.ts `MEDIA_ASK`): what a connected image or video
  // tool (the invented Brightframe) hands back, saved under the names the product gives a tool's files (the connection's
  // name and a mark of the file's address, server/egress/media.ts `mediaFileName`). The clip comes in both formats a
  // browser may play. Invented: drawn from the demo's own pictures.
  { fileId: 'f_demoJacketShotPng00001', name: 'brightframe-81f17b6dcb.png', contentType: 'image/png', bytes: 66514, path: '/library/trail-shell-jacket.png' },
  { fileId: 'f_demoJacketColoursMp401', name: 'brightframe-455835fc45.mp4', contentType: 'video/mp4', bytes: 82266, path: '/library/trail-shell-jacket-colours.mp4' },
  { fileId: 'f_demoJacketColoursWebm1', name: 'brightframe-c05b82409c.webm', contentType: 'video/webm', bytes: 57213, path: '/library/trail-shell-jacket-colours.webm' },
]

const SECOND_CALL = 5
const printOf = (call: number, i: number): number => (i + (call === SECOND_CALL ? 5 : 0)) % 10
const RIVIERA_BYTES = [17086, 22296, 14798, 14814, 15438, 17516, 14130, 12128, 18546, 17752]
/**
 * The pictures the demo's image answers make (mock-script.ts `IMAGES_ASK`), under the names the product gives one: the
 * first words asked for, a mark of the call and its place. `call` tells two answers' files apart. Invented prints, drawn for the demo;
 * one answer's second call (`SECOND_CALL`) goes on through them where its first stopped.
 */
export const rivieraFiles = (call: number, count: number) => Array.from({ length: count }, (_, i) => ({
  fileId: `f_demoRiviera${String(call).padStart(3, '0')}Print${String(i + 1).padStart(5, '0')}`, name: `riviera-prints-7c1e4${call % 10}-${i + 1}.webp`, contentType: 'image/webp',
  bytes: RIVIERA_BYTES[printOf(call, i)]!, path: `/library/riviera-${printOf(call, i) + 1}.webp`, image: { call: `demo_${call}`, n: i + 1, model: 'Muse Image 2.0', width: 640, height: 640 },
}))
/** The sizes of answer the demo makes, each a call of its own. */
export const RIVIERA_CALLS = [4, 10, 1, 2, 5, 5, 4] as const

/** The purchase order a low stock card's fix makes (mock-fixes.ts), as the product writes one (server/stock/order-file.ts). */
export const ORDER_FILE: DemoFile = {
  fileId: 'f_demoPurchaseOrder00001', name: 'PO-1 Fieldhouse Goods.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: 9167, path: '/library/purchase-order-1.xlsx', parts: 1,
}

export const demoFile = (id: string): DemoFile | undefined => [...DEMO_FILES, ORDER_FILE, ...RIVIERA_CALLS.flatMap((count, call) => rivieraFiles(call, count))].find(f => f.fileId === id)
