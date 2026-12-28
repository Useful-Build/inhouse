// Today's routes. Row 57 `GET /api/today`: the cards to show and the set-aside records.
// Row 58 `PUT /api/today/:id/aside` `{ reason, why?, rule?, ifRev }`: a snooze, a dismissal (with why, if they said, and the rule saved with it), a done or an Undo (null, which removes that rule), audited
// (`today.set_aside`) and, for a set-aside, an Activity line from a fixed template. Both are `baseline`: members and
// Admins. An item's trace (its Steps) is a routine run's, wherever the answer carries the item, and goes only to a viewer
// route 33 would show it to (one door, `mayReadRoutineTrace`); an item whose run can't be found keeps none.
// Row 179 `POST /api/today/:id/fix` `{ model }`: starts the fix of a card's problem in a task of the caller's own, so it
// is `personal`.
import { TodayItemIdSchema } from '../../shared/contract/audit.ts'
import { SetAsideBodySchema, StartFixBodySchema, StartFixResultSchema, TodayAnswerSchema } from '../../shared/contract/today.ts'
import { apiError, apiJson } from '../http.ts'
import { readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { mayReadRoutineTrace } from '../routines/store.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { CATALOG } from '../model/catalog.ts'
import type { CatalogModel } from '../model/catalog.ts'
import { fixTurn } from '../today/fixes.ts'
import type { Handler } from '../routes.ts'
import { actorOf, refused, resolveTurnSettings } from './runs.ts'
import { z } from 'zod'

export async function getToday(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  const stores = storesOf(c)
  const p = c.principal
  const reader = p.kind === 'person' ? { memberId: p.memberId, admin: p.role === 'admin' } : null
  const answer = await stores.today.read(c.nowMs, reader?.admin === true, reader?.memberId)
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

/**
 * Route 179 over a given catalogue (tests pass a priced copy). The claim comes before the turn, so two clicks can't both
 * send one: they share its key. A send refused or lost after the claim leaves the caller's fix open, and stopped a moment
 * later: their next click sends it, and anyone else's takes it over.
 */
export function startFixWith(catalog: readonly CatalogModel[]): Handler {
  return async c => {
    const by = actorOf(c.principal)
    if (!by) return apiError('forbidden')
    const id = TodayItemIdSchema.safeParse(c.params.id)
    if (!id.success) return apiError('not_found')
    const body = await readBody(c.request, StartFixBodySchema)
    if ('error' in body) return body.error
    const stores = storesOf(c)
    const resolved = await resolveTurnSettings(stores.settings, body.ok.model, catalog)
    if ('refused' in resolved) return refused(resolved)
    const agent = brandAgent(c.env)
    // The usual refusals are said before anything is claimed.
    if ((await agent.getPause()).paused) return apiError('forbidden', { reason: 'paused' })
    // Read before the claim, so a failed read leaves nothing claimed.
    const rules = await stores.checkRules.list()
    const claim = await stores.today.startFix(id.data, writer(c))
    if ('refused' in claim) return apiError('not_found')
    if ('taken' in claim) return apiError('conflict', { current: claim.taken })
    const { fix } = claim
    c.access.requireObject({ ownerId: fix.startedBy })
    if (fix.send) {
      const sent = await agent.submitFix({
        chatId: fix.chatId, by, ...resolved, requestId: c.requestId,
        input: fixTurn({ ...fix, rules }, body.ok.model),
      })
      // `key_reused`: this start's turn went out on an earlier click, with another model.
      if ('refused' in sent && sent.refused.reason !== 'key_reused') return refused(sent)
    }
    return apiJson(StartFixResultSchema.parse({ taskId: fix.chatId }))
  }
}
export const startFix: Handler = startFixWith(CATALOG)
