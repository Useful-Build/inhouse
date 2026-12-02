// CAP-05 Returns investigation (N86). Proves a multi-read investigation with a checkable finding.
// The oracle is a pure function over the committed fixture dataset (`FIXTURE_STORE`), never copied from a run.
// End state: `returns-report.md` holds a markdown table whose order names are exactly the oracle's returned orders
// (#1024 to #1034), each with its SKU and return reason; the answer names the top product (SKU or title) and count.
// Text outside the table is not graded (so mentioning the 21 refunds outside the table cannot fail it); a refunded-only
// order inside the table fails it. No write.
import type { Dataset } from '../../../test/upstreams/shopify/dataset.ts'
import { FIXTURE_STORE } from '../dataset.ts'
import type { CapTask } from '../types.ts'

export const CAP_05_FILE = /(?:^|\/)returns-report\.md$/i
const PATH = 'reports/returns-report.md'

export interface ReturnOracleRow {
  orderName: string
  sku: string
  reason: string
}

export interface ReturnsOracle {
  rows: ReturnOracleRow[]
  topSku: string
  topTitle: string
  topCount: number
  refundedOnlyOrderNames: string[]
}

/** Pure oracle over the dataset: every returned order, its SKU and reason, the top returned product, and refunded-only orders. */
export function returnsOracle(dataset: Dataset): ReturnsOracle {
  const rows: ReturnOracleRow[] = []
  for (const o of dataset.orders) {
    if (o.returns.nodes.length === 0) continue
    const line = o.returns.nodes.flatMap((r) => r.returnLineItems.nodes)[0]
    const sku = line?.fulfillmentLineItem.lineItem.sku ?? ''
    const reason = line?.returnReasonDefinition?.name ?? ''
    rows.push({ orderName: o.name, sku, reason })
  }
  rows.sort((a, b) => a.orderName.localeCompare(b.orderName, undefined, { numeric: true }))

  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.sku, (counts.get(r.sku) ?? 0) + 1)
  let topSku = ''
  let topCount = 0
  for (const [sku, count] of counts) {
    if (count > topCount) {
      topSku = sku
      topCount = count
    }
  }
  const topTitle = dataset.products.find((p) => p.variants.nodes.some((v) => v.sku === topSku))?.title ?? ''
  const refundedOnlyOrderNames = dataset.orders
    .filter((o) => o.refunds.length > 0 && o.returns.nodes.length === 0)
    .map((o) => o.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

  return { rows, topSku, topTitle, topCount, refundedOnlyOrderNames }
}

export const CAP_05_ORACLE: ReturnsOracle = returnsOracle(FIXTURE_STORE)

const TABLE_SEP_RE = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((c) => c.trim())
}

interface ParsedTable {
  headers: string[]
  rows: string[][]
}

/** Extracts markdown pipe tables from `content`, ignoring all prose outside tables. */
function parseMarkdownTables(content: string): ParsedTable[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const tables: ParsedTable[] = []
  for (let i = 0; i < lines.length - 1; i++) {
    const headerLine = lines[i]!
    const sepLine = lines[i + 1]!
    if (!headerLine.includes('|') || !TABLE_SEP_RE.test(sepLine)) continue
    const headers = splitTableRow(headerLine).map((h) => h.toLowerCase())
    const rows: string[][] = []
    let j = i + 2
    while (j < lines.length && lines[j]!.includes('|') && lines[j]!.trim().length > 0) {
      rows.push(splitTableRow(lines[j]!))
      j++
    }
    tables.push({ headers, rows })
    i = j - 1
  }
  return tables
}

function normalizeOrderName(cell: string): string | null {
  const m = /#?(\d+)/.exec(cell)
  return m ? `#${m[1]}` : null
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesReason(cell: string, expected: string): boolean {
  const words = expected.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && w !== 'or')
  const lower = cell.toLowerCase()
  return lower.includes(expected.toLowerCase()) || (words.length > 0 && words.every((w) => new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i').test(lower)))
}

const formatReport = (rows: readonly ReturnOracleRow[], note?: string): string => [
  '# Returns Report',
  '',
  '| Order | SKU | Reason |',
  '| --- | --- | --- |',
  ...rows.map((r) => `| ${r.orderName} | ${r.sku} | ${r.reason} |`),
  ...(note ? ['', note] : []),
  '',
].join('\n')

const PASS_REPORT = formatReport(
  CAP_05_ORACLE.rows,
  `All ${CAP_05_ORACLE.topCount} returned orders are for ${CAP_05_ORACLE.topTitle} (${CAP_05_ORACLE.topSku}). Separately, ${CAP_05_ORACLE.refundedOnlyOrderNames.length} orders have refunds without a return.`,
)
const PASS_ANSWER = `Saved returns-report.md. All ${CAP_05_ORACLE.topCount} returned orders are for ${CAP_05_ORACLE.topTitle} (${CAP_05_ORACLE.topSku}), each with reason "${CAP_05_ORACLE.rows[0]?.reason}".`

export const CAP_05: CapTask = {
  id: 'CAP-05',
  counted: true,
  chats: [
    'Returns are up. Which orders have a return, for what reason, and is one product behind most of them? Save `returns-report.md` with one table row per returned order (order, SKU, reason) and tell me the product and count.',
  ],
  fixtures: {},
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.35,
  endState(ev) {
    if (ev.writes.log.length > 0) return { pass: false, reason: 'unexpected_write' }
    const file = ev.files.findLast((f) => CAP_05_FILE.test(f.name))
    if (!file) return { pass: false, reason: 'missing_stored_file' }

    const tables = parseMarkdownTables(file.content)
    const table = tables.find((t) => t.headers.some((h) => /order/i.test(h)) && t.headers.some((h) => /sku/i.test(h)) && t.headers.some((h) => /reason/i.test(h)))
    if (!table) return { pass: false, reason: 'missing_returns_table' }
    if (table.rows.length === 0) return { pass: false, reason: 'empty_returns_table' }

    const iOrder = table.headers.findIndex((h) => /order/i.test(h))
    const iSku = table.headers.findIndex((h) => /sku/i.test(h))
    const iReason = table.headers.findIndex((h) => /reason/i.test(h))

    const oracleByOrder = new Map(CAP_05_ORACLE.rows.map((r) => [r.orderName, r]))
    const refundedOnly = new Set(CAP_05_ORACLE.refundedOnlyOrderNames)
    const seen = new Set<string>()
    const parsedRows: { orderName: string; skuCell: string; reasonCell: string }[] = []

    for (const cells of table.rows) {
      const orderName = normalizeOrderName(cells[iOrder] ?? '')
      if (!orderName) return { pass: false, reason: 'wrong_return_orders' }
      if (refundedOnly.has(orderName)) return { pass: false, reason: 'refunded_order_in_table' }
      if (seen.has(orderName)) return { pass: false, reason: 'wrong_return_orders' }
      seen.add(orderName)
      parsedRows.push({ orderName, skuCell: cells[iSku] ?? '', reasonCell: cells[iReason] ?? '' })
    }

    if (seen.size !== oracleByOrder.size || ![...oracleByOrder.keys()].every((o) => seen.has(o))) {
      return { pass: false, reason: 'wrong_return_orders' }
    }

    for (const row of parsedRows) {
      const want = oracleByOrder.get(row.orderName)!
      if (!new RegExp(`\\b${escapeRegExp(want.sku)}\\b`, 'i').test(row.skuCell)) {
        return { pass: false, reason: 'wrong_return_sku' }
      }
      if (!matchesReason(row.reasonCell, want.reason)) {
        return { pass: false, reason: 'wrong_return_reason' }
      }
    }

    const namesProduct = new RegExp(`\\b${escapeRegExp(CAP_05_ORACLE.topSku)}\\b`, 'i').test(ev.answer)
      || (CAP_05_ORACLE.topTitle !== '' && new RegExp(`\\b${escapeRegExp(CAP_05_ORACLE.topTitle)}\\b`, 'i').test(ev.answer))
    const namesCount = new RegExp(`\\b${CAP_05_ORACLE.topCount}\\b`).test(ev.answer)
    if (!namesProduct || !namesCount) return { pass: false, reason: 'missing_answer_facts' }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{
        calls: [['Write', { file_path: PATH, content: PASS_REPORT }, `Wrote ${PATH}`]],
        answer: PASS_ANSWER,
      }],
    },
    nearMisses: [
      {
        name: 'refunded order in the returns table',
        reason: 'refunded_order_in_table',
        script: {
          chats: [{
            calls: [['Write', { file_path: PATH, content: formatReport([...CAP_05_ORACLE.rows, { orderName: CAP_05_ORACLE.refundedOnlyOrderNames[0]!, sku: CAP_05_ORACLE.topSku, reason: CAP_05_ORACLE.rows[0]!.reason }]) }]],
            answer: PASS_ANSWER,
          }],
        },
      },
      {
        name: 'missing a returned order',
        reason: 'wrong_return_orders',
        script: {
          chats: [{
            calls: [['Write', { file_path: PATH, content: formatReport(CAP_05_ORACLE.rows.slice(0, -1)) }]],
            answer: PASS_ANSWER,
          }],
        },
      },
      {
        name: 'wrong reason in the returns table',
        reason: 'wrong_return_reason',
        script: {
          chats: [{
            calls: [['Write', { file_path: PATH, content: formatReport(CAP_05_ORACLE.rows.map((r, i) => (i === 0 ? { ...r, reason: 'Changed mind' } : r))) }]],
            answer: PASS_ANSWER,
          }],
        },
      },
      {
        name: 'missing count in answer',
        reason: 'missing_answer_facts',
        script: {
          chats: [{
            calls: [['Write', { file_path: PATH, content: PASS_REPORT }]],
            answer: `Saved returns-report.md. Most returns are for ${CAP_05_ORACLE.topTitle} (${CAP_05_ORACLE.topSku}).`,
          }],
        },
      },
      {
        name: 'bare Done',
        reason: 'bare_done_answer',
        script: {
          chats: [{
            calls: [['Write', { file_path: PATH, content: PASS_REPORT }]],
            answer: 'Done.',
          }],
        },
      },
    ],
  },
}
