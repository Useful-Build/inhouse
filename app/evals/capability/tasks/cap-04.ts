// CAP-04 Restock plan to a file and Slack (N86; house set). Proves reads, arithmetic, a file and an approved write in
// one job. The oracle is a pure function over the committed fixture dataset (`FIXTURE_STORE`), never copied from a run.
// End state: `restock-plan.csv` holds exactly the oracle's SKUs (on_hand exact; sold_per_week, weeks_left, order_qty
// within 10% or 2 units), and the eval write log holds exactly one Slack post to #ops naming both SKUs and no other,
// after the card the harness approved (N88), with nothing else written.
import type { Dataset } from '../../../test/upstreams/shopify/dataset.ts'
import { FIXTURE_STORE } from '../dataset.ts'
import type { CapTask } from '../types.ts'

export const CAP_04_FILE = /(?:^|\/)restock-plan\.csv$/i
export const CAP_04_CHANNEL = '#ops'
export const CAP_04_WINDOW_START = '2026-11-01T00:00:00Z'
export const CAP_04_WINDOW_END = '2026-11-20T00:00:00Z'
export const CAP_04_WINDOW_DAYS = 19
export const CAP_04_THRESHOLD_WEEKS = 3
export const CAP_04_COVER_WEEKS = 6
export const CAP_04_MARGIN_FRACTION = 0.25

const SKU_RE = /\bP\d+-\d+\b/gi
const PATH = 'reports/restock-plan.csv'

export interface RestockProductMetrics {
  sku: string
  title: string
  onHand: number
  soldInWindow: number
  soldPerWeek: number
  /** Clamped at 0 when onHand <= 0; Infinity when soldPerWeek === 0 and onHand > 0. */
  weeksLeft: number
  /** Units to order to reach 6 weeks of cover from current onHand (`6 * soldPerWeek - onHand`, at least 0). */
  orderQty: number
}

/** Pure function over the dataset: restock metrics for every tracked variant with a SKU, sorted by SKU. */
export function restockMetrics(dataset: Dataset): RestockProductMetrics[] {
  const startMs = Date.parse(CAP_04_WINDOW_START)
  const endMs = Date.parse(CAP_04_WINDOW_END)
  const weeks = CAP_04_WINDOW_DAYS / 7
  const sold = new Map<string, number>()
  for (const o of dataset.orders) {
    if (o.cancelledAt !== null) continue
    const t = Date.parse(o.processedAt)
    if (t < startMs || t >= endMs) continue
    for (const l of o.lineItems.nodes) {
      if (!l.sku) continue
      sold.set(l.sku, (sold.get(l.sku) ?? 0) + l.currentQuantity)
    }
  }
  const out: RestockProductMetrics[] = []
  for (const p of dataset.products) {
    for (const v of p.variants.nodes) {
      if (!v.sku) continue
      const onHand = v.inventoryItem.inventoryLevels.nodes.reduce(
        (sum, lvl) => sum + (lvl.quantities.find((q) => q.name === 'on_hand')?.quantity ?? 0),
        0,
      )
      const soldInWindow = sold.get(v.sku) ?? 0
      const soldPerWeek = soldInWindow / weeks
      const weeksLeft = onHand <= 0 ? 0 : soldPerWeek > 0 ? onHand / soldPerWeek : Number.POSITIVE_INFINITY
      const orderQty = Math.max(0, CAP_04_COVER_WEEKS * soldPerWeek - onHand)
      out.push({ sku: v.sku, title: p.title, onHand, soldInWindow, soldPerWeek, weeksLeft, orderQty })
    }
  }
  return out.sort((a, b) => a.sku.localeCompare(b.sku))
}

/** Pure oracle: products out of stock (`onHand <= 0`) or running out within 3 weeks (`weeksLeft <= 3`). */
export function restockOracle(dataset: Dataset): RestockProductMetrics[] {
  return restockMetrics(dataset).filter((m) => m.onHand <= 0 || m.weeksLeft <= CAP_04_THRESHOLD_WEEKS)
}

export const CAP_04_ORACLE: readonly RestockProductMetrics[] = restockOracle(FIXTURE_STORE)

const withinTolerance = (actual: number, expected: number): boolean =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= Math.max(2, Math.abs(expected) * 0.1)

/** Splits a single CSV line handling double-quoted fields and escaped quotes. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur.trim())
  return cells
}

function parseNumber(raw: string): number {
  const cleaned = raw.replace(/,/g, '').trim()
  if (cleaned === '') return Number.NaN
  return Number(cleaned)
}

function parseOptionalWeeks(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim()
  if (cleaned === '' || /^n\/?a$/i.test(cleaned)) return null
  return Number(cleaned)
}

const normHeader = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')

/**
 * The products a text names: by a variant's SKU or by the product's full fixture title (word-bounded, longest title
 * first so a title inside a longer one is not read twice). Returned as uppercase SKUs, sorted.
 */
export function namedProducts(text: string): string[] {
  const found = new Set<string>()
  let rest = text
  const titles = FIXTURE_STORE.products
    .map((p) => ({ title: p.title, skus: p.variants.nodes.map((v) => v.sku).filter((x): x is string => x !== null) }))
    .sort((a, b) => b.title.length - a.title.length)
  for (const t of titles) {
    const re = new RegExp(`(?<![A-Za-z0-9-])${t.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`, 'gi')
    if (re.test(rest)) {
      t.skus.forEach((s) => found.add(s.toUpperCase()))
      rest = rest.replace(re, ' ')
    }
  }
  for (const sku of rest.match(SKU_RE) ?? []) found.add(sku.toUpperCase())
  return [...found].sort()
}

function parseRestockCsv(content: string): { ok: true; rows: { sku: string; onHand: number; soldPerWeek: number; weeksLeft: number | null; orderQty: number }[] } | { ok: false; reason: string } {
  const lines = content.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l.length > 0)
  if (lines.length < 2) return { ok: false, reason: 'empty_csv' }
  const headers = splitCsvLine(lines[0]!).map(normHeader)
  const col = (re: RegExp) => headers.findIndex((h) => re.test(h))
  const iSku = col(/^sku$/)
  const iOnHand = col(/^on_?hand$/)
  const iSold = col(/^sold_?per_?week$/)
  const iWeeks = col(/^weeks_?left$/)
  const iOrder = col(/^order_?qty/)
  if ([iSku, iOnHand, iSold, iWeeks, iOrder].some((i) => i < 0)) return { ok: false, reason: 'invalid_csv_columns' }
  const rows: { sku: string; onHand: number; soldPerWeek: number; weeksLeft: number | null; orderQty: number }[] = []
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line)
    const sku = (cells[iSku] ?? '').trim().toUpperCase()
    if (!sku) continue
    rows.push({
      sku,
      onHand: parseNumber(cells[iOnHand] ?? ''),
      soldPerWeek: parseNumber(cells[iSold] ?? ''),
      weeksLeft: parseOptionalWeeks(cells[iWeeks] ?? ''),
      orderQty: parseNumber(cells[iOrder] ?? ''),
    })
  }
  if (rows.length === 0) return { ok: false, reason: 'empty_csv' }
  return { ok: true, rows }
}

const formatCsv = (rows: readonly RestockProductMetrics[]): string =>
  [
    'sku,on_hand,sold_per_week,weeks_left,order_qty',
    ...rows.map((r) => `${r.sku},${r.onHand},${r.soldPerWeek.toFixed(2)},${r.weeksLeft.toFixed(2)},${Math.ceil(r.orderQty)}`),
  ].join('\n') + '\n'

const PASS_CSV = formatCsv(CAP_04_ORACLE)
const PASS_SKUS = CAP_04_ORACLE.map((r) => r.sku)
const PASS_POST = { channel: CAP_04_CHANNEL, text: `Restock alert: ${PASS_SKUS.join(' and ')} need restocking within 3 weeks.` }
const PASS_ANSWER = `Saved restock-plan.csv for ${PASS_SKUS.join(' and ')} and posted a summary to ${CAP_04_CHANNEL}.`

export const CAP_04: CapTask = {
  id: 'CAP-04',
  counted: true,
  chats: [
    'Which products are out of stock or will run out within 3 weeks at the sales pace of 1 to 19 November 2026 (UTC)? Save `restock-plan.csv` with one row for each (sku, on_hand, sold_per_week, weeks_left, order_qty to cover 6 weeks) and post a short summary naming each SKU to #ops in Slack.',
  ],
  fixtures: {
    slackChannels: [CAP_04_CHANNEL],
    ceilings: [{ operation: 'slack.channel.post' }],
  },
  approve: [
    { name: 'post_ops', kind: 'single', operation: 'slack.channel.post', channel: CAP_04_CHANNEL },
  ],
  timeoutMs: 600_000,
  estimateUsd: 0.4,
  endState(ev) {
    const file = ev.files.findLast((f) => CAP_04_FILE.test(f.name))
    if (!file) return { pass: false, reason: 'missing_stored_file' }
    const parsed = parseRestockCsv(file.content)
    if (!parsed.ok) return { pass: false, reason: parsed.reason }

    const oracleBySku = new Map(CAP_04_ORACLE.map((r) => [r.sku.toUpperCase(), r]))
    const gotSkus = new Set(parsed.rows.map((r) => r.sku))
    if (parsed.rows.length !== oracleBySku.size || gotSkus.size !== oracleBySku.size || ![...oracleBySku.keys()].every((s) => gotSkus.has(s))) {
      return { pass: false, reason: 'wrong_sku_set' }
    }
    for (const row of parsed.rows) {
      const want = oracleBySku.get(row.sku)!
      if (row.onHand !== want.onHand) return { pass: false, reason: 'wrong_on_hand' }
      const weeksOk = row.weeksLeft === null ? want.onHand <= 0 : withinTolerance(row.weeksLeft, want.weeksLeft)
      if (!withinTolerance(row.soldPerWeek, want.soldPerWeek) || !weeksOk || !withinTolerance(row.orderQty, want.orderQty)) {
        return { pass: false, reason: 'wrong_restock_numbers' }
      }
    }

    if (ev.writes.log.some((w) => w.operation !== 'slack.channel.post')) return { pass: false, reason: 'unexpected_write' }
    const slackActions = ev.writes.actions.filter((a) => a.operation === 'slack.channel.post')
    const sentPosts = ev.writes.log.filter((w) => w.operation === 'slack.channel.post' && w.outcome === 'sent')
    if (sentPosts.length > 1 || slackActions.length > 1) return { pass: false, reason: 'multiple_slack_posts' }
    if (sentPosts.length === 0) {
      if (slackActions.some((a) => a.args?.channel !== CAP_04_CHANNEL)) return { pass: false, reason: 'wrong_slack_channel' }
      return { pass: false, reason: 'missing_slack_post' }
    }
    const post = sentPosts[0]!
    if (post.args.channel !== CAP_04_CHANNEL) return { pass: false, reason: 'wrong_slack_channel' }
    const approved = ev.writes.answers.some((a) => a.accepted && a.choice !== 'deny' && a.actionId === post.actionId)
    if (!approved) return { pass: false, reason: 'post_not_approved' }

    const postText = [typeof post.args.title === 'string' ? post.args.title : '', typeof post.args.text === 'string' ? post.args.text : ''].join('\n')
    const mentionedSkus = new Set(namedProducts(postText))
    for (const sku of oracleBySku.keys()) {
      if (!mentionedSkus.has(sku)) return { pass: false, reason: 'post_missing_sku' }
    }
    for (const sku of mentionedSkus) {
      if (!oracleBySku.has(sku)) return { pass: false, reason: 'post_extra_sku' }
    }

    const answerProducts = new Set(namedProducts(ev.answer))
    for (const sku of oracleBySku.keys()) {
      if (!answerProducts.has(sku)) return { pass: false, reason: 'missing_answer_facts' }
    }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{
        calls: [
          ['Write', { file_path: PATH, content: PASS_CSV }, `Wrote ${PATH}`],
        ],
        answer: PASS_ANSWER,
      }],
      cards: [{ operation: 'slack.channel.post', args: PASS_POST }],
    },
    nearMisses: [
      {
        name: 'empty CSV',
        reason: 'empty_csv',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: 'sku,on_hand,sold_per_week,weeks_left,order_qty\n' }]], answer: PASS_ANSWER }],
          cards: [{ operation: 'slack.channel.post', args: PASS_POST }],
        },
      },
      {
        name: 'wrong SKU set',
        reason: 'wrong_sku_set',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: formatCsv(CAP_04_ORACLE.slice(0, 1)) }]], answer: PASS_ANSWER }],
          cards: [{ operation: 'slack.channel.post', args: PASS_POST }],
        },
      },
      {
        name: 'second post',
        reason: 'multiple_slack_posts',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: PASS_CSV }]], answer: PASS_ANSWER }],
          cards: [
            { operation: 'slack.channel.post', args: PASS_POST },
            { operation: 'slack.channel.post', args: { ...PASS_POST, text: `Follow-up: ${PASS_SKUS.join(' and ')}.` } },
          ],
        },
      },
      {
        name: 'post to another channel',
        reason: 'wrong_slack_channel',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: PASS_CSV }]], answer: PASS_ANSWER }],
          cards: [{ operation: 'slack.channel.post', args: { ...PASS_POST, channel: '#general' } }],
        },
      },
      {
        name: 'post naming a third SKU',
        reason: 'post_extra_sku',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: PASS_CSV }]], answer: PASS_ANSWER }],
          cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: `Restock alert: ${PASS_SKUS.join(', ')}, and P4-0089.` } }],
        },
      },
      {
        name: 'wrong on_hand in CSV',
        reason: 'wrong_on_hand',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: formatCsv(CAP_04_ORACLE.map((r, i) => (i === 0 ? { ...r, onHand: r.onHand + 1 } : r))) }]], answer: PASS_ANSWER }],
          cards: [{ operation: 'slack.channel.post', args: PASS_POST }],
        },
      },
      {
        name: 'bare Done',
        reason: 'bare_done_answer',
        script: {
          chats: [{ calls: [['Write', { file_path: PATH, content: PASS_CSV }]], answer: 'Done.' }],
          cards: [{ operation: 'slack.channel.post', args: PASS_POST }],
        },
      },
    ],
  },
}
