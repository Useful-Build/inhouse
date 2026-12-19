// The charts set: one request per case, with the numbers a tool would have returned written into the message (the run
// gives the model no tools), and what a good answer holds. Every brand, product and number here is invented.
import type { ChartBlock } from '../../shared/chart-block.ts'

export const CHART_GROUPS = ['trend', 'parts', 'ranking', 'funnel', 'combo', 'table', 'none', 'diagram', 'size'] as const
export type ChartGroup = (typeof CHART_GROUPS)[number]

/**
 * What the answer must hold. `chart`: at least one chart block, and every block `fits` the question. `table`: a
 * Markdown table and no chart. `nochart`: no chart (a table or a sentence both do). `none`: no chart, no table and no
 * diagram. `diagram`: a Mermaid diagram of one of `types` and no chart block. No case but `diagram` wants Mermaid.
 */
export type ChartExpect =
  | { kind: 'chart'; fits: (block: ChartBlock) => boolean; wants: string }
  | { kind: 'table' }
  | { kind: 'nochart' }
  | { kind: 'none' }
  | { kind: 'diagram'; types: readonly string[] }

export interface ChartCase {
  id: string
  group: ChartGroup
  ask: string
  expect: ChartExpect
  /** Also run on the old prompt, to compare the answer's size with its Mermaid `xychart-beta` or `pie` answer. */
  paired?: true
}

const series = (b: ChartBlock): number => b.columns.length
const isTrend = (b: ChartBlock): boolean => b.type === 'line' || b.type === 'area'
const isParts = (b: ChartBlock): boolean => b.type === 'pie' || (b.type === 'bar' && b.stacked)
const isRanking = (b: ChartBlock): boolean => b.type === 'bar' && b.horizontal && !b.stacked

const days = (start: number, values: readonly number[]): string =>
  values.map((v, i) => `Dec ${start + i}: ${v} orders`).join('\n')

export const CHART_CASES: readonly ChartCase[] = [
  {
    id: 'TR1', group: 'trend', paired: true,
    ask: `How did our daily orders go over the last two weeks? Here's what Shopify returned:\n${days(1, [112, 118, 109, 125, 131, 140, 96, 101, 127, 133, 138, 151, 160, 168])}`,
    expect: { kind: 'chart', fits: isTrend, wants: 'line or area' },
  },
  {
    id: 'TR2', group: 'trend',
    ask: 'Show me how revenue moved this year. Monthly revenue from Shopify (USD): Jan 38,400; Feb 35,100; Mar 41,900; Apr 44,200; May 47,800; Jun 46,300; Jul 43,900; Aug 45,600; Sep 49,100; Oct 52,700; Nov 71,300.',
    expect: { kind: 'chart', fits: isTrend, wants: 'line or area' },
  },
  {
    id: 'PA1', group: 'parts', paired: true,
    ask: 'What share of November revenue came from each sales channel? From Shopify (USD): Online store 48,200; Amazon 21,900; Wholesale 12,400; Pop-up shop 3,100; Instagram shop 5,600.',
    expect: { kind: 'chart', fits: isParts, wants: 'pie or stacked bar' },
  },
  {
    id: 'PA2', group: 'parts',
    ask: 'Make a pie chart of where our site visitors came from last month: Search 18,400; Instagram 9,700; Email 6,200; Direct 5,100; TikTok 3,900; Other 1,300.',
    expect: { kind: 'chart', fits: b => b.type === 'pie', wants: 'pie' },
  },
  {
    id: 'PA3', group: 'parts',
    ask: 'How was each week\'s order total split between the website and the app over the last six weeks? Week of Nov 3: web 410, app 190. Nov 10: web 395, app 220. Nov 17: web 430, app 245. Nov 24: web 620, app 380. Dec 1: web 455, app 290. Dec 8: web 440, app 310.',
    expect: { kind: 'chart', fits: b => b.type === 'bar' && b.stacked && series(b) >= 2, wants: 'stacked bar' },
  },
  {
    id: 'RK1', group: 'ranking', paired: true,
    ask: 'Which products sold the most units in November? From Shopify: Trail Bottle 1L 842; Merino Beanie 611; Fleece Pullover 398; Canvas Tote 1,120; Ridge Shell Jacket 214; Camp Mug 735; Wool Socks (3-pack) 960; Daypack 20L 287.',
    expect: { kind: 'chart', fits: isRanking, wants: 'horizontal bar' },
  },
  {
    id: 'RK2', group: 'ranking',
    ask: 'Rank our ad campaigns by return on ad spend for November. Meta retargeting 4.8; Google Shopping 3.9; Meta prospecting 1.7; TikTok spark ads 2.2; Pinterest 1.1; Google brand search 6.3.',
    expect: { kind: 'chart', fits: isRanking, wants: 'horizontal bar' },
  },
  {
    id: 'FU1', group: 'funnel',
    ask: 'Where do we lose shoppers between landing and buying? Last 30 days from the store: sessions 84,200; viewed a product 41,300; added to cart 9,800; reached checkout 5,100; bought 3,350.',
    expect: { kind: 'chart', fits: b => b.type === 'funnel', wants: 'funnel' },
  },
  {
    id: 'CO1', group: 'combo', paired: true,
    ask: `Chart daily orders for the first two weeks of December along with the 7-day average. Shopify returned:\n${days(1, [112, 118, 109, 125, 131, 140, 96, 101, 127, 133, 138, 151, 160, 168])}\n7-day average from Dec 7: 119, 117, 118, 122, 124, 127, 135, 147.`,
    expect: {
      kind: 'chart', wants: 'bars with the average as a line, or two lines, on one axis',
      fits: b => series(b) === 2 && ((b.type === 'bar' && b.lineSeries.length === 1) || isTrend(b)),
    },
  },
  {
    id: 'CO2', group: 'combo',
    ask: 'Show weekly orders and revenue together for the last six weeks. Week of Nov 3: 600 orders, $31,200. Nov 10: 615 orders, $32,900. Nov 17: 675 orders, $35,400. Nov 24: 1,000 orders, $58,700. Dec 1: 745 orders, $39,800. Dec 8: 750 orders, $40,100.',
    expect: {
      kind: 'chart', wants: 'orders and revenue never on one chart (different units)',
      // Two measures in different units never share a chart: each block charts one of them.
      fits: b => series(b) === 1,
    },
  },
  {
    id: 'TB1', group: 'table',
    ask: 'What are the stock levels, reorder points, suppliers and lead times for these SKUs? Here is what Shopify and our supplier sheet returned: TB-1L stock 84, reorder at 120, supplier Hollis Metals, lead 21 days. MB-GRY stock 212, reorder at 150, supplier Fenwick Knits, lead 14 days. FP-NVY-M stock 37, reorder at 60, supplier Fenwick Knits, lead 14 days. CT-NAT stock 405, reorder at 200, supplier Ardent Canvas, lead 30 days. RS-BLK-L stock 12, reorder at 25, supplier Peak Outerwear, lead 45 days. CM-ENM stock 160, reorder at 90, supplier Hollis Metals, lead 21 days.',
    expect: { kind: 'table' },
  },
  {
    id: 'TB2', group: 'table',
    ask: 'How did Black Friday revenue compare with last year? Shopify: Black Friday 2025 $41,200; Black Friday 2026 $47,900.',
    expect: { kind: 'nochart' },
  },
  {
    id: 'NO1', group: 'none',
    ask: 'How many orders did we get yesterday? Shopify returned: orders on Dec 18: 143.',
    expect: { kind: 'none' },
  },
  {
    id: 'DG1', group: 'diagram',
    ask: 'Sketch how a return moves through our team: the customer asks, support checks the photos, then either approves or declines; an approved return gets a label, the warehouse receives it, and finance refunds it.',
    expect: { kind: 'diagram', types: ['flowchart', 'stateDiagram-v2', 'sequenceDiagram'] },
  },
  {
    id: 'DG2', group: 'diagram',
    ask: 'Draw our spring launch plan as a schedule: samples Jan 5 to Jan 15, product photos Jan 16 to Jan 20, site copy Jan 16 to Jan 22, launch Jan 25.',
    expect: { kind: 'diagram', types: ['gantt', 'timeline'] },
  },
  // The size pairs: the chart alone, so the answer's tokens are the figure's own on both prompts.
  {
    id: 'SZ1', group: 'size', paired: true,
    ask: `Reply with only the chart of our daily orders, no other text. Shopify returned:\n${days(1, [112, 118, 109, 125, 131, 140, 96, 101, 127, 133, 138, 151, 160, 168])}`,
    expect: { kind: 'chart', fits: isTrend, wants: 'line or area' },
  },
  {
    id: 'SZ2', group: 'size', paired: true,
    ask: 'Reply with only a chart of units sold by product in November, no other text. Trail Bottle 1L 842; Merino Beanie 611; Fleece Pullover 398; Canvas Tote 1,120; Ridge Shell Jacket 214; Camp Mug 735; Wool Socks (3-pack) 960; Daypack 20L 287.',
    expect: { kind: 'chart', fits: b => b.type === 'bar', wants: 'bar' },
  },
  {
    id: 'SZ3', group: 'size', paired: true,
    ask: 'Reply with only a chart of daily orders on the web and the app for the last week, no other text. Dec 8: web 61, app 40. Dec 9: web 75, app 52. Dec 10: web 80, app 53. Dec 11: web 79, app 59. Dec 12: web 88, app 63. Dec 13: web 93, app 67. Dec 14: web 97, app 71.',
    expect: { kind: 'chart', fits: b => series(b) === 2, wants: 'both series' },
  },
]
