// Dictation's movement, frame by frame, and a picture of each of its states in light and dark. It would fail if:
//  - the mic, going up into the setup panel or back down, shows twice, turns back on its way or doesn't end exactly where
//    the real one is;
//  - it lands as anything but the Finish button, already listening;
//  - the text starts to write itself in before the field holds it, with the caret and focus.
// The pictures (dictation-<theme>-<state>.png in the results) are for comparing with the approved design by eye.
// Runs in the `motion` project only (MOTION=1). To get the pictures: `gh workflow run targeted -f project=motion
// -f specs=e2e/motion/dictation.spec.ts`.
import type { Page, TestInfo } from '@playwright/test'
import { expect, test } from '../support/fx.js'
import { composer, dictate, FAKE_MICROPHONE, field, foot, heard, mic, openToday, panel, slot, timer } from '../support/dictation.js'
import { atRest, THEMES, type Theme } from '../states.js'
import type { DictationScript } from '../../src/dictation/scripted-engine.js'

test.use(FAKE_MICROPHONE)

interface Spot { x: number; y: number; size: number }
interface Frame {
  t: number
  /** Where each of the three is, when it can be seen: the bar's button, the panel's disc, and the one travelling. */
  bar: Spot | null; disc: Spot | null; flight: Spot | null
  recording: boolean
  landed: boolean; value: string; focused: boolean
}

const watch = (page: Page) => page.evaluate(() => {
  const frames: Frame[] = []
  ;(window as unknown as { frames: Frame[] }).frames = frames
  const spot = (selector: string): Spot | null => {
    const el = document.querySelector<HTMLElement>(selector)
    if (!el || getComputedStyle(el).opacity === '0') return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, size: r.width }
  }
  const look = () => {
    const input = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!
    frames.push({
      t: performance.now(), bar: spot('[data-composer-mic]'), disc: spot('[data-mic-disc]'), flight: spot('[data-mic-flight] .dictation-disc'),
      recording: document.querySelector('[data-composer]')!.getAttribute('data-dictation') === 'recording',
      landed: document.querySelector('.dictation-head[data-landed]') !== null, value: input.value, focused: document.activeElement === input,
    })
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
})
const seen = (page: Page) => page.evaluate(() => (window as unknown as { frames: Frame[] }).frames)

const away = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)

/** One trip: the frames with the mic in the air, one mic only, always moving on, from near `from` to exactly `to`. */
function trip(frames: Frame[], up: boolean) {
  const flying = frames.filter(f => f.flight !== null)
  expect(flying.length, 'frames in the air').toBeGreaterThan(8)
  for (const f of flying) expect([f.bar, f.disc], 'only the travelling mic shows').toEqual([null, null])
  const sign = up ? 1 : -1
  flying.reduce((a, b) => {
    expect(sign * (a.flight!.x - b.flight!.x), 'sideways, it never turns back').toBeGreaterThanOrEqual(-0.5)
    expect(sign * (b.flight!.size - a.flight!.size), 'nor does its size').toBeGreaterThanOrEqual(-0.5)
    return b
  })
  // It's slowing down as it lands, so what's left after the last frame in the air is no more than that frame's own step.
  const [before, last] = [flying.at(-2)!.flight!, flying.at(-1)!.flight!]
  return { last, near: 2 + away(before, last), after: frames[frames.indexOf(flying.at(-1)!) + 1]! }
}

test('the mic lifts into the panel, drops back as Finish, and is listening when it lands', async ({ page }, info) => {
  await openToday(page, { model: 'none', downloadMs: 700 })
  await atRest(page)
  await watch(page)
  await mic(page).click()
  await expect(panel(page)).toHaveAttribute('data-step', 'ask')
  await atRest(page)
  const rising = await seen(page)
  const up = trip(rising, true)
  expect(up.last.size).toBeGreaterThan(55)
  expect(away(up.after.disc!, up.last), 'px between the last frame in the air and the disc').toBeLessThan(up.near)

  await composer(page).getByRole('button', { name: 'Download and start' }).click()
  await expect(timer(page)).toBeVisible()
  await expect(composer(page)).not.toHaveAttribute('data-mic-flying')
  await atRest(page)
  const all = await seen(page)
  const down = trip(all.slice(rising.length), false)
  expect(away(down.after.bar!, down.last), 'px between the last frame in the air and the button').toBeLessThan(down.near)
  expect(down.after.recording, 'recording as it lands').toBe(true)
  await expect(mic(page)).toHaveAccessibleName('Finish')
  await page.screenshot({ path: info.outputPath('dictation-landed.png') })
})

test('the field holds the text, the caret and focus before the first word shows', async ({ page }) => {
  await openToday(page, { finishMs: 500 })
  await dictate(page)
  await heard(page)
  await watch(page)
  await page.keyboard.press('Enter')
  await expect(field(page)).not.toHaveValue('')
  await expect(composer(page)).not.toHaveAttribute('data-layered')
  const writing = (await seen(page)).filter(f => f.landed)
  expect(writing.length, 'frames of writing').toBeGreaterThan(5)
  for (const f of writing) { expect(f.value).not.toBe(''); expect(f.focused).toBe(true) }
  expect(writing.at(-1)!.t - writing[0]!.t, 'ms of writing').toBeLessThan(700)
})

// ---------- pictures ----------

interface Picture { script?: DictationScript; clock?: boolean; go: (page: Page) => Promise<void> }
const ask = async (page: Page) => { await mic(page).click(); await expect(panel(page)).toHaveAttribute('data-step', 'ask') }
const start = async (page: Page) => { await ask(page); await composer(page).getByRole('button', { name: 'Download and start' }).click() }
const partly = async (page: Page) => { await start(page); await expect.poll(() => panel(page).getByRole('progressbar').getAttribute('aria-valuenow').then(Number)).toBeGreaterThan(40) }
const task = async (page: Page, draft: string, from: number, to: number) => {
  await field(page).fill('Hello')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/chats/)
  await expect(composer(page).getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 30_000 })
  await field(page).fill(draft)
  await field(page).evaluate((el: HTMLTextAreaElement, [a, b]) => { el.focus(); el.setSelectionRange(a!, b!) }, [from, to])
}
const DRAFT = 'Refund order 10442 and tell the customer it ships Thursday if the stock is back.'
const slow: DictationScript = { model: 'none', downloadMs: 8000 }
/** The browser's microphone question, left open. */
const unanswered = (page: Page) => page.evaluate(() => {
  navigator.permissions.query = () => Promise.resolve({ state: 'prompt' } as PermissionStatus)
  navigator.mediaDevices.getUserMedia = () => new Promise(() => {})
})

const PICTURES: Record<string, Picture> = {
  'pill-listening': { script: { silent: true }, go: dictate },
  'pill-speaking': { go: async page => { await dictate(page); await heard(page) } },
  'pill-no-sound': { script: { silent: true }, go: async page => { await dictate(page); await expect(slot(page)).toContainText('No sound yet') } },
  'pill-last-seconds': { clock: true, go: async page => { await dictate(page); await page.clock.runFor(54_000); await expect(timer(page)).toContainText('left') } },
  'almost-there': { script: { finishMs: 6000 }, go: async page => { await dictate(page); await heard(page); await page.keyboard.press('Enter'); await expect(foot(page)).toHaveText('Almost there') } },
  'slower-here': { script: { slow: true, finishMs: 6000 }, go: async page => { await dictate(page); await heard(page); await page.keyboard.press('Enter'); await expect(foot(page)).toHaveText('Dictation is slower in this browser') } },
  landed: { go: async page => { await dictate(page); await page.keyboard.press('Enter'); await expect(field(page)).not.toHaveValue(''); await expect(composer(page)).not.toHaveAttribute('data-layered') } },
  'nothing-heard': { script: { silent: true, finishMs: 50 }, go: async page => { await dictate(page); await page.keyboard.press('Enter'); await expect(slot(page)).toContainText("Didn't hear") } },
  'could-not-finish': { script: { text: null, finishMs: 50 }, go: async page => { await dictate(page); await heard(page); await page.keyboard.press('Enter'); await expect(composer(page).getByRole('alert')).toBeVisible() } },
  'pill-blocked': { go: async page => {
    await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotAllowedError')) })
    await mic(page).click()
    await expect(slot(page).getByRole('alert')).toBeVisible()
  } },
  'setup-asks': { script: slow, go: ask },
  'setup-browser-question': { script: slow, go: async page => { await unanswered(page); await start(page); await expect(panel(page)).toHaveAttribute('data-step', 'permission') } },
  'setup-downloading': { script: slow, go: partly },
  'setup-downloading-typed': { script: slow, go: async page => { await partly(page); await page.keyboard.type('Refund order 10442') } },
  'setup-offline': { script: slow, go: async page => { await partly(page); await page.context().setOffline(true); await expect(panel(page)).toHaveAttribute('data-step', 'offline') } },
  'setup-stopped': { script: { model: 'none', stopAt: { share: 0.42, as: 'failed' } }, go: async page => { await start(page); await expect(panel(page)).toHaveAttribute('data-step', 'failed') } },
  'setup-no-space': { script: { model: 'none', stopAt: { share: 0.02, as: 'full' } }, go: async page => { await start(page); await expect(panel(page)).toHaveAttribute('data-step', 'full') } },
  'setup-almost-ready': { script: { model: 'none', downloadMs: 500, loadMs: 8000 }, go: async page => { await start(page); await expect(panel(page)).toHaveAttribute('data-step', 'open') } },
  'setup-ready': { script: { model: 'none', downloadMs: 500 }, go: async page => { await start(page); await expect(panel(page)).toHaveAttribute('data-step', 'go') } },
  'setup-listening': { script: { model: 'none', downloadMs: 500, silent: true }, go: async page => { await start(page); await dictateByItself(page) } },
  'mic-ring': { script: slow, go: async page => { await partly(page); await page.locator('h1').click(); await expect(panel(page)).toHaveCount(0) } },
  'mic-ready': { script: { model: 'none', downloadMs: 1500 }, go: async page => { await start(page); await page.keyboard.type('Refund'); await expect(foot(page)).toContainText('Dictation is ready') } },
  'mic-ready-closed': { script: { model: 'none', downloadMs: 1500 }, go: async page => {
    await start(page)
    await page.locator('h1').click()
    await expect(mic(page)).toHaveAttribute('data-armed')
    await expect(page.locator('[data-toast]')).toHaveCount(0)
  } },
  'before-setup': { script: slow, go: async () => {} },
  'cannot-run': { script: { model: 'none', canRun: false }, go: async page => { await mic(page).click(); await expect(slot(page).getByRole('alert')).toBeVisible() } },
  'stopped-at-a-minute': { clock: true, go: async page => { await dictate(page); await page.clock.runFor(60_500); await page.clock.runFor(1500); await expect(foot(page)).toHaveText('Stopped at one minute') } },
  'reduced-motion': { go: async page => { await page.emulateMedia({ reducedMotion: 'reduce' }); await dictate(page); await heard(page) } },
  'task-finishing': { script: { finishMs: 6000 }, go: async page => { await task(page, DRAFT, 18, 18); await dictate(page); await heard(page); await page.keyboard.press('Enter'); await expect(foot(page)).toHaveText('Almost there') } },
  'task-landed': { script: { text: 'For the Merino Wool Beanie in navy.' }, go: async page => { await task(page, DRAFT, 18, 18); await dictate(page); await heard(page); await page.keyboard.press('Enter'); await expect(field(page)).toHaveValue(/in navy and tell/); await expect(composer(page)).not.toHaveAttribute('data-layered') } },
  'task-microphone-in-use': { go: async page => {
    await task(page, DRAFT, 18, 18)
    await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotReadableError')) })
    await mic(page).click()
    await expect(composer(page).getByRole('alert')).toBeVisible()
  } },
  'task-mid-draft': { go: async page => { await task(page, DRAFT, 18, 18); await dictate(page); await heard(page) } },
  'task-selection': { go: async page => { await task(page, DRAFT, 50, 58); await dictate(page); await heard(page) } },
  'task-setup': { script: slow, go: async page => { await task(page, '', 0, 0); await partly(page) } },
}
const dictateByItself = async (page: Page) => {
  await expect(timer(page)).toBeVisible()
  await expect(composer(page)).not.toHaveAttribute('data-mic-flying')
}

/** The composer with a little of the page round it. */
async function picture(page: Page, info: TestInfo, name: string) {
  const box = (await composer(page).boundingBox())!
  await page.screenshot({ path: info.outputPath(`${name}.png`), clip: { x: box.x - 24, y: box.y - 24, width: box.width + 48, height: box.height + 48 } })
}

for (const theme of THEMES) {
  for (const [name, state] of Object.entries(PICTURES)) {
    test(`picture: ${name}, ${theme satisfies Theme}`, async ({ page }, info) => {
      test.skip(process.env.GITHUB_WORKFLOW !== 'targeted', 'for the eye, on request: nothing fails on a picture')
      if (state.clock) await page.clock.install()
      await openToday(page, state.script, theme)
      await atRest(page)
      await state.go(page)
      // Off the buttons, so none is drawn as hovered.
      await page.mouse.move(0, 0)
      if (!state.clock && name !== 'setup-ready') await atRest(page)
      await picture(page, info, `dictation-${theme}-${name}`)
    })
  }
}
