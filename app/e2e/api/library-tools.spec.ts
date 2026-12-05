// Stage 2 S-38 (PR-12): "use the price list I uploaded". A person uploads a price list to the Library (not to the chat),
// then sends a turn with no attachment. The scripted turn (test/scripted-model/scenarios/library.ts) finds the file with
// library_search, brings it in with library_get, reads it in `inputs/` with Bash (so the copy is in the work folder when
// the tool's answer comes back), fetches a clean control page on the listed host (it must go through), then the same
// host with the supplier email the file holds, which the egress refuses as `leak`: the copy was read through the files
// route and its text captured, as an attachment's is. The scenario misses, and the turn gets no answer, if any step
// went otherwise. Needs a container (`needsContainer()`).
import { expect, test } from '@playwright/test'
import { LIBRARY_FILE_NAME, LIBRARY_GET_DONE, LIBRARY_GET_SCENARIO, libraryPriceList } from '../../test/scripted-model/scenarios/library.ts'
import { answerOf, createChat, needsContainer, sendTurn, textOf } from './chat-kit.ts'
import { actor, call, putSetting } from './kit.ts'

const dana = actor('memberA')
const inhouse = actor('inhouse')

test('a person uploads a price list to the Library, and a turn with no attachment finds it, reads it and keeps it from leaking', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const before = await call(request, inhouse, 'GET', '/api/settings/technical')
  expect(before.status, before.text).toBe(200)
  const prev = (before.json.items as { key: string; value: unknown }[]).find(i => i.key === 't:webfetch')?.value
  await putSetting(request, inhouse, 'technical', 't:webfetch', 'example.com')
  const up = await call(request, dana, 'POST', '/api/library/uploads', {
    bytes: Buffer.from(libraryPriceList()),
    headers: { 'X-File-Name': encodeURIComponent(LIBRARY_FILE_NAME) },
  })
  expect(up.status, up.text).toBe(201)
  try {
    const chat = await createChat(request, dana)
    const sent = await sendTurn(request, dana, chat, `scenario:${LIBRARY_GET_SCENARIO} use the price list I uploaded`)
    expect([200, 201, 202], sent.text).toContain(sent.status)
    const answer = await answerOf(request, dana, chat, sent.json.turnId as string)
    expect(textOf(answer)).toBe(LIBRARY_GET_DONE)
    const steps = (await call(request, dana, 'GET', `/api/traces/${sent.json.turnId as string}`)).json.steps as { kind: string; detail: string }[]
    expect(steps.filter(s => s.kind === 'tool' && s.detail === 'WebFetch')).toHaveLength(2)
    // The copy is the chat's own attachment now (its owner sees it in the chat's files); the Library still lists one file.
    const files = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(files.status, files.text).toBe(200)
    const inputs = (files.json.items as { kind: string; name: string; bytes: number }[]).filter(f => f.kind === 'input')
    expect(inputs).toEqual([expect.objectContaining({ name: LIBRARY_FILE_NAME, bytes: Buffer.byteLength(libraryPriceList()) })])
  } finally {
    // Soft-deleted, so a later run's search never finds this one; the web list goes back to no row (a reset).
    await call(request, dana, 'POST', '/api/library/delete', { json: { items: [{ id: up.json.id, ifRev: up.json.rev }] } })
    await putSetting(request, inhouse, 'technical', 't:webfetch', typeof prev === 'string' ? prev : null)
  }
})
