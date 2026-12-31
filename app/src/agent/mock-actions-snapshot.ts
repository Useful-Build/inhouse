// A saved snapshot of the demo's actions (mock-actions.ts `snapshot`), checked on its way back from storage (`restore`).
import { NEEDS_CHECK } from '../../shared/contract/action-states'
import { isChatAsked } from './mock-chat-question'
import type { ActionsSnapshot } from './mock-actions'

const CARD_STATES: string[] = ['waiting', 'approved', 'sending', 'sent', 'failed', NEEDS_CHECK, 'undone', 'denied', 'withdrawn', 'expired']
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/**
 * A saved snapshot, hand-checked (the demo's bundle can't carry zod): only the shapes the demo wrote. `known`: the sample's
 * operations and limits, so a permission or a limit for one the demo doesn't have is refused.
 */
export function isSnapshot(v: unknown, known: { operations: Readonly<Record<string, unknown>>; ceiling: readonly { operation: string }[] }): v is ActionsSnapshot {
  if (!isObj(v) || v.v !== 1 || !Array.isArray(v.rows) || !Array.isArray(v.grants) || !Array.isArray(v.questions) || typeof v.granted !== 'number') return false
  return v.rows.every(r => isObj(r) && isObj(r.card) && typeof r.card.id === 'string' && CARD_STATES.includes(r.card.state as string) && typeof r.card.rev === 'number' && isObj(r.card.can) && (r.sendAtMs === null || typeof r.sendAtMs === 'number') && (r.again === undefined || typeof r.again === 'string'))
    && v.grants.every(g => isObj(g) && typeof g.id === 'string' && typeof g.operation === 'string' && typeof g.holder === 'string' && typeof g.rev === 'number' && typeof g.grantedAt === 'number' && Object.hasOwn(known.operations, g.operation as string)
      && (g.routine === undefined || (isObj(g.routine) && typeof g.routine.id === 'string' && typeof g.routine.name === 'string')))
    && v.questions.every(q => isObj(q) && typeof q.id === 'string' && (q.state === 'answered' || q.state === 'expired' || q.state === 'closed' || (q.state === 'open' && isChatAsked(q as { id: string }))) && typeof q.answer !== 'undefined')
    && (v.ceiling === undefined || (isObj(v.ceiling) && Object.entries(v.ceiling).every(([op, e]) => known.ceiling.some(c => c.operation === op) && isObj(e) && typeof e.rev === 'number' && typeof e.by === 'string' && typeof e.atMs === 'number'
      && typeof e.enabled === 'boolean' && (e.always === undefined || typeof e.always === 'boolean') && ['perDayMax', 'unitsMax', 'bulkThreshold', 'batchMax'].every(k => Number.isInteger(e[k])))))
}
