// Two pictures made in an answer, frame by frame, on the test build's real client: the events the server sends for them
// (server/do/brand-agent/pictures-live.test.ts holds the server to these), the second picture first. It would fail if, in
// any frame:
//  - a finished picture took a tile of its own beside the covered places (two pictures, more than two tiles);
//  - a place opened onto another's picture, or went from its light to its picture without opening.
// Runs in the `motion-real` project only (MOTION=1 with the test build: `gh workflow run motion`).
import { readFileSync, writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { AT, fakeRun } from '../support/clients/run-socket.js'
import { expect, test } from '../support/test-build/index.js'
import { budget, report } from './budget.js'

const RUN = 'r_Picturesaaaaaaaaaaaaaa'
const TURN = 't_Picturesaaaaaaaaaaaaaa'
const CALL = 'i_Picturesaaaaaaaaaaaaaa'
const FILES = ['f_PictureOneaaaaaaaaaaaa', 'f_PictureTwoaaaaaaaaaaaa']
const ASK = 'Make two pictures of a steel bottle on wet slate.'
/** Frames each stage is held for, so it shows in the film. */
const STAGE_FRAMES = 45

interface Tile { state: string; file: string | null }
interface Frame { t: number; line: string; tiles: Tile[] }
type Sampled = Window & { __pictureFrames: Frame[]; __pictureStop: boolean }

const startSampling = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Sampled
  w.__pictureFrames = []
  w.__pictureStop = false
  const tick = (t: number) => {
    const tiles = [...document.querySelectorAll<HTMLElement>('ol[aria-label="Images"] > li')].map(li => ({
      state: li.hasAttribute('data-arriving') ? 'opening' : li.dataset.picture ?? '',
      file: li.querySelector('img[data-output-image]')?.getAttribute('src')?.match(/f_[\w-]{22}/)?.[0] ?? null,
    }))
    w.__pictureFrames.push({ t, line: document.querySelector<HTMLElement>('[data-thinking]')?.innerText ?? '', tiles })
    if (!w.__pictureStop) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})
const moreFrames = async (page: Page, n: number) => {
  const have = await page.evaluate(() => (window as unknown as Sampled).__pictureFrames.length)
  await page.waitForFunction(m => (window as unknown as Sampled).__pictureFrames.length >= m, have + n)
}
const stopSampling = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Sampled
  w.__pictureStop = true
  return w.__pictureFrames
})
const runsOf = (states: readonly string[]) => states.filter((s, i) => s !== states[i - 1])

test('two pictures: the light opens each place onto its own picture, and no frame has a third tile', async ({ page, context, request }) => {
  const chatId = await createChat(request, actor('memberA'), undefined, 'Pictures')
  for (const [i, file] of FILES.entries()) {
    const body = readFileSync(new URL(`../../public-demo/library/riviera-${i + 1}.webp`, import.meta.url))
    await page.route(`**/api/library/${file}/download`, route => route.fulfill({ contentType: 'image/webp', body }))
  }
  const run = await fakeRun(page, chatId, RUN, TURN)
  const frame = (event: Record<string, unknown>) => run.frame(chatId, event)
  const saved = (n: number) => frame({
    type: 'file', turnId: TURN, fileId: FILES[n - 1], name: `steel-bottle-${n}.webp`, bytes: 1000, contentType: 'image/webp',
    image: { call: CALL, n, model: 'FLUX 3.1', width: 640, height: 640 },
  })
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  const composer = page.locator('[data-composer]')
  await composer.getByRole('textbox').fill(ASK)
  await startSampling(page)
  await composer.locator('[data-composer-send]').click()
  await run.attached

  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: ASK, attachments: [], priority: 'next', by: 'm_dana' })
  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  frame({ type: 'step', turnId: TURN, stepId: `${TURN}.s0`, label: 'Working on your images', tool: 'mcp__inhouse__make_image' })
  frame({ type: 'images', turnId: TURN, call: CALL, count: 2, width: 1, height: 1, notMade: [] })
  const tiles = page.getByRole('log', { name: 'Conversation' }).getByRole('list', { name: 'Images' }).locator('> li')
  await expect(tiles).toHaveCount(2)
  await expect(tiles.first().locator('[data-light]')).toBeVisible()
  await moreFrames(page, STAGE_FRAMES)
  saved(2)
  await moreFrames(page, STAGE_FRAMES)
  saved(1)
  // The light takes 3 s to open. The answer is still being written all the while.
  await expect(tiles.locator('[data-light]')).toHaveCount(0, { timeout: 20_000 })
  await moreFrames(page, STAGE_FRAMES)
  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: 'Here are the two pictures.' }, model: 'sonnet', at: AT })
  frame({ type: 'turn.finished', turnId: TURN, outcome: 'done' })
  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  await expect(page.getByText('Here are the two pictures.')).toBeVisible()
  await moreFrames(page, STAGE_FRAMES)

  const frames = await stopSampling(page)
  const most = Math.max(...frames.map(f => f.tiles.length))
  const shown = frames.filter(f => f.tiles.length > 0)
  const states = [0, 1].map(i => runsOf(shown.map(f => f.tiles[i]?.state ?? 'none')))
  const measured = { frames: frames.length, most_tiles: most, states }
  report('pictures', measured)
  writeFileSync(test.info().outputPath('frames-pictures.json'), JSON.stringify({ measured, frames }, null, 1))

  budget('tiles for two pictures', most, 2, `${most} tiles in one frame`)
  for (const [i, file] of FILES.entries()) {
    expect.soft(states[i], `place ${i + 1}`).toEqual(['waiting', 'opening', 'ready'])
    expect.soft([...new Set(shown.flatMap(f => f.tiles[i]?.file ?? []))], `the picture in place ${i + 1}`).toEqual([file])
  }
})
