// The write tools' server in a turn's start. Ways it can fail: a start carries `actions`
// while no operation is on for the brand (the runner would then list write tools in a deployable build), carries
// `actions: false` (a runner on an image before v4, a strict schema without the key, would refuse every run); the key's
// own rule is in run-start-switches.test.ts.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ceiling, resetPermissions } from '../../permissions/test-support.ts'
import { inAgent, settle, ok } from '../../testing/brand-agent/core-harness.ts'
import type { RunStart as Start } from '../../../shared/protocol/index.ts'
import { SYSTEM_PROMPT_V2 } from '../../prompt/system.ts'
import { actionsOn } from './asks.ts'

describe('actionsOn: an operation enabled for the brand (N2)', () => {
  beforeEach(async () => { await resetPermissions(env.DB) })
  it('false with no ceiling row or only turned-off ones; true once one is on', async () => {
    expect(await actionsOn(env.DB)).toBe(false)
    await ceiling(env.DB, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 })
    expect(await actionsOn(env.DB)).toBe(false)
    // One-door slice 4: a row forged (or left over) for the connected tool's write, which has none, doesn't count.
    await ceiling(env.DB, 'mcp.tool.call', { enabled: true, perDayMax: 50, loweredRev: 1 })
    expect(await actionsOn(env.DB)).toBe(false)
    await ceiling(env.DB, 'slack.channel.post', { enabled: true, perDayMax: 50, loweredRev: 1 })
    expect(await actionsOn(env.DB)).toBe(true)
  })
})

/** One turn's start, with the engine's read of whether an operation is on and, when given, its prompt builder. */
function started(on: () => Promise<boolean>, built?: () => Promise<{ text: string; version: number; actions?: boolean }>): Promise<Start> {
  let start: Start | null = null
  return inAgent(async h => {
    ok(await h.submit('c_act', 'key-actions'))
    await settle()
    start = h.pool.calls.find(c => c.method === 'place')!.args[0] as Start
  }, { systemPrompt: built, actionsOn: on }).then(() => start!)
}

describe('the engine: each start asks whether an operation is on', () => {
  it('on: the start carries actions; off, or a read that throws: no key (the turn still starts)', async () => {
    expect((await started(async () => true)).actions).toBe(true)
    expect('actions' in (await started(async () => false))).toBe(false)
    expect('actions' in (await started(async () => { throw new Error('d1 down') }))).toBe(false)
  })
})

// The prompt says the agent can act exactly when the start carries `actions`. Ways it can fail: the
// start reads the ceiling again apart from the prompt (an operation turned off between the two reads gives words without
// tools, or tools the words don't mention), or a builder that failed (the static v2, which names no operation) still
// starts with `actions`.
describe("the engine: a built prompt's word on acting decides the start's `actions`", () => {
  it('the prompt says it can act: `actions`, whatever a second read would say; it says it can\'t: no key', async () => {
    expect((await started(async () => false, async () => ({ text: 'p', version: 5, actions: true }))).actions).toBe(true)
    expect('actions' in (await started(async () => true, async () => ({ text: 'p', version: 5, actions: false })))).toBe(false)
  })
  it('a builder that failed sends the static v2 and no `actions`, even with an operation on', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const s = await started(async () => true, async () => { throw new Error('boom') })
      expect('actions' in s).toBe(false)
      expect(s.systemPrompt).toBe(SYSTEM_PROMPT_V2)
    } finally {
      errors.mockRestore()
    }
  })
  it('a builder that gives no word (an older one) still asks `actionsOn`', async () => {
    expect((await started(async () => true, async () => ({ text: 'p', version: 4 }))).actions).toBe(true)
  })
})
