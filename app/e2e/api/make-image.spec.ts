// Image making on the product, with the scripted image models of the test build (no picture is paid for). The turn makes two
// pictures from one it drew itself, cuts one out and reads all three in its work folder; the scenario
// (test/scripted-model/scenarios/images.ts) misses, and the turn gets no answer, if any step went otherwise. Then the
// chat's history has each picture with its place and its model, and nothing else of the turn. The turn needs a container
// (`needsContainer()`); the switch doesn't.
import { expect, test } from '@playwright/test'
import { MAKE_IMAGE_DONE, MAKE_IMAGE_SCENARIO, SHOW_AGAIN_DONE, SHOW_IMAGES_DONE, SHOW_IMAGES_SCENARIO } from '../../test/scripted-model/scenarios/images.ts'
import { answerOf, createChat, needsContainer, sendTurn, textOf } from './chat-kit.ts'
import { actor, call, expectError, putSetting } from './kit.ts'

const admin = actor('admin')
const dana = actor('memberA')

test('a turn makes two pictures from its own sketch and cuts one out, each saved with its place and its model', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await sendTurn(request, dana, chat, `scenario:${MAKE_IMAGE_SCENARIO} make two pictures of the mug`)
  expect([200, 201, 202], sent.text).toContain(sent.status)
  expect(textOf(await answerOf(request, dana, chat, sent.json.turnId as string))).toBe(MAKE_IMAGE_DONE)
  const page = await call(request, dana, 'GET', `/api/chats/${chat}`)
  expect(page.status, page.text).toBe(200)
  const files = page.json.files as { name: string; image?: { n: number; model: string; width: number; height: number } }[]
  expect(files.filter(f => f.image).map(f => [f.image!.n, f.image!.model, f.image!.width / f.image!.height])).toEqual([
    [expect.any(Number), 'FLUX 3.1', expect.closeTo(0.8, 1)], [expect.any(Number), 'FLUX 3.1', expect.closeTo(0.8, 1)], [1, 'Recraft Remove Background', 1],
  ])
  // The sketch was only for the tool.
  expect(files.filter(f => !f.image)).toEqual([])
})

test('a turn that names its results has them in its order, one of its own from its work folder, and the Library lists no draft', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await sendTurn(request, dana, chat, `scenario:${SHOW_IMAGES_SCENARIO} make a picture of the mug`)
  expect([200, 201, 202], sent.text).toContain(sent.status)
  expect(textOf(await answerOf(request, dana, chat, sent.json.turnId as string))).toBe(SHOW_IMAGES_DONE)
  const files = (await call(request, dana, 'GET', `/api/chats/${chat}`)).json.files as { fileId: string; name: string; pick?: number; pixels?: object; image?: object }[]
  // The sketch is saved once, by the choice.
  expect(files).toHaveLength(3)
  const [draft, made, sketch] = [0, 1, 2].map(pick => files.find(f => f.pick === pick)!)
  expect(made!.image).toBeDefined()
  expect(sketch).toMatchObject({ name: 'sketch.png', pixels: { width: 256, height: 256 } })

  // The next answer finds the sketch back in its work folder: it's refused, and the first answer keeps it.
  const next = await sendTurn(request, dana, chat, `scenario:${SHOW_IMAGES_SCENARIO} show me the sketch again`)
  expect([200, 201, 202], next.text).toContain(next.status)
  expect(textOf(await answerOf(request, dana, chat, next.json.turnId as string))).toBe(SHOW_AGAIN_DONE)
  expect((await call(request, dana, 'GET', `/api/chats/${chat}`)).json.files).toEqual(files)
  const listed = ((await call(request, dana, 'GET', '/api/library')).json.items as { id: string }[]).map(f => f.id)
  expect(listed).toEqual(expect.arrayContaining([made!.fileId, sketch!.fileId]))
  expect(listed).not.toContain(draft!.fileId)
})

test("an Admin turns making images off and on; a Member can't, and changes nothing", async ({ request }) => {
  const value = async () => ((await call(request, admin, 'GET', '/api/settings/brand')).json.items as { key: string; value: unknown; rev: number }[]).find(i => i.key === 't:images')
  const prior = await value()
  try {
    for (const on of [false, true, false]) {
      const r = await putSetting(request, admin, 'brand', 't:images', on)
      expect(r.status, r.text).toBe(200)
      expect(r.json).toMatchObject({ key: 't:images', value: on })
    }
    const before = await value()
    expectError(await call(request, dana, 'PUT', '/api/settings/brand/t%3Aimages', { json: { value: true, ifRev: before!.rev } }), 403, 'forbidden')
    expect(await value()).toEqual(before)
  } finally {
    expect((await putSetting(request, admin, 'brand', 't:images', prior?.value ?? null)).status).toBe(200)
  }
})
