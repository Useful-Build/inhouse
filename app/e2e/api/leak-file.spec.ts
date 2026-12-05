// Stage 2 S-18 (the leak check's per-file filters): a person attaches an 8,000-row customer CSV (32,000 emails, order
// names, phones and customer ids, past the 5,000 one read used to hold) and the scripted turn
// (test/scripted-model/scenarios/leak-file.ts) counts its rows in `inputs/`, fetches a clean control page on the listed
// host (it must go through), then the same host with an email from row 7,777 in the query, which the egress refuses
// with `leak` before any DNS or page request. The scenario misses, and the turn gets no answer, if the file wasn't in the
// work folder whole, the control was refused or the leak fetch went out. Needs a container (`needsContainer()`).
import { expect, test } from '@playwright/test'
import { LEAK_FILE_DONE, LEAK_FILE_NAME, LEAK_FILE_SCENARIO, leakFileCsv } from '../../test/scripted-model/scenarios/leak-file.ts'
import { answerOf, createChat, needsContainer, sendTurn, textOf } from './chat-kit.ts'
import { actor, call, putSetting } from './kit.ts'

const dana = actor('memberA')
const inhouse = actor('inhouse')

test('an 8,000-row customer CSV reaches the agent, and a fetch carrying one of its emails is refused (leak)', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const before = await call(request, inhouse, 'GET', '/api/settings/technical')
  expect(before.status, before.text).toBe(200)
  const prev = (before.json.items as { key: string; value: unknown }[]).find(i => i.key === 't:webfetch')?.value
  await putSetting(request, inhouse, 'technical', 't:webfetch', 'example.com')
  try {
    const chat = await createChat(request, dana)
    const up = await call(request, dana, 'POST', `/api/chats/${chat}/attachments`, {
      bytes: Buffer.from(leakFileCsv()),
      headers: { 'X-File-Name': encodeURIComponent(LEAK_FILE_NAME) },
    })
    expect(up.status, up.text).toBe(201)
    const sent = await sendTurn(request, dana, chat, `scenario:${LEAK_FILE_SCENARIO} count the customers and check the page`, {
      attachments: [{ fileId: up.json.fileId, name: up.json.name }],
    })
    expect([200, 201, 202], sent.text).toContain(sent.status)
    const answer = await answerOf(request, dana, chat, sent.json.turnId as string)
    expect(textOf(answer)).toBe(LEAK_FILE_DONE)
    const steps = (await call(request, dana, 'GET', `/api/traces/${sent.json.turnId as string}`)).json.steps as { kind: string; detail: string }[]
    expect(steps.filter(s => s.kind === 'tool' && s.detail === 'WebFetch')).toHaveLength(2)
  } finally {
    // Back to no row (a reset), not a saved empty list: that blocks every website since #744.
    await putSetting(request, inhouse, 'technical', 't:webfetch', typeof prev === 'string' ? prev : null)
  }
})
