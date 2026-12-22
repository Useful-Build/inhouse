// Today's routes. Row 57 `GET /api/today`: the cards to show and the set-aside records.
// Row 58 `PUT /api/today/:id/aside` `{ reason, ifRev }`: a snooze, a dismissal, a done or an Undo (null), audited
// (`today.set_aside`) and, for a set-aside, an Activity line from a fixed template. Both are `baseline`: members and
// Admins. An item's trace (its Steps) is a routine run's, wherever the answer carries the item, and goes only to a viewer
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
  const p = c.principal
  const reader = p.kind === 'person' ? { memberId: p.memberId, admin: p.role === 'admin' } : null
  const answer = await stores.today.read(c.nowMs, reader?.admin === true)
  // Every Problem the answer carries (the cards, the handled list and yesterday's cards) goes through the same check.
  const all = [...answer.items, ...answer.handled.map(h => h.item), ...answer.previous]
  const traces = [...new Set(all.flatMap(i => (i.trace === undefined ? [] : [i.trace])))]
  const creators = new Map(await Promise.all(traces.map(async t => [t, (await stores.routines.routineRunOf(t))?.creatorId ?? null] as const)))
  const readable = (t: string) => { const creator = creators.get(t) ?? null; return reader !== null && creator !== null && mayReadRoutineTrace(creator, reader) }
  const shown = <T extends { trace?: string }>({ trace, ...item }: T): Omit<T, 'trace'> & { trace?: string } => (trace === undefined || !readable(trace) ? item : { ...item, trace })
  return apiJson(TodayAnswerSchema.parse({
    ...answer,
    items: answer.items.map(shown),
    handled: answer.handled.map(h => ({ ...h, item: shown(h.item) })),
    previous: answer.previous.map(shown),
  }))
}

export async function putAside(c: ApiCtx): Promise<Response> {
  const id = TodayItemIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, SetAsideBodySchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).today.setAside({ id: id.data, ...body.ok }, writer(c))
  if ('ok' in done) return apiJson(done.ok)
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  return apiError('not_found')
}
