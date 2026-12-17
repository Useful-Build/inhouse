// The agent deletes a Library file only on the person's Delete, through the real routes on the sandbox deploy (each
// case runs a turn, so `needsContainer()`). The scripted turn (test/scripted-model/scenarios/library.ts) finds the
// person's upload with library_search and calls library_delete on its own: the runner defers it, the turn waits, and
// the chat's owner gets one card naming the file. Until they answer, and when they choose Keep, the file stays in the
// Library; their Delete removes exactly it, as them, and the Library's own restore brings it back.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { LIBRARY_DELETE_FILE_NAME, LIBRARY_DELETE_REPLY, LIBRARY_DELETE_SCENARIO } from '../../test/scripted-model/scenarios/library.ts'
import { createChat, needsContainer, send } from './chat-kit.ts'
import { actor, call } from './kit.ts'
import type { Actor } from './kit.ts'

const dana = actor('memberA')
const leo = actor('memberB')
// Each case's search must find its own upload and no other case's: one at a time.
test.describe.configure({ mode: 'serial' })

interface Card { id: string; state: string; question: string; options: string[]; chatId: string | null; answer: string | null; libraryDelete?: { files: { id: string; name: string; type: string; size: string }[] } }

const upload = async (request: APIRequestContext) => {
  const up = await call(request, dana, 'POST', '/api/library/uploads', { bytes: Buffer.from('sku,unit_price\nMUG-BLUE,11.00\n'), headers: { 'X-File-Name': encodeURIComponent(LIBRARY_DELETE_FILE_NAME) } })
  expect(up.status, up.text).toBe(201)
  return up.json as { id: string; rev: number }
}
/** Whether the Library lists the file as live (`deleted`: in its deleted list), newest first within the first page. */
const listed = async (request: APIRequestContext, id: string, deleted = false): Promise<boolean> => {
  const r = await call(request, dana, 'GET', `/api/library?limit=100${deleted ? '&deleted=1' : ''}`)
  expect(r.status, r.text).toBe(200)
  return (r.json.items as { id: string }[]).some(f => f.id === id)
}
/** The open card of this chat in its owner's questions, once it is there. */
async function cardOf(request: APIRequestContext, chatId: string): Promise<Card> {
  let found: Card | undefined
  await expect.poll(async () => {
    const r = await call(request, dana, 'GET', '/api/questions')
    expect(r.status, r.text).toBe(200)
    found = (r.json.items as Card[]).find(q => q.chatId === chatId)
    return found !== undefined
  }, { timeout: 120_000, message: `the delete card of chat ${chatId}` }).toBe(true)
  return found!
}
/** The chat's agent text once it holds `needle`. */
async function agentSays(request: APIRequestContext, who: Actor, chatId: string, needle: string): Promise<string> {
  let text = ''
  await expect.poll(async () => {
    const r = await call(request, who, 'GET', `/api/chats/${chatId}`)
    expect(r.status, r.text).toBe(200)
    text = (r.json.messages as { role: string; part?: { type: string; text?: string } }[]).filter(m => m.role === 'agent' && m.part?.type === 'text').map(m => m.part!.text ?? '').join('\n')
    return text.includes(needle)
  }, { timeout: 180_000, message: `the agent saying "${needle}" in chat ${chatId}` }).toBe(true)
  return text
}
const answer = (request: APIRequestContext, who: Actor, id: string, choice: string) => call(request, who, 'POST', `/api/questions/${id}/answer`, { json: { choice } })

test('the card names the file, nobody else and no other words can answer it, and Delete removes exactly it; restore brings it back', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  test.setTimeout(420_000)
  const file = await upload(request)
  let rev = file.rev
  try {
    const chatId = await createChat(request, dana)
    await send(request, dana, chatId, `scenario:${LIBRARY_DELETE_SCENARIO} delete the retired supplier sheet from the Library`)
    const card = await cardOf(request, chatId)
    expect(card).toMatchObject({ state: 'open', question: 'Delete this file from the Library?', options: ['Delete', 'Keep'], answer: null })
    expect(card.libraryDelete?.files).toEqual([{ id: file.id, name: LIBRARY_DELETE_FILE_NAME, type: 'CSV', size: expect.any(String) }])
    // Asked and waiting: nothing is deleted yet.
    expect(await listed(request, file.id)).toBe(true)
    // A teammate can't see or answer it, and the owner can't answer in words of their own or with another option.
    expect((await answer(request, leo, card.id, 'Delete')).status).toBe(404)
    for (const choice of ['Yes, delete it', 'delete']) expect((await answer(request, dana, card.id, choice)).status, choice).not.toBe(200)
    expect(await listed(request, file.id)).toBe(true)
    const answered = await answer(request, dana, card.id, 'Delete')
    expect(answered.status, answered.text).toBe(200)
    expect(answered.json).toMatchObject({ id: card.id, state: 'answered', answer: 'Delete' })
    const said = await agentSays(request, dana, chatId, LIBRARY_DELETE_REPLY)
    // The scripted reply repeats the tool's result as JSON, so the name inside its message is escaped: the deleted list names the file plainly.
    expect(said).toContain('Deleted 1 Library file, as the person confirmed:')
    expect(said).toContain(`"deleted":[{"file_id":"${file.id}","name":"${LIBRARY_DELETE_FILE_NAME}"`)
    expect(await listed(request, file.id)).toBe(false)
    expect(await listed(request, file.id, true)).toBe(true)
    // The Library's own restore undoes it, at the revision the delete left.
    const back = await call(request, dana, 'POST', '/api/library/restore', { json: { items: [{ id: file.id, ifRev: rev + 1 }] } })
    expect(back.status, back.text).toBe(200)
    rev += 2
    expect(await listed(request, file.id)).toBe(true)
  } finally {
    // Soft-deleted when the case ends, so a later run's search never finds this one (a second delete of a gone file is refused, which is fine here).
    await call(request, dana, 'POST', '/api/library/delete', { json: { items: [{ id: file.id, ifRev: rev }] } })
  }
})

test('Keep deletes nothing, and the agent is told so', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  test.setTimeout(420_000)
  const file = await upload(request)
  try {
    const chatId = await createChat(request, dana)
    await send(request, dana, chatId, `scenario:${LIBRARY_DELETE_SCENARIO} delete the retired supplier sheet from the Library`)
    const card = await cardOf(request, chatId)
    expect(card.libraryDelete?.files.map(f => f.id)).toEqual([file.id])
    const answered = await answer(request, dana, card.id, 'Keep')
    expect(answered.status, answered.text).toBe(200)
    expect(await agentSays(request, dana, chatId, LIBRARY_DELETE_REPLY)).toContain('The person chose Keep, so nothing was deleted.')
    expect(await listed(request, file.id)).toBe(true)
  } finally {
    await call(request, dana, 'POST', '/api/library/delete', { json: { items: [{ id: file.id, ifRev: file.rev }] } })
  }
})
