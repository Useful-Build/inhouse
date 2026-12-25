// Whether a card is always opened and answered by itself: it moves money or spends, can't be taken back, reaches a customer,
// is past a limit or on a tool nobody reviewed (any guardrail), or already holds several changes. Approvals lists these apart
// and the server never marks one as like another, so no group's yes can cover it.
import type { ActionCard } from './contract/actions.ts'

export const isAlone = (c: Pick<ActionCard, 'guardrail' | 'movesMoney' | 'spend' | 'reversible' | 'reachesCustomer' | 'batch' | 'steps'>): boolean =>
  c.guardrail !== undefined || c.movesMoney === true || c.spend !== undefined || !c.reversible || c.reachesCustomer || c.batch !== undefined || c.steps !== undefined
