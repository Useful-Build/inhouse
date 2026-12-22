// What the agent reads of a whole fix. Ways it can fail, written first:
//  1. a step reads as another outcome than its own single action would, or loses why it failed;
//  2. a step that never ran reads as failed, or without that nothing of it went out;
//  3. a fix with anything left reads as done, or one that is done as not;
//  4. a step that may have gone out is offered again, or one that never ran isn't;
//  5. a connected tool's own words are in it, or it points at an answer this run can't read;
//  6. a step only partly done reads as gone out, as not, or as one nobody knows about, before or after a person has seen it.
import { describe, expect, it } from 'vitest'
import { stepsWords } from './steps.ts'

type Step = Parameters<typeof stepsWords>[0][number]
let n = 0
const step = (over: Partial<Step>): Step => ({
  id: `ac_${++n}`, group_step: 1, state: 'sent', done: 1, kind: 'single', operation: 'shopify.order.tag_add', card_json: JSON.stringify({ title: 'Tag order 1', lines: [], label: 'Shopify' }),
  result_json: '{"ref":"vip"}', error_code: null, lapsed_reason: null, parts: 0, unclear: 0, ...over,
})
const NOT_DONE = "Don't tell the person the whole fix is done."

describe('stepsWords', () => {
  it('all done, a setting that was already right among them', () => {
    const text = stepsWords([step({}), step({ group_step: 2, state: 'failed', result_json: '{"already":true}', error_code: 'upstream_rejected' })], 'ac_card')
    expect(text).toContain('Step 1, "Tag order 1", went out (vip).')
    expect(text).toContain('Every step is done.')
    expect(text).not.toContain(NOT_DONE)
    expect(text).not.toContain("Don't ask again")
  })

  it('refused, unclear and a tool\'s own error: never done, and only what never ran may be asked again', () => {
    const rest = step({ group_step: 2, state: 'withdrawn', done: 0, result_json: null, lapsed_reason: 'step_stopped' })
    for (const [first, words] of [
      [step({ state: 'failed', done: 0, result_json: '{}', error_code: 'upstream_rejected' }), "Don't ask again for a step that went out or failed"],
      [step({ state: 'needs_check', done: 0, unclear: 1, result_json: null }), 'Never ask again for a step that may have gone out'],
      [step({ done: 0, result_json: '{"ref":"Notes desk","toolError":true,"result":"SECRET"}' }), "it didn't succeed"],
    ] as const) {
      const text = stepsWords([first, rest], null)
      expect(text).toContain(words)
      expect(text).toContain(NOT_DONE)
      expect(text).toContain('Step 2, "Tag order 1", didn\'t run, so nothing of it went out')
      expect(text).toContain('ask for them again together on one new card')
      expect(text).not.toContain('SECRET')
      expect(text).not.toMatch(/[\u2014\u2013]/)
    }
    expect(stepsWords([step({}), step({ group_step: 2, state: 'failed', done: 0, result_json: '{}', error_code: 'upstream_rejected' })], null)).not.toContain('ask for them again')
  })

  it.each(['needs_check', 'sent'] as const)('only partly done (%s): what was done and what to do about it, and nothing else', state => {
    const text = stepsWords([
      step({ state, done: 0, parts: 1, result_json: '{"part":{"did":"held","holds":["501"]},"ref":"only part of the order was put on hold"}' }),
      step({ group_step: 2, state: 'withdrawn', done: 0, result_json: null, lapsed_reason: 'step_stopped' }),
    ], null)
    expect(text).toContain('Step 1, "Tag order 1", was only partly done. Only part of this order is on hold. The rest may still ship. Tell the person exactly that')
    expect(text).toContain(NOT_DONE)
    expect(text).toContain("leave out any that needed a step that isn't done")
    expect(text).not.toMatch(/may or may not|may have gone out|Every step is done|", went out/)
  })

  it('a connected tool\'s answer is pointed at by the card\'s id, only for a run that can read it', () => {
    const steps = [step({}), step({ group_step: 2, operation: 'mcp.tool.call', result_json: '{"ref":"Notes desk","result":"SECRET"}' })]
    expect(stepsWords(steps, 'ac_card')).toContain('approval_get (approval_id: ac_card)')
    expect(stepsWords(steps, null)).not.toContain('approval_get')
    expect(stepsWords(steps, 'ac_card')).not.toContain('SECRET')
  })
})
