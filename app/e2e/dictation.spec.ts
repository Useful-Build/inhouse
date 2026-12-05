// Dictation in the composer (desktop only), on the demo build, whose mock answers one sample sentence: press the mic and
// the browser records (Chromium's fake microphone), press again and the text lands in the field at the cursor. A blocked
// microphone says so and leaves the field alone. The fake device is set per file (launchOptions), so no other spec changes.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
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
