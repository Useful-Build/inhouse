// Team memory approval. A new brand fact waits until an Admin approves that exact revision or rejects it. A change to an
// approved one, or a request to retire it, waits beside the approved words, which count until then.
import { z } from 'zod'
import { MemoryForgetInputSchema, MemoryLineSchema } from './memory.ts'

/**
 * `PUT /api/memory/brand/:id/approved` (route 78): approve (`true`) or reject (`false`) what waits on a team fact, at the
 * rev last read. A stale rev, a fact nothing waits on, or a decision that doesn't name what waits (`proposal`) answers
 * `conflict` with the fact as it is, so nobody decides on something their page didn't show.
 */
export const MemoryApproveInputSchema = z.object({
  approved: z.boolean(), ifRev: MemoryForgetInputSchema.shape.ifRev,
  /** What the admin was shown beside the approved words: new words, or a request to retire them. Left out: a new fact. */
  proposal: z.enum(['change', 'retire']).optional(),
}).strict()

/**
 * A team fact something waits on: a new one, or an approved one with `proposed` words or `retiring`. `kind` lets the Approvals list show facts beside actions. `scope` and `waiting` are
 * pinned: a person fact or one that no longer waits on route 77 is a server bug, and fails the parse loudly.
 */
export const WaitingMemorySchema = MemoryLineSchema.extend({
  kind: z.literal('memory'),
  scope: z.literal('brand'),
  waiting: z.literal(true),
  /** Optional admin review note (for example, when the fact holds contact details. */
  note: z.string().optional(),
})
export type WaitingMemory = z.infer<typeof WaitingMemorySchema>

/** `GET /api/memory/waiting` (route 77): the brand's waiting facts, newest first, at most 200. */
export const WaitingMemoryListSchema = z.object({ facts: z.array(WaitingMemorySchema) })
export type WaitingMemoryList = z.infer<typeof WaitingMemoryListSchema>

/**
 * How a proposal stands, `GET /api/memory/brand/:id/proposals/:rev` (route 188), `rev` the fact's while it waited:
 * `replaced` by a newer proposal, `withdrawn` by whoever made it, or `removed` with the rule it was about.
 */
export const ProposalStandingSchema = z.object({
  state: z.enum(['waiting', 'approved', 'rejected', 'replaced', 'withdrawn', 'removed']),
  /** Admins only, while the proposal or a newer one waits: what a decision would land on now, at its own rev. */
  now: WaitingMemorySchema.optional(),
})
export type ProposalStanding = z.infer<typeof ProposalStandingSchema>
