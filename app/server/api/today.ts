// Today's routes. Row 57 `GET /api/today`: the cards to show and the set-aside records.
// Row 58 `PUT /api/today/:id/aside` `{ reason, ifRev }`: a snooze, a dismissal or an Undo (null), audited
// (`today.set_aside`) and, for a set-aside, an Activity line from a fixed template. Both are brand_data: members and
// Admins; the matrix refuses the Inhouse team. An item's trace (its Steps) is a routine run's, and goes only to a viewer
// route 33 would show it to (one door, `mayReadRoutineTrace`); an item whose run can't be found keeps none.
import { TodayItemIdSchema } from '../../shared/contract/audit.ts'
import { SetAsideBodySchema, TodayAnswerSchema } from '../../shared/contract/today.ts'
import { apiError, apiJson } from '../http.ts'
import { readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { mayReadRoutineTrace } from '../routines/store.ts'
import { z } from 'zod'

export async function getToday(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  const stores = storesOf(c)
  const answer = await stores.today.read(c.nowMs)
  const p = c.principal
  const reader = p.kind === 'person' ? { memberId: p.memberId, admin: p.role === 'admin' } : null
  const traces = [...new Set(answer.items.flatMap(i => (i.trace === undefined ? [] : [i.trace])))]
  const creators = new Map(await Promise.all(traces.map(async t => [t, await stores.routines.routineRunCreator(t)] as const)))
  const readable = (t: string) => { const creator = creators.get(t) ?? null; return reader !== null && creator !== null && mayReadRoutineTrace(creator, reader) }
  const items = answer.items.map(({ trace, ...item }) => (trace === undefined || !readable(trace) ? item : { ...item, trace }))
  return apiJson(TodayAnswerSchema.parse({ ...answer, items }))
}

export async function putAside(c: ApiCtx): Promise<Response> {
  const id = TodayItemIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, SetAsideBodySchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).today.setAside({ id: id.data, reason: body.ok.reason, ifRev: body.ok.ifRev }, writer(c))
  if ('ok' in done) return apiJson(done.ok)
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  return apiError('not_found')
}
