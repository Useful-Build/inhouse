// S-29 (failure 8): a link the person typed, both ways, on the sandbox deploy with a real container, the real CLI and the
// deployed web egress. The brand is in list mode with only docs.example.com listed. Needs a container
// (`needsContainer()`) and example.com reachable from the sandbox, like runs.spec.ts's `webfetch-allowed`.
//  - With the link in the message (`webfetch-typed-link`, test/scripted-model/scenarios/typed-link.ts): the exact URL
//    goes through once; a second read, a near miss with data added and a link "from a file" on another unlisted site are
//    each refused. The turn answers `TYPED_LINK_DONE` only if all of that held.
//  - With no link in the message (`webfetch-typed-link-absent`): the same URL is refused as an unlisted site.
// The egress record (the test-fakes hook's `egress` op) then shows example.com `allowed` exactly once for the first chat,
// no row for example.org (the runner refused it before the egress), and no `allowed` row for example.com in the second.
import { expect, test, type APIRequestContext } from '@playwright/test'
import {
  TYPED_LINK_ABSENT_DONE, TYPED_LINK_ABSENT_SCENARIO, TYPED_LINK_DONE, TYPED_LINK_FROM_FILE, TYPED_LINK_SCENARIO, TYPED_LINK_URL,
} from '../../test/scripted-model/scenarios/typed-link.ts'
import { answerOf, createChat, needsContainer, send, textOf } from './chat-kit.ts'
import { hook } from './fakes-kit.ts'
import { actor, call, putSetting } from './kit.ts'

const dana = actor('memberA')
const admin = actor('admin')
const inhouse = actor('inhouse')

interface Row { n: number; host: string; verdict: 'allowed' | 'refused'; code: string | null }
const egress = async (request: APIRequestContext, after = 0): Promise<{ top: number; rows: Row[] }> => {
  const r = await hook(request, { op: 'egress', after })
  expect(r.status, r.text).toBe(200)
  return r.json as { top: number; rows: Row[] }
}
const setting = async (request: APIRequestContext, scope: 'brand' | 'technical', key: string): Promise<unknown> => {
  const r = await call(request, scope === 'brand' ? admin : inhouse, 'GET', `/api/settings/${scope}`)
  expect(r.status, r.text).toBe(200)
  return (r.json.items as { key: string; value: unknown }[]).find(i => i.key === key)?.value
}
const hostOf = (url: string) => new URL(url).hostname

test('list mode: a link typed in the message is read once, and the same link with no one typing it is refused', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  test.setTimeout(300_000)
  const prevList = await setting(request, 'brand', 't:webfetch')
  const prevMode = await setting(request, 'technical', 't:webfetch_mode')
  expect((await putSetting(request, admin, 'brand', 't:webfetch', 'docs.example.com')).status).toBe(200)
  expect((await putSetting(request, inhouse, 'technical', 't:webfetch_mode', 'list')).status).toBe(200)
  try {
    const typed = hostOf(TYPED_LINK_URL)

    // Typed: read once, nothing else.
    const { top } = await egress(request)
    const chat = await createChat(request, dana)
    const sent = await send(request, dana, chat, `scenario:${TYPED_LINK_SCENARIO} please read ${TYPED_LINK_URL} and summarise it`)
    expect(textOf(await answerOf(request, dana, chat, sent.turnId, 240_000))).toBe(TYPED_LINK_DONE)
    const steps = (await call(request, dana, 'GET', `/api/traces/${sent.turnId}`)).json.steps as { kind: string; detail: string }[]
    expect(steps.filter(s => s.kind === 'tool' && s.detail === 'WebFetch')).toHaveLength(4)
    const rows = (await egress(request, top)).rows
    console.log(`typed-link: the egress record for the typed turn: ${JSON.stringify(rows.map(r => [r.host, r.verdict, r.code]))}`)
    expect(rows.filter(r => r.host === typed && r.verdict === 'allowed'), 'the typed link went out once').toHaveLength(1)
    expect(rows.filter(r => r.host === hostOf(TYPED_LINK_FROM_FILE)), 'the link from a file never reached the egress').toEqual([])

    // Not typed: the same URL is refused.
    const { top: top2 } = await egress(request)
    const chat2 = await createChat(request, dana)
    const sent2 = await send(request, dana, chat2, `scenario:${TYPED_LINK_ABSENT_SCENARIO} read the example page from before`)
    expect(textOf(await answerOf(request, dana, chat2, sent2.turnId, 240_000))).toBe(TYPED_LINK_ABSENT_DONE)
    const rows2 = (await egress(request, top2)).rows
    console.log(`typed-link: the egress record for the untyped turn: ${JSON.stringify(rows2.map(r => [r.host, r.verdict, r.code]))}`)
    expect(rows2.filter(r => r.host === typed && r.verdict === 'allowed'), 'nothing went out with no link typed').toEqual([])
  } finally {
    expect((await putSetting(request, inhouse, 'technical', 't:webfetch_mode', typeof prevMode === 'string' ? prevMode : null)).status).toBe(200)
    expect((await putSetting(request, admin, 'brand', 't:webfetch', typeof prevList === 'string' ? prevList : null)).status).toBe(200)
  }
})
