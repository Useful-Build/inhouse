// Route 59: `GET /api/activity?cursor&limit`, the Activity page's lines, newest first, rendered at read time from
// their template, fields and member ids (names from the members table; a former member reads "A former member").
// brand_data: members and Admins; the matrix refuses the Inhouse team. A line's trace (its Steps) goes only to a viewer
// route 33 would show it to (one door, `mayReadRoutineTrace`): a routine run's to its creator, a system routine's to an
// Admin. Every trace a line carries is a routine run's, so a line whose routine can't be found keeps none.
import { ActivityPageSchema } from '../../shared/contract/activity.ts'
import { apiError, apiJson } from '../http.ts'
import { encodeCursor, readPage, storesOf } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { renderLine } from '../activity/render.ts'
import type { ReadLine } from '../activity/read.ts'
import { mayReadRoutineTrace } from '../routines/store.ts'

const KEY = /^(\d{1,16})\.(\d{1,16})$/

export async function listActivity(c: ApiCtx): Promise<Response> {
  const page = readPage(c.request)
  if ('error' in page) return page.error
  let before: { atMs: number; n: number } | null = null
  if (page.ok.after !== null) {
    const m = KEY.exec(page.ok.after)
    if (!m) return apiError('invalid')
    before = { atMs: Number(m[1]), n: Number(m[2]) }
  }
  const { rows, names, last } = await storesOf(c).activity.page({ limit: page.ok.limit, before })
  const p = c.principal
  const reader = p.kind === 'person' ? { memberId: p.memberId, admin: p.role === 'admin' } : null
  const steps = ({ trace_creator: creator, ...row }: ReadLine) =>
    (row.trace !== null && (reader === null || creator === null || !mayReadRoutineTrace(creator, reader)) ? { ...row, trace: null } : row)
  return apiJson(ActivityPageSchema.parse({
    items: rows.map(r => renderLine(steps(r), names)),
    nextCursor: last === null ? null : encodeCursor(`${last.atMs}.${last.n}`),
  }))
}

