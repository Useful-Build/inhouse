// Driving the composer's dictation on the demo build, whose engine follows a script (src/dictation/scripted-engine.ts).
import type { Page } from '@playwright/test'
import type { DictationScript } from '../../src/dictation/scripted-engine.js'
import { fontsReady, type Theme } from '../states.js'
import { expect, fxFor } from './fx.js'

/** Chromium's own fake microphone, allowed without a question. */
export const FAKE_MICROPHONE = {
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
}

export const composer = (page: Page) => page.locator('[data-composer]')
export const field = (page: Page) => composer(page).getByRole('textbox')
export const mic = (page: Page) => composer(page).locator('[data-composer-mic]')
export const timer = (page: Page) => composer(page).getByRole('timer')
export const panel = (page: Page) => composer(page).locator('[data-step]')
/** What the resting pill says in the field's place. */
export const slot = (page: Page) => composer(page).locator('[data-composer-rest-note]')
/** What it says beside the tools. */
export const foot = (page: Page) => composer(page).locator('.dictation-foot[data-on]')

export async function openToday(page: Page, script: DictationScript = {}, theme: Theme = 'light') {
  await page.addInitScript(s => {
    window.__dictation = s
    // Every stream the page opens, so a test can say whether the microphone is on.
    const streams: MediaStream[] = []
    ;(window as unknown as { micStreams: MediaStream[] }).micStreams = streams
    const devices = navigator.mediaDevices
    const open = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async constraints => { const stream = await open(constraints); streams.push(stream); return stream }
  }, script)
  await fxFor(page, undefined).seed({ theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(composer(page)).toBeVisible()
  await fontsReady(page)
}

export const microphoneOn = (page: Page) =>
  page.evaluate(() => (window as unknown as { micStreams: MediaStream[] }).micStreams.some(s => s.getTracks().some(t => t.readyState === 'live')))

/** Leaves the browser's microphone question open until `allowMicrophone`. */
export const holdMicrophone = (page: Page) => page.evaluate(() => {
  const devices = navigator.mediaDevices
  const open = devices.getUserMedia.bind(devices)
  const w = window as unknown as { asked: number; allow: () => void }
  w.asked = 0
  const answer = new Promise<void>(done => { w.allow = done })
  devices.getUserMedia = async constraints => { w.asked++; await answer; return open(constraints) }
})
export const allowMicrophone = (page: Page) => page.evaluate(() => { (window as unknown as { allow: () => void }).allow() })
export const timesAsked = (page: Page) => page.evaluate(() => (window as unknown as { asked: number }).asked)

/** Presses the mic and waits until it's recording. */
export async function dictate(page: Page) {
  await mic(page).click()
  await expect(timer(page)).toBeVisible()
}

/** Waits until the composer has heard a voice (the script's starts by itself). */
export async function heard(page: Page) {
  await expect(composer(page).locator('.dictation-foot, .dictation-slot').getByText('Enter to finish, Esc to cancel', { exact: true }).first()).toBeAttached()
}
