// The one check before a model call (`ADMIT_ONE_CALL`): one call from the egress does what took four calls and a D1
// read. In order: the run token; the request's model against the turn's and its web search against the turn's switch,
// both as the turn started (the owner's choice: a switch flipped mid-turn applies from the next turn); then the room and the admission
// through the gate's ledger queue (gate.ts), and the grant confirmed in the same step, so its 60 s lease runs from here.
// The cap stays read live by the ledger on every extend.
//
// The confirm merged in: a caller gone by the time the answer lands releases the call `unsent` (the egress), and an answer
// lost on the way is cut by its lease at its worst case after 60 s: over, never under. A loose call may be granted beside
// its extend (it rides, gate.ts): answered `unheld`, so the egress sends its first renew beside its request and stops the
// request when that renew answers `gone` (the ledger refused the extend and the gate cut the call).
import { CATALOG } from '../../model/catalog.ts'
import type { Price } from '../../model/catalog.ts'
import { clampMaxTokens, priceWorst } from '../../model/pricing.ts'
import type { InputRate, PriceModifiers } from '../../model/pricing.ts'
import { MIN_CLAMPED_OUTPUT_TOKENS } from '../../model/request.ts'
import { safeError } from '../../safe-error.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'
import type { ModelGate } from './gate.ts'
import type { ModelAdmitAnswer, ModelAdmitAsk, ModelCallWorst } from './ports.ts'
import type { EgressRoute, RunGrant, TokenRefusal } from './tokens.ts'

/** What the check reads of the BrandAgent: its token check (with the turn's own facts), its gate and its rows. */
export interface AdmitModelParts {
  checkRunToken(tokenHash: string, route: EgressRoute): RunGrant | { refused: TokenRefusal }
  readonly gate: ModelGate
  sql: SqlStorage
  now(): number
}

const CONFIRM = { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 0 }

export async function admitModel(p: AdmitModelParts, ask: ModelAdmitAsk): Promise<ModelAdmitAnswer> {
  const grant = p.checkRunToken(ask.tokenHash, 'model')
  if ('refused' in grant) return { token: grant.refused }
  // The turn's model, its side model and its helpers' model, nothing else; each was on when it was resolved.
  if (ask.model !== grant.model && ask.model !== grant.sideModel && ask.model !== grant.subagentModel) return { wrongModel: true }
  if (ask.searches) {
    const on = p.sql.exec<{ web_search: string | null }>('SELECT web_search FROM turns WHERE turn_id = ?', grant.turnId).toArray()[0]?.web_search === 'on'
    if (!on) return { searchOff: true }
  }
  const call = ask.call
  if (call.kind === 'check') return { count: true, grant }
  const { turnId } = grant
  return withSpan('model.gate', {
    'inhouse.turn_id': turnId, 'inhouse.run_id': grant.runId, 'inhouse.chat_id': grant.chatId, 'inhouse.request_id': grant.requestId,
    'inhouse.call_id': ask.callId, 'inhouse.bound': call.kind,
  }, async span => {
    const started = p.now()
    let worst = call.worst
    let a
    if (call.kind === 'bytes') a = await p.gate.admitBytes(turnId, ask.callId, worst)
    else {
      if (call.clamp !== null) worst = await clampToRoom(p.gate, turnId, worst, call.clamp)
      a = await p.gate.admit(turnId, ask.callId, worst)
    }
    span.setAttribute('inhouse.wait_ms', Math.max(0, p.now() - started))
    span.setAttribute('inhouse.worst_micro', worst.micro)
    // A refusal, `busy` or `count` is the gate doing its job (a cap, a budget, a closed turn, a loose bound), not an error.
    markOutcome(span, 'granted' in a ? 'granted' : 'busy' in a ? 'busy' : 'count' in a ? 'count' : a.refused, false)
    if ('count' in a) return { count: true as const, grant }
    if (!('granted' in a)) return a
    const unheld = 'unheld' in a
    span.setAttribute('inhouse.unheld', unheld)
    if ('gone' in p.gate.renew(turnId, ask.callId, CONFIRM)) return { gone: true as const }
    return unheld ? { granted: true as const, grant, worst, unheld: true as const } : { granted: true as const, grant, worst }
  })
}

/**
 * A lone counted call whose worst case doesn't fit what's left under the cap holds `max_tokens` clamped to fit (as the
 * egress clamps it without this switch). The room read failing gives no clamp: admission decides as asked.
 */
async function clampToRoom(gate: ModelGate, turnId: string, worst: ModelCallWorst, clamp: { rate: InputRate; modifiers: PriceModifiers }): Promise<ModelCallWorst> {
  const entry = CATALOG.find(m => m.apiId === worst.model)
  if (!entry || entry.price === null) throw new Error(`no price for ${worst.model}`)
  const price = entry.price as Price
  let room: number | null
  try {
    room = await gate.room(turnId, worst.micro)
  } catch (e) {
    console.error({ event: 'model_room_failed', turnId, error: safeError(e) })
    return worst
  }
  if (room === null) return worst
  const priced = { inputTokens: worst.inputTokens, rate: clamp.rate, searchUses: 0 }
  const maxTokens = clampMaxTokens(price, clamp.modifiers, priced, worst.maxTokens, MIN_CLAMPED_OUTPUT_TOKENS, room)
  if (maxTokens === null) return worst
  return { ...worst, maxTokens, micro: priceWorst(price, clamp.modifiers, { ...priced, maxTokens }) }
}
