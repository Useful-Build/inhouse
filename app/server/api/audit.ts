// Routes 19 and 20 (p2-design section 8): the audit log, read in keyset pages newest first, and its CSV export. Each
// line names its actor by their current name and says what happened through app/shared/audit-text.ts, the same text
// the page and the CSV show.
import { auditText, toolChangesText } from '../../shared/audit-text.ts'
import type { AuditLine } from '../../shared/contract/audit.ts'
import { auditCsvHeader, csvRow } from '../../shared/csv.ts'
import { apiError, apiJson } from '../http.ts'
import { csvClock } from './csv-clock.ts'
import { encodeCursor, readPage, readQuery, storesOf } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import type { StoredLine } from '../db/audit-read.ts'
import type { Stores } from '../db/stores.ts'
import { BRAND_OWNER } from '../db/settings.ts'
import { DEFAULT_TZ } from '../usage/month.ts'
import { z } from 'zod'

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

type Named = { names: Record<string, string>; routines: Record<string, string>; unreviewed: ReadonlySet<string> }
const toLine = (l: StoredLine, { names, routines, unreviewed }: Named): AuditLine => ({
  id: l.id, at: instant(l.atMs), actorId: l.actorId, who: l.who, ...auditText(l.args, id => names[id] ?? null, id => routines[id] ?? null, id => unreviewed.has(id)),
})

/** A tool's change, and whether another line is the same refresh's: one sync writes them in one batch (one time and actor). */
const toolChange = (l: StoredLine) => (l.args.action === 'connection.tool_changed' ? l.args : null)
const sameRefresh = (a: StoredLine, b: StoredLine) =>
  a.atMs === b.atMs && a.actorId === b.actorId && toolChange(a)?.accountId === toolChange(b)?.accountId && toolChange(b) !== null

/**
 * The page's lines: one refresh's tool changes on one connection read as one line (a refresh that brings five tools
 * isn't five lines). Only the page joins them, within a page; the CSV keeps a line per change.
 */
export function pageLines(lines: readonly StoredLine[], named: Named): AuditLine[] {
  const out: AuditLine[] = []
  for (let i = 0; i < lines.length;) {
    const first = lines[i]!
    let end = i + 1
    while (toolChange(first) !== null && end < lines.length && sameRefresh(first, lines[end]!)) end++
    const group = lines.slice(i, end).map(toolChange).filter(c => c !== null)
    out.push(group.length > 1
      ? { id: first.id, at: instant(first.atMs), actorId: first.actorId, who: first.who, ...toolChangesText(group[0]!.accountId, group) }
      : toLine(first, named))
    i = end
  }
  return out
}

/** Route 19, `GET /api/audit?cursor&limit`: `{ items: AuditLine[], nextCursor }`, newest first. */
export async function readAudit(c: ApiCtx): Promise<Response> {
  const page = readPage(c.request)
  if ('error' in page) return page.error
  let beforeId: number | null = null
  if (page.ok.after !== null) {
    if (!/^[1-9]\d{0,15}$/.test(page.ok.after)) return apiError('invalid')
    beforeId = Number(page.ok.after)
  }
  const stores = storesOf(c)
  const { lines, lastId, ...named } = await stores.audit.page({ limit: page.ok.limit, beforeId })
  return apiJson({ items: pageLines(lines, named), nextCursor: lastId === null ? null : encodeCursor(String(lastId)) })
}

/** Lines per page while the export streams. */
const EXPORT_PAGE = 200

/**
 * Route 20, `GET /api/audit/export.csv`: every line, newest first, as CSV, streamed page by page. The first page is read
 * before the answer starts, so a D1 failure is a 503 and not a cut-off file; the pages follow the log as it was when the
 * export began (ids below the first line's). Times are in the brand's zone, as the page shows them.
 */
export async function exportAudit(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  const stores = storesOf(c)
  // Absent, or null after a reset, is the default zone. A stored zone no runtime knows fails here, before any byte is sent.
  const zoneRow = (await stores.settings.list(BRAND_OWNER, 'brand')).find(r => r.key === 'g:tz')
  const timeZone = zoneRow?.value ?? DEFAULT_TZ
  if (typeof timeZone !== 'string') throw new Error('audit export: the brand time zone is not a string')
  const when = csvClock(timeZone)
  let next: Awaited<ReturnType<Stores['audit']['page']>> | null = await stores.audit.page({ limit: EXPORT_PAGE, beforeId: null })
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(csvRow(auditCsvHeader(timeZone))))
    },
    async pull(controller) {
      if (!next) return controller.close()
      const { lines, lastId, ...named } = next
      controller.enqueue(encoder.encode(lines.map(l => {
        const line = toLine(l, named)
        return csvRow([when(line.at.ms), line.who, line.what, line.detail])
      }).join('')))
      next = lastId === null ? null : await stores.audit.page({ limit: EXPORT_PAGE, beforeId: lastId })
    },
  })
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="inhouse-audit-log.csv"',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
