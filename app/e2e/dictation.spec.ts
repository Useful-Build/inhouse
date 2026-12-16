// Dictation in the composer (desktop only), on the demo build, whose mock answers one sample sentence: press the mic and
// the browser records (Chromium's fake microphone), press again and the text lands in the field at the cursor. A blocked
// microphone says so and leaves the field alone. The fake device is set per file (launchOptions), so no other spec changes.
import { expect, fxFor, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest, fontsReady } from './states.js'
import { DEMO_DICTATION } from '../src/agent/demo-dictation.js'

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

async function start(page: Page) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
}
const composer = (page: Page) => page.locator('[data-composer]')
const field = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
const restNote = (page: Page) => composer(page).locator('[data-composer-rest-note]')

async function openAtRest(page: Page, fx: Fx) {
  await fx.seed({ theme: 'dark', demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(composer(page)).toBeVisible()
  await fontsReady(page)
}

/** Records every `data-composer-flex` change on Today's composer during one control flow. */
async function watchQuiet(page: Page) {
  await composer(page).evaluate(el => {
    const seen: string[] = []
    ;(window as unknown as { seenQuietFlex: string[] }).seenQuietFlex = seen
    new MutationObserver(() => seen.push(el.getAttribute('data-composer-flex') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-composer-flex'] })
  })
}
const seenQuietFlex = (page: Page) => page.evaluate(() => (window as unknown as { seenQuietFlex: string[] }).seenQuietFlex)
async function height(page: Page) { await atRest(page); return (await composer(page).boundingBox())!.height }

/** The pill at rest during a quiet control flow: 56px high, the hint line live and never a frame open. */
async function expectQuietRest(page: Page) {
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
  expect(await height(page)).toBe(56)
  await expect(page.locator('[data-ring-hint]')).toHaveJSProperty('inert', false)
  expect(await seenQuietFlex(page), 'never flickered open').toEqual([])
}

test('Dictate records, then puts the text in the field at the cursor', async ({ page }) => {
  await start(page)
  await field(page).fill('Check this: please')
  await field(page).evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(11, 11) })
  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  // Recording: a timer and the stop button.
  await expect(composer(page).getByRole('timer')).toBeVisible()
  // A real clip needs some audio: wait for the timer to reach a second (the fake device plays a beep).
  await expect(composer(page).getByRole('timer')).toHaveText('0:01')
  await composer(page).getByRole('button', { name: 'Stop dictating' }).click()
  await expect(composer(page).getByText('Transcribing…')).toBeVisible()
  await expect(field(page)).toHaveValue(`Check this: ${DEMO_DICTATION} please`)
  await expect(composer(page).getByRole('timer')).toHaveCount(0)
})

test('Enter finishes a recording without sending, Escape throws it away', async ({ page }) => {
  await start(page)
  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  await expect(composer(page).getByRole('timer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer(page).getByRole('timer')).toHaveCount(0)
  await expect(field(page)).toHaveValue('')

  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  await expect(composer(page).getByRole('timer')).toHaveText('0:01')
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  // Still on Today: Enter stopped the clip, it did not send the message.
  await expect(page).toHaveURL(/#\/today/)
})

test('Dictate records and transcribes in the pill, and the transcript opens the box with its words and caret', async ({ fx, page }) => {
  await openAtRest(page, fx)
  await field(page).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await page.locator('h1').click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
  await atRest(page)
  await watchQuiet(page)

  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  await expect(restNote(page)).toHaveText(/^Recording \d:\d\d$/)
  await expect(restNote(page).getByRole('timer')).toHaveText('0:01')
  await expectQuietRest(page)

  await composer(page).getByRole('button', { name: 'Stop dictating' }).click()
  await expect(restNote(page)).toHaveText('Transcribing…')
  await expectQuietRest(page)

  // The transcript lands: the box opens with the words and the caret at their end.
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(field(page)).toBeFocused()
  expect(await field(page).evaluate(el => { const t = el as HTMLTextAreaElement; return t.selectionStart === t.value.length && t.selectionEnd === t.value.length })).toBe(true)
  expect(await seenQuietFlex(page)).toEqual(['open'])
})

test('A dictation error at rest shows in the pill with Dismiss, and dismissing leaves it at rest and unfocused', async ({ fx, page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
  })
  await openAtRest(page, fx)
  await atRest(page)
  await watchQuiet(page)

  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  await expect(restNote(page).getByRole('alert')).toContainText('The microphone is blocked')
  await expectQuietRest(page)
  await expect(field(page)).not.toBeFocused()

  await restNote(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(restNote(page)).toHaveCount(0)
  await expect(field(page)).not.toBeFocused()
  await expectQuietRest(page)
})

test('A blocked microphone says so and leaves the field alone', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
  })
  await start(page)
  await field(page).fill('Draft I keep')
  await composer(page).getByRole('button', { name: 'Dictate' }).click()
  await expect(composer(page).getByRole('alert')).toContainText('The microphone is blocked')
  await expect(field(page)).toHaveValue('Draft I keep')
  await composer(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
})
