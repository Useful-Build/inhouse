// The `library-get` scripted scenario's turn 1 (S-38; e2e/api/library-tools.spec.ts runs it on the sandbox). Ways it can
// fail: it calls library_get with an id the search didn't name (or not the newest one), or calls it at all when the
// search found nothing or was refused.
import { describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../../../test/scripted-model/index.ts'
import { LIBRARY_FILE_NAME, LIBRARY_GET_SCENARIO, LIBRARY_SCENARIOS } from '../../../../test/scripted-model/scenarios/library.ts'

const NEWEST = 'f_NNNNNNNNNNNNNNNNNNNNNN'
const OLDER = 'f_OOOOOOOOOOOOOOOOOOOOOO'
const turn1 = (result: string, isError = false) => ({
  model: 'claude-sonnet-5-5', stream: false, tools: [{ name: 'mcp__inhouse__library_search' }],
  messages: [
    { role: 'user', content: `scenario:${LIBRARY_GET_SCENARIO} use the price list I uploaded` },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_scripted_lib_search', name: 'mcp__inhouse__library_search', input: { query: 'price list' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_scripted_lib_search', content: result, ...(isError ? { is_error: true } : {}) }] },
  ],
})
const ask = async (body: object) => {
  const m = createScriptedModel(LIBRARY_SCENARIOS)
  const res = await m.handle(new Request('http://proxy/model/v1/messages', { method: 'POST', body: JSON.stringify(body) }), LIBRARY_GET_SCENARIO)
  return { status: res.status, json: res.status === 200 ? await res.json() as { content: { type: string; name?: string; input?: { file_id?: string } }[] } : null, misses: m.misses.map(x => x.reason) }
}

describe('library-get, turn 1', () => {
  it('gets the newest file the search named', async () => {
    const r = await ask(turn1(`2 Library files, newest first.\n- "${LIBRARY_FILE_NAME}" (file_id: ${NEWEST}, CSV)\n- "${LIBRARY_FILE_NAME}" (file_id: ${OLDER}, CSV)`))
    expect(r.misses).toEqual([])
    expect(r.json!.content).toEqual([expect.objectContaining({ type: 'tool_use', name: 'mcp__inhouse__library_get', input: { file_id: NEWEST } })])
  })
  it('misses when the search found nothing or was refused', async () => {
    expect((await ask(turn1('No Library file matches "price list".'))).status).toBe(400)
    expect((await ask(turn1(`refused ${LIBRARY_FILE_NAME} ${NEWEST}`, true))).status).toBe(400)
  })
})
