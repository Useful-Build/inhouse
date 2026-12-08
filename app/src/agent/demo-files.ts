// The files the demo's answers save (mock-script.ts `SAVED_FILES_ASK`), served from the demo build's own sample files
// (public-demo/library/, with the same sandbox headers as the product's preview route). The demo keeps no other file:
// these are the only ids its download and preview addresses answer for.

export interface DemoFile { fileId: string; name: string; contentType: string; bytes: number; path: string }

export const DEMO_FILES: readonly DemoFile[] = [
  { fileId: 'f_demoWeeklyDashboard0001', name: 'weekly-numbers-dashboard.html', contentType: 'text/html', bytes: 6331, path: '/library/weekly-numbers-dashboard.html' },
  { fileId: 'f_demoWeeklyNumbersCsv001', name: 'weekly-numbers.csv', contentType: 'text/csv', bytes: 252, path: '/library/weekly-numbers.csv' },
  { fileId: 'f_demoRefundsByProduct001', name: 'refunds-by-product.svg', contentType: 'image/svg+xml', bytes: 2020, path: '/library/refunds-by-product.svg' },
  { fileId: 'f_demoRefundsChartPage001', name: 'refunds-chart.html', contentType: 'text/html', bytes: 1865, path: '/library/refunds-chart.html' },
]

export const demoFile = (id: string): DemoFile | undefined => DEMO_FILES.find(f => f.fileId === id)
