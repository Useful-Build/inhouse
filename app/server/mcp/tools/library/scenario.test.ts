// The `library-get` scripted scenario's turn 1 (e2e/api/library-tools.spec.ts runs it on the sandbox). Ways it can
// fail: it calls library_get with an id the search didn't name (or not the newest one), or calls it at all when the
// search found nothing or was refused.
import { describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../../../test/scripted-model/index.ts'
import { LIBRARY_DELETE_FILE_NAME, LIBRARY_DELETE_REPLY, LIBRARY_DELETE_SCENARIO, LIBRARY_FILE_NAME, LIBRARY_GET_SCENARIO, LIBRARY_SCENARIOS } from '../../../../test/scripted-model/scenarios/library.ts'

const NEWEST = 'f_NNNNNNNNNNNNNNNNNNNNNN'
const OLDER = 'f_OOOOOOOOOOOOOOOOOOOOOO'
const turn1 = (result: string, isError = false) => ({
  model: 'claude-sonnet-5-6', stream: false, tools: [{ name: 'mcp__inhouse__library_search' }],
  messages: [
    { role: 'user', content: `scenario:${LIBRARY_GET_SCENARIO} use the price list I uploaded` },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_scripted_lib_search', name: 'mcp__inhouse__library_search', input: { query: 'price list' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_scripted_lib_search', content: result, ...(isError ? { is_error: true } : {}) }] },
  ],
})
const ask = async (body: object, scenario = LIBRARY_GET_SCENARIO) => {
  const m = createScriptedModel(LIBRARY_SCENARIOS)
  const res = await m.handle(new Request('http://proxy/model/v1/messages', { method: 'POST', body: JSON.stringify(body) }), scenario)
  return { status: res.status, json: res.status === 200 ? await res.json() as { content: { type: string; name?: string; text?: string; input?: { file_id?: string; file_ids?: string[] } }[] } : null, misses: m.misses.map(x => x.reason) }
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

// The `library-delete` scenario (e2e/api/library-delete.spec.ts runs it on the sandbox). Ways it can fail: it asks to
// delete a file the search didn't name, asks beside another call (the runner defers only a lone call), or reports a
// delete the tool refused.
describe('library-delete', () => {
  const SEARCH_ID = 'toolu_scripted_libdel_search'
  const DELETE_ID = 'toolu_scripted_libdel_delete'
  const found = `1 Library file.\n- "${LIBRARY_DELETE_FILE_NAME}" (file_id: ${NEWEST}, CSV)`
  const upTo = (...more: object[]) => ({
    model: 'claude-sonnet-5-6', stream: false, tools: [{ name: 'mcp__inhouse__library_search' }],
    messages: [
      { role: 'user', content: `scenario:${LIBRARY_DELETE_SCENARIO} delete the retired supplier sheet` },
      { role: 'assistant', content: [{ type: 'tool_use', id: SEARCH_ID, name: 'mcp__inhouse__library_search', input: { query: 'retired supplier sheet' } }] },
      ...more,
    ],
  })
  const searched = (result: string) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: SEARCH_ID, content: result }] })
  const asked = { role: 'assistant', content: [{ type: 'tool_use', id: DELETE_ID, name: 'mcp__inhouse__library_delete', input: { file_ids: [NEWEST] } }] }
  const told = (result: string, isError = false) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: DELETE_ID, content: result, ...(isError ? { is_error: true } : {}) }] })

  it('asks to delete the one file the search named, as its only call', async () => {
    const r = await ask(upTo(searched(found)), LIBRARY_DELETE_SCENARIO)
    expect(r.misses).toEqual([])
    expect(r.json!.content).toEqual([expect.objectContaining({ type: 'tool_use', name: 'mcp__inhouse__library_delete', input: { file_ids: [NEWEST] } })])
    expect((await ask(upTo(searched('No Library file matches "retired supplier sheet".')), LIBRARY_DELETE_SCENARIO)).status).toBe(400)
  })
  it('says what the call returned once it ran again, and misses on a refusal', async () => {
    const r = await ask(upTo(searched(found), asked, told('The person chose Keep, so nothing was deleted.')), LIBRARY_DELETE_SCENARIO)
    expect(r.json!.content).toEqual([{ type: 'text', text: `${LIBRARY_DELETE_REPLY} The person chose Keep, so nothing was deleted.` }])
    expect((await ask(upTo(searched(found), asked, told('Nothing was deleted and no card was shown', true)), LIBRARY_DELETE_SCENARIO)).status).toBe(400)
  })
})
