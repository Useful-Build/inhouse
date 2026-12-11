// Opening an old chat on the test build: each stored answer's steps row ("Worked for 12s") is final in the first frame that
// shows the chat's rows, from the steps summary route 24 sends with the page, and no trace is read until a row opens. The
// test answers route 24 for one chat itself (Playwright's `page.route`: five answered turns, each with its summary; the
// server's side is server/api/chats.test.ts) and holds every trace read (route 33) forever, so a row that waited on its
// trace would never show its time.
// It would fail if:
//  - a stored answer's row is missing, says "Worked" or another time in the first frame with rows, then changes (it waited
//    on its trace, or popped in and pushed the answer down);
//  - opening the chat reads any trace, or opening one row reads any trace but its own.
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const RUN = 'r_SSSSSSSSSSSSSSSSSSSSSS'
const turnId = (k: number) => `t_STEPS${String(k).padStart(17, '0')}`
/** Turn k worked (k + 1) * 3 s: five different labels, so a label that moved between rows would show. */
const LABELS = [0, 1, 2, 3, 4].map(k => `Worked for ${(k + 1) * 3}s`)

/** A chat of dana's, and the page the test answers for it: the chat as the server has it, five answered turns with summaries. */
async function chatOfFive(request: Parameters<typeof createChat>[0]): Promise<{ id: string; page: unknown }> {
  const id = await createChat(request, dana, undefined, `Steps ${Date.now().toString(36)}`)
  const real = await call(request, dana, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  const at = (pos: number) => ({ iso: new Date(1_800_000_000_000 + pos * 1000).toISOString(), ms: 1_800_000_000_000 + pos * 1000 })
  const messages = [0, 1, 2, 3, 4].flatMap(k => {
    const t = turnId(k)
    return [
      { id: `${t}.0`, role: 'agent', part: { type: 'text', text: `Answer ${k}` }, trace: t, steps: { count: 2, durationMs: (k + 1) * 3000 }, turnId: t, runId: RUN, pos: 2 * k + 1, at: at(2 * k + 1) },
      { id: `${t}.u`, role: 'user', text: `Question ${k}`, turnId: t, runId: RUN, pos: 2 * k, at: at(2 * k) },
    ]
  }).reverse()
  return { id, page: { ...real.json, messages, files: [], nextCursor: null, runs: [] } }
}

test('an old chat opens with every steps row final in its first frame of rows, and reads no trace until a row opens', async ({ page, context, request }) => {
  const chat = await chatOfFive(request)
  await signInAs(context, 'dana')
  await page.route(`**/api/chats/${chat.id}`, route => route.fulfill({ json: chat.page }))
  const traces: string[] = []
  // Held forever: a row that needs its trace to show never gets it.
  await page.route('**/api/traces/**', route => { traces.push(new URL(route.request().url()).pathname) })
  // Every frame from the page's start: the steps labels, once the chat's rows are on screen.
  await page.addInitScript(() => {
    const frames: string[][] = []
    Object.assign(window, { stepsFrames: frames })
    const sample = () => {
      if (document.querySelector('[data-chat-msg]')) frames.push([...document.querySelectorAll('[data-steps-label]')].map(e => e.textContent ?? ''))
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await open(page, 'dana', `#/chats/${chat.id}`)
  const rows = page.locator('[data-answer] [data-steps-label]')
  await expect(rows).toHaveText(LABELS)

  const frames = await page.evaluate(() => (window as unknown as { stepsFrames: string[][] }).stepsFrames)
  expect(frames.length, 'frames with rows were sampled').toBeGreaterThan(0)
  expect(frames[0], 'the first frame with rows has every row, final').toEqual(LABELS)
  expect(frames.filter(f => JSON.stringify(f) !== JSON.stringify(LABELS)), 'no later frame differs').toEqual([])
  expect(traces, 'opening the chat read no trace').toEqual([])

  // Opening a row reads its own trace, and only it.
  await page.locator('[data-answer] [data-steps] button').first().click()
  await expect.poll(() => traces.length, 'the opened row asked for its trace').toBe(1)
  expect(traces).toEqual([`/api/traces/${turnId(0)}`])
})
