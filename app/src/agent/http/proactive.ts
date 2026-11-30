// Stage 1 M5 (M5-A; routes 180, 181, 189 and 190): Proactive's settings and the Slack channels background work may read, over HTTP.
// Refusing stubs: each rejects as the route does until its package lands (not built), so a call made before M5-S, M5-K and
// M5-U1 never looks as if it went through. M5-U1 fills the bodies here (no zod: the entry's size budget; the transport parses each
// answer with the lazily loaded schemas). This module loads on the first call, never with Today.
import type { ProactiveSlackChannels, ProactiveState, ProactiveUpdate, PutProactiveSlackChannels } from '../../../shared/contract/proactive'
import { PROACTIVE_REFUSAL } from '../../../shared/contract/error-codes'
import { AgentError } from '../types'
import type { Transport } from './transport'

const notBuilt = (): Promise<never> => Promise.reject(new AgentError('unavailable', "Proactive isn't built yet.", { reason: PROACTIVE_REFUSAL.notBuilt }))

/** Route 180: the settings and the pool. */
export const readProactive = (_http: Transport): Promise<ProactiveState> => notBuilt()
/** Route 181: switches Proactive, sets the budget, quiet hours or the brief's time. */
export const putProactive = (_http: Transport, _input: ProactiveUpdate): Promise<ProactiveState> => notBuilt()
/** Route 189: the public channels background work may read. */
export const readProactiveSlackChannels = (_http: Transport): Promise<ProactiveSlackChannels> => notBuilt()
/** Route 190: saves the whole list. */
export const putProactiveSlackChannels = (_http: Transport, _input: PutProactiveSlackChannels): Promise<ProactiveSlackChannels> => notBuilt()
