// The team's rules for the store check, for members and Admins alike. Row 191 `GET /api/today/rules`: the open ones. Row
// 192 `POST /api/today/rules`: one more, from the sentence a person confirmed; the same rule again answers the open one.
// Row 193 `DELETE /api/today/rules/:id`: it stops at the next check. Each change writes an audit and an Activity line.
import { AddCheckRuleSchema, AddedCheckRuleSchema, CheckRuleIdSchema, CheckRulesSchema } from '../../shared/contract/check-rules.ts'
import { RULES_FULL } from '../../shared/contract/error-codes.ts'
import { apiError, apiJson } from '../http.ts'
import { readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { z } from 'zod'

export async function listCheckRules(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  return apiJson(CheckRulesSchema.parse({ rules: await storesOf(c).checkRules.list() }))
}

export async function addCheckRule(c: ApiCtx): Promise<Response> {
  const body = await readBody(c.request, AddCheckRuleSchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).checkRules.add(body.ok, writer(c))
  return 'ok' in done ? apiJson(AddedCheckRuleSchema.parse(done.ok)) : apiError('invalid', { reason: RULES_FULL })
}

export async function removeCheckRule(c: ApiCtx): Promise<Response> {
  const id = CheckRuleIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const done = await storesOf(c).checkRules.remove(id.data, writer(c))
  return 'ok' in done ? new Response(null, { status: 204 }) : apiError('not_found')
}
