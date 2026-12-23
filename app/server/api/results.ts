// Route 190 `GET /api/results?period=2026-12` (or `week-<Monday>`): Results for one month or one week. `baseline`: members
// and Admins. The counts are the whole team's; a card's title and a task are only for who may open them (results/store.ts).
import { z } from 'zod'
import { ResultsAnswerSchema, ResultsPeriodSchema } from '../../shared/contract/results.ts'
import { readQuery, storesOf } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'

export async function getResults(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({ period: ResultsPeriodSchema }).strict())
  if ('error' in query) return query.error
  if (c.principal.kind !== 'person') return apiError('forbidden')
  const answer = await storesOf(c).results.read(query.ok.period, { memberId: c.principal.memberId, role: c.principal.role }, c.nowMs)
  return answer === null ? apiError('invalid') : apiJson(ResultsAnswerSchema.parse(answer))
}
