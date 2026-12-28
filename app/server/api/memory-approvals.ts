// Team memory approval: routes 77, 78 and 188. Who may call each is the matrix's (Admins; a Member only 188); the rules on the fact (brand, waiting, its rev) are the
// store's, in its one guarded statement, with the decision's audit line in the same batch.
import { argsCharProblem } from '../../shared/mcp-args-guard.ts'
import { MemoryForgetInputSchema, MemoryIdSchema } from '../../shared/contract/memory.ts'
import { MemoryApproveInputSchema } from '../../shared/contract/memory-approvals.ts'
import type { ProposalStanding, WaitingMemory, WaitingMemoryList } from '../../shared/contract/memory-approvals.ts'
import { apiError, apiJson } from '../http.ts'
import { readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { CONTACT_DETAILS_NOTE, personalDataIn } from '../mcp/tools/memory/personal-data.ts'
import { decisionLine, somethingWaits, WAITING_MAX } from '../mcp/tools/memory/store.ts'
import type { DecidedResult, Fact } from '../mcp/tools/memory/store.ts'
import { z } from 'zod'

/** Beside a fact whose text doesn't show all it holds. */
const HIDDEN_CHARACTER_NOTE = "Holds a character you can't see. Reject it and have it written again."

/** What waits on a team fact, as route 77 lists it: a new fact, or a proposal beside the approved words. Anything else from the store is a bug: it throws (500), never a quiet row. */
const waitingLine = (f: Fact): WaitingMemory => {
  if (f.scope !== 'brand' || (f.status !== 'waiting' && f.pending === null)) throw new Error(`route 77: nothing waits on ${f.id}`)
  const text = f.pending === null ? f.text : f.pending.text ?? ''
  // The memory tools refuse such a character; a fact saved before they did may hold one.
  const note = [
    ...(personalDataIn(text) !== null ? [CONTACT_DETAILS_NOTE] : []),
    ...(argsCharProblem({ text }) !== null ? [HIDDEN_CHARACTER_NOTE] : []),
  ].join('. ')
  return { ...decisionLine(f), kind: 'memory', scope: 'brand', waiting: true, ...(note === '' ? {} : { note }) }
}

const answer = (r: DecidedResult): Response =>
  'ok' in r ? apiJson(decisionLine(r.ok)) : 'conflict' in r ? apiError('conflict', { current: decisionLine(r.conflict) }) : apiError('not_found')

/** Route 77, `GET /api/memory/waiting`: what waits on the team's facts, newest first, at most 200 (`WaitingMemoryList`). */
export async function listWaitingMemory(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  const p = c.principal
  if (p.kind === 'service') throw new Error(`${p.name} has no waiting list`)
  const facts = await storesOf(c).memory.waiting(WAITING_MAX)
  const data: WaitingMemoryList = { facts: facts.map(waitingLine) }
  return apiJson(data)
}

/**
 * Route 78, `PUT /api/memory/brand/:id/approved` `{ approved, ifRev, proposal? }`: approve or reject what waits on a
 * team fact, at the rev last read. A person fact or an unknown id is 404; nothing waiting at that rev is a conflict with
 * the fact as it is, and so is a decision that doesn't name what waits. Whoever proposed it gets a bell.
 */
export async function approveBrandMemory(c: ApiCtx): Promise<Response> {
  const id = MemoryIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, MemoryApproveInputSchema)
  if ('error' in body) return body.error
  const { memory, memoryNotices } = storesOf(c)
  const found = await memory.byId(id.data)
  if (!found || found.scope !== 'brand') return apiError('not_found')
  const at = writer(c)
  const { approved, ifRev, proposal } = body.ok
  const waits = found.pending === null ? undefined : found.pending.text === null ? 'retire' : 'change'
  // At any other rev the store answers the conflict; at this one, `found` is what the decision would land on.
  if (found.rev === ifRev && proposal !== waits) return answer({ conflict: found })
  const r = await memory.setBrandApproved({ id: id.data, approved, ifRev }, at)
  if ('ok' in r) {
    await memoryNotices.decided(r.was, { approved, by: at.actorId, nowMs: at.nowMs })
    await memoryNotices.settleWaiting(at.nowMs)
  }
  return answer(r)
}

/**
 * Route 188, `GET /api/memory/brand/:id/proposals/:rev`: how the proposal a team fact held at that rev stands, for the
 * card in the chat that made it. Everyone reads the state; only an Admin gets the words that wait now, since a newer
 * proposal may come from another person's chat.
 */
export async function readProposal(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  const p = c.principal
  if (p.kind === 'service') throw new Error(`${p.name} has no proposals`)
  const id = MemoryIdSchema.safeParse(c.params.id)
  const rev = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(MemoryForgetInputSchema.shape.ifRev).safeParse(c.params.rev)
  if (!id.success || !rev.success) return apiError('not_found')
  const found = await storesOf(c).memory.proposal(id.data, rev.data)
  if (found === null) return apiError('not_found')
  const shows = p.role === 'admin' && (found.state === 'waiting' || found.state === 'replaced') && somethingWaits(found.fact)
  const data: ProposalStanding = { state: found.state, ...(shows ? { now: waitingLine(found.fact) } : {}) }
  return apiJson(data)
}
