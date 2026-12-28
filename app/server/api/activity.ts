// Route 59: `GET /api/activity?cursor&limit`, the Activity page's lines, newest first, rendered at read time from
// their template, fields and member ids (names from the members table; a former member reads "A former member").
// `baseline`: members and Admins. A line's trace (its Steps) goes only to a viewer
// route 33 would show it to (one door, `mayReadRoutineTrace`): a routine run's to its creator, a system routine's to an
// Admin. Every trace a line carries is a routine run's, so a line whose routine can't be found keeps none.
import { ActivityPageSchema } from '../../shared/contract/activity.ts'
import { apiError, apiJson } from '../http.ts'
import { encodeCursor, readPage, storesOf } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { renderLine } from '../activity/render.ts'
import type { ReadLine } from '../activity/read.ts'
import { mayReadRoutineTrace } from '../routines/store.ts'
import { mayReadRunChat } from '../routines/run-access.ts'
import type { RunAccess } from '../routines/run-access.ts'

const KEY = /^(\d{1,16})\.(\d{1,16})$/

type TraceRun = RunAccess & { routine_id: string; chat_id: string }

/** A routine run's report a line opens (route 175), only for a reader `mayReadRunChat` lets read it. */
function runOf(r: TraceRun | null, reader: { memberId: string } | null): { run?: { routineId: string; chatId: string } } {
  if (r === null || reader === null) return {}
  return mayReadRunChat(r, reader.memberId) ? { run: { routineId: r.routine_id, chatId: r.chat_id } } : {}
}

export async function listActivity(c: ApiCtx): Promise<Response> {
  const page = readPage(c.request)
  if ('error' in page) return page.error
  let before: { atMs: number; n: number } | null = null
  if (page.ok.after !== null) {
    const m = KEY.exec(page.ok.after)
    if (!m) return apiError('invalid')
    before = { atMs: Number(m[1]), n: Number(m[2]) }
  }
  const { rows, names, items, last } = await storesOf(c).activity.page({ limit: page.ok.limit, before })
  const p = c.principal
  const reader = p.kind === 'person' ? { memberId: p.memberId, admin: p.role === 'admin' } : null
  const lineOf = ({ trace_run, ...row }: ReadLine) => {
    const run = trace_run === null ? null : JSON.parse(trace_run) as TraceRun
    const steps = reader !== null && run !== null && mayReadRoutineTrace(run.creator_id, reader)
    return { ...renderLine(steps ? row : { ...row, trace: null }, names, items), ...runOf(run, reader) }
  }
  return apiJson(ActivityPageSchema.parse({
    items: rows.map(lineOf),
    nextCursor: last === null ? null : encodeCursor(`${last.atMs}.${last.n}`),
  }))
}

