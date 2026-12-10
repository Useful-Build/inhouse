// The one hour prompt cache, from the model route's side. The container asks the CLI for it (runner/src/session/env.ts
// PROMPT_CACHE_ENV); the route must price that request at the 1 hour write rate, let its beta through, and the catalogue's
// 1 hour write must cost 2 times the input, never less. Expected values are literals from the pricing page (read
// 2026-12-10): 5 minute writes 1.25x input, 1 hour writes 2x. Ways it can fail, written first:
//  1. the request the pinned CLI sends with the hour asked for is priced at the 5 minute rate or the input rate, so the
//     hold and the bill under-count a write;
//  2. the beta the hour travels with is refused (400), so every model call of every turn fails;
//  3. a catalogue card's 1 hour write is under 2x its input (or its 5 minute write under 1.25x), so a write is under-billed.
import { describe, expect, it } from 'vitest'
import { modelRequestHeaders } from '../egress/http.ts'
import { CATALOG } from './catalog.ts'
import { inspectRequest } from './request.ts'
import { priceUsage } from './pricing.ts'

const SONNET = CATALOG.find(m => m.id === 'sonnet')!.price!
const STANDARD = { fast: false, geo: null }

/** The shape of a main call from CLI 2.1.328 with `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` (the real CLI against the scripted model, 2026-12-10): a marker on the system block and one on the mid-conversation system message. */
const cliRequest = {
  model: 'claude-sonnet-5-5',
  max_tokens: 32_000,
  stream: true,
  system: [{ type: 'text', text: 'You are Claude Code.' }, { type: 'text', text: 'The brand prompt.', cache_control: { type: 'ephemeral', ttl: '1h' } }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'context' }, { type: 'text', text: 'Say hello.' }] },
    { role: 'system', content: [{ type: 'text', text: 'a notice', cache_control: { type: 'ephemeral', ttl: '1h' } }] },
  ],
}
/** The `anthropic-beta` the CLI sent with it: the nine it sends with no TTL set, plus `extended-cache-ttl`. */
const CLI_BETAS = [
  'claude-code-20250219', 'interleaved-thinking-2025-05-14', 'context-management-2025-06-27', 'per-turn-control-2026-07-01',
  'mid-conversation-tool-changes-2026-07-01', 'thinking-token-count-2026-05-13', 'advanced-tool-use-2025-11-20', 'effort-2025-11-24',
  'thinking-display-updates-2026-08-18', 'extended-cache-ttl-2025-04-11',
]

describe('the one hour prompt cache on the model route', () => {
  it('prices the CLI request at the 1 hour write rate', () => {
    const r = inspectRequest(cliRequest, SONNET)
    expect('refused' in r).toBe(false)
    if ('refused' in r) return
    expect(r.rate).toBe('cacheWrite1h')
  })

  it('lets every beta the CLI sends with it through', () => {
    const h = modelRequestHeaders(new Headers({ 'anthropic-beta': CLI_BETAS.join(',') }))
    expect(h).toBeInstanceOf(Headers)
    expect((h as Headers).get('anthropic-beta')).toBe(CLI_BETAS.join(','))
  })

  it('bills a 1 hour write at 2x the input and a 5 minute write at 1.25x, on every card', () => {
    for (const m of CATALOG) {
      for (const tier of m.price!.tiers) {
        expect(tier.cacheWrite1h).toBe(tier.input * 2)
        expect(tier.cacheWrite5m).toBe(tier.input * 1.25)
      }
    }
  })

  it('prices 1,000,000 tokens written for an hour on Sonnet 5.5 at $4, twice its $2 input', () => {
    const zero = { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0 }
    expect(priceUsage(SONNET, STANDARD, { ...zero, cacheWrite1hTokens: 1_000_000 })).toBe(4_000_000)
    expect(priceUsage(SONNET, STANDARD, { ...zero, inputTokens: 1_000_000 })).toBe(2_000_000)
  })
})
