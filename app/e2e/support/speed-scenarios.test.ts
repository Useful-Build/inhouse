// The speed bench's long-chat scenario (test/scripted-model/scenarios.ts `speed-long-answer`): the scripted model answers a
// main-loop request with one message of SPEED_LONG_ANSWER_BLOCKS text blocks, which the chat stores as one message each,
// so the bench's 25 turns make a chat of 500 messages (e2e/real/speed-bench.spec.ts S7).
import { describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../test/scripted-model/index.ts'
import { HARNESS_MODEL, SCENARIOS, SPEED_LONG_ANSWER_BLOCKS } from '../../test/scripted-model/scenarios.ts'

const ask = (model: string) => new Request('https://scripted.invalid/v1/messages', {
  method: 'POST',
  body: JSON.stringify({ model, messages: [{ role: 'user', content: 'scenario:speed-long-answer a line for the bench' }], tools: [{ name: 'Bash' }] }),
})

describe('the speed bench\'s long-answer scenario', () => {
  it('answers a main-loop request with 19 text blocks and nothing else, every time the chat asks again', async () => {
    expect(SPEED_LONG_ANSWER_BLOCKS).toBe(19)
    const model = createScriptedModel(SCENARIOS)
    for (let i = 0; i < 2; i++) {
      const r = await model.handle(ask(HARNESS_MODEL), 'speed-long-answer')
      expect(r.status).toBe(200)
      const m = await r.json() as { content: { type: string; text?: string }[]; stop_reason: string }
      expect(m.content.map(b => b.type)).toEqual(Array(19).fill('text'))
      expect(new Set(m.content.map(b => b.text)).size).toBe(19)
      expect(m.stop_reason).toBe('end_turn')
    }
    expect(model.misses).toEqual([])
  })

  it('misses on another model, as every main-loop scenario does', async () => {
    const model = createScriptedModel(SCENARIOS)
    expect((await model.handle(ask('claude-opus-5-5'), 'speed-long-answer')).status).toBe(400)
  })
})
