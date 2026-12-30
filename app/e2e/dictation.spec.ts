// Dictation in the composer (desktop only), on the demo build, whose engine follows a script: what a person presses, sees
// and gets, from setting it up to the text in the field. The microphone is Chromium's fake one. The model itself runs in
// e2e/real/dictation-model.spec.ts, and how it moves is e2e/motion/dictation.spec.ts.
import { expect, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { DEMO_DICTATION } from '../src/agent/demo-dictation.js'
import { expectQuietRest, seenQuietFlex, watchQuiet } from './support/composer.js'
import { allowMicrophone, composer, dictate, FAKE_MICROPHONE, field, foot, heard, holdMicrophone, mic, microphoneOn, openToday, panel, slot, timer, timesAsked } from './support/dictation.js'

test.use(FAKE_MICROPHONE)

const button = (page: Page, name: string) => composer(page).getByRole('button', { name, exact: true })
const selection = (page: Page) => field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
const select = (page: Page, from: number, to: number) => field(page).evaluate((el: HTMLTextAreaElement, [a, b]) => { el.focus(); el.setSelectionRange(a!, b!) }, [from, to])
const blockMicrophone = (page: Page) => page.addInitScript(() => {
  navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
})

// ---------- every session ----------

test('Dictate records, then puts the text in the field at the cursor', async ({ page }) => {
  await openToday(page)
  await field(page).fill('Check this: please')
  await select(page, 11, 11)
  await dictate(page)
  await expect(foot(page)).toContainText('Enter to finish, Esc to cancel')
  await expect(field(page)).toHaveJSProperty('readOnly', true)
  await expect(button(page, 'Send')).toBeDisabled()
  await button(page, 'Finish').click()
  await expect(field(page)).toHaveValue(`Check this: ${DEMO_DICTATION} please`)
  // The caret is after the new text and the field is live again.
  const end = 'Check this: '.length + DEMO_DICTATION.length
  await expect(field(page)).toBeFocused()
  expect(await selection(page)).toEqual([end, end])
  await expect(field(page)).toHaveJSProperty('readOnly', false)
  await expect(timer(page)).toBeHidden()
  await expect(composer(page).locator('[data-dictation-view]')).toHaveCount(0)
  expect(await microphoneOn(page)).toBe(false)
})

test('Dictated words fit a sentence they land inside', async ({ page }) => {
  await openToday(page, { text: 'For the red ones.', finishMs: 50 })
  await field(page).fill('Refund order and tell them.')
  await select(page, 12, 12)
  await dictate(page)
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue('Refund order for the red ones and tell them.')
})

test('Enter finishes and never sends, held or pressed again as the text lands', async ({ page }) => {
  await openToday(page, { finishMs: 100 })
  await dictate(page)
  await heard(page)
  // Someone still leaning on Enter when the words arrive, then pressing it once more in the same breath.
  const pressedAgain = field(page).evaluate((el: HTMLTextAreaElement) => new Promise<void>(done => {
    const look = () => {
      if (el.value === '') { requestAnimationFrame(look); return }
      for (const repeat of [true, false]) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }))
      done()
    }
    look()
  }))
  await page.keyboard.press('Enter')
  await pressedAgain
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(page).toHaveURL(/#\/today/)
  // A moment later Enter sends, as always.
  await expect(async () => {
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/chats/, { timeout: 500 })
  }).toPass()
})

test('Typing while the text writes itself in goes after it', async ({ page }) => {
  await openToday(page, { finishMs: 50 })
  await dictate(page)
  const typed = field(page).evaluate((el: HTMLTextAreaElement) => new Promise<string>(done => {
    const look = () => {
      if (el.value === '') { requestAnimationFrame(look); return }
      document.execCommand('insertText', false, ' Thanks')
      requestAnimationFrame(() => done(el.closest('[data-composer]')!.hasAttribute('data-layered') ? 'still drawn over' : 'the field shows'))
    }
    look()
  }))
  await page.keyboard.press('Enter')
  expect(await typed).toBe('the field shows')
  await expect(field(page)).toHaveValue(`${DEMO_DICTATION} Thanks`)
})

// As the browser's own Undo, a spelling fix or a dropped word does: the change comes with no key before it.
test('Replacing the text while it writes itself in keeps the new words', async ({ page }) => {
  await openToday(page, { finishMs: 50 })
  await dictate(page)
  // The text landing is a change too, so it's the last one that counts.
  await page.evaluate(() => {
    window.addEventListener('input', () => { document.documentElement.dataset.wasLayered = String(document.querySelector('[data-composer]')!.hasAttribute('data-layered')) }, { capture: true })
  })
  await page.keyboard.press('Enter')
  // Looked for often: the words take less than half a second to write themselves in.
  await expect.poll(() => field(page).inputValue(), { intervals: [20] }).toBe(DEMO_DICTATION)
  await field(page).fill('Draft I keep')
  await expect(page.locator('html')).toHaveAttribute('data-was-layered', 'true')
  await expect(composer(page)).not.toHaveAttribute('data-layered')
  await expect(field(page)).toHaveValue('Draft I keep')
})

for (const when of ['as the text writes itself in', 'once the text is there'] as const) {
  test(`Undo ${when} brings back the typed draft, and Redo the text`, async ({ page }) => {
    await openToday(page, { finishMs: 50 })
    await field(page).click()
    await page.keyboard.type('Check this: please')
    await select(page, 12, 18)
    await dictate(page)
    const landed = `Check this: ${DEMO_DICTATION}`
    if (when === 'once the text is there') {
      await page.keyboard.press('Enter')
      await expect(field(page)).toHaveValue(landed)
      await expect(composer(page)).not.toHaveAttribute('data-layered')
      await page.keyboard.press('ControlOrMeta+z')
    } else {
      // As the Edit menu's Undo: no key comes before it.
      const layered = field(page).evaluate((el: HTMLTextAreaElement, text) => new Promise<boolean>(done => {
        const look = () => {
          if (el.value !== text) { requestAnimationFrame(look); return }
          const was = el.closest('[data-composer]')!.hasAttribute('data-layered')
          document.execCommand('undo')
          done(was)
        }
        look()
      }), landed)
      await page.keyboard.press('Enter')
      expect(await layered, 'still writing itself in').toBe(true)
    }
    await expect(field(page)).toHaveValue('Check this: please')
    await expect(composer(page)).not.toHaveAttribute('data-layered')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(field(page)).toHaveValue(landed)
  })
}

test('Where the browser runs the model slowly, the wait says so', async ({ page }) => {
  await openToday(page, { slow: true, finishMs: 2500 })
  await dictate(page)
  await heard(page)
  await page.keyboard.press('Enter')
  await expect(foot(page)).toHaveText('Dictation is slower in this browser')
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(foot(page)).toHaveCount(0)
})

for (const when of ['while recording', 'while the text is on its way'] as const) {
  test(`Escape ${when} brings back the draft and its selection`, async ({ page }) => {
    await openToday(page, { finishMs: 3000 })
    await field(page).fill('Ships Thursday if in stock')
    await select(page, 6, 14)
    await dictate(page)
    if (when !== 'while recording') {
      await page.keyboard.press('Enter')
      await expect(composer(page)).toHaveAttribute('data-dictation', 'finishing')
    }
    await page.keyboard.press('Escape')
    await expect(composer(page)).not.toHaveAttribute('data-dictation')
    await expect(field(page)).toHaveValue('Ships Thursday if in stock')
    await expect(field(page)).toBeFocused()
    expect(await selection(page)).toEqual([6, 14])
    expect(await microphoneOn(page)).toBe(false)
    await expect(composer(page).getByText('Dictation cancelled')).toBeAttached()
  })
}

test('Attach is Cancel while recording, and Attach again as soon as they finish', async ({ page }) => {
  await openToday(page, { finishMs: 3000 })
  await dictate(page)
  await button(page, 'Cancel dictation').click()
  await expect(timer(page)).toBeHidden()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await dictate(page)
  await button(page, 'Finish').click()
  await expect(button(page, 'Attach')).toBeVisible()
  await expect(composer(page)).toHaveAttribute('data-dictation', 'finishing')
})

test('Dictate records in the pill, which opens on Finish, before the text lands', async ({ page }) => {
  await openToday(page, { finishMs: 1500 })
  await field(page).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await page.locator('h1').click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
  await atRest(page)
  await watchQuiet(page)

  await dictate(page)
  await expect(slot(page)).toHaveText('Listening. Enter to finish, Esc to cancel')
  await heard(page)
  await expectQuietRest(page)

  await button(page, 'Finish').click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(field(page)).toHaveValue('')
  await expect(foot(page)).toHaveText('Almost there')
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(foot(page)).toHaveCount(0)
  await expect(field(page)).toBeFocused()
  expect(await selection(page)).toEqual([DEMO_DICTATION.length, DEMO_DICTATION.length])
  expect(await seenQuietFlex(page)).toEqual(['open'])
})

test('Silence says so, first beside the trace and then in the pill, which never opens', async ({ page }) => {
  await openToday(page, { silent: true, finishMs: 2500 })
  await atRest(page)
  await watchQuiet(page)
  await dictate(page)
  await expect(slot(page)).toHaveText('No sound yet. Is your microphone on?')
  await page.keyboard.press('Enter')
  await expect(slot(page)).toHaveText('Almost there')
  await expect(slot(page)).toContainText("Didn't hear anything. Try again, a little closer to the microphone.")
  await expect(slot(page).getByRole('alert')).toHaveCount(0)
  await expectQuietRest(page)
})

test('A second Enter after silence does not turn the microphone back on', async ({ page }) => {
  await openToday(page, { silent: true, finishMs: 0 })
  await dictate(page)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(composer(page)).not.toHaveAttribute('data-dictation')
  await expect(slot(page)).toContainText("Didn't hear anything")
  expect(await microphoneOn(page)).toBe(false)
})

test('A minute is the most: the last 10 seconds count down, and it finishes by itself', async ({ page }) => {
  await page.clock.install()
  await openToday(page)
  await dictate(page)
  await page.clock.runFor(52_000)
  await expect(timer(page)).toHaveText(/^[78]s left$/)
  await page.clock.runFor(9_000)
  await page.clock.runFor(1_500)
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(foot(page)).toHaveText('Stopped at one minute')
  await page.clock.runFor(5_000)
  await expect(foot(page)).toHaveCount(0)
})

test('When it fails, the row says so and the draft stays', async ({ page }) => {
  await openToday(page, { text: null, finishMs: 50 })
  await field(page).fill('Draft I keep')
  await dictate(page)
  await page.keyboard.press('Enter')
  await expect(composer(page).getByRole('alert')).toHaveText("Couldn't turn that into text. Try again.")
  await expect(field(page)).toHaveValue('Draft I keep')
  await field(page).press('End')
  await page.keyboard.type('!')
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
  await expect(field(page)).toHaveValue('Draft I keep!')
})

test('A dictation error at rest shows in the pill with Dismiss, and dismissing leaves it at rest and unfocused', async ({ page }) => {
  await openToday(page)
  await blockMicrophone(page)
  await page.reload()
  await atRest(page)
  await watchQuiet(page)
  await mic(page).click()
  await expect(slot(page).getByRole('alert')).toContainText('The microphone is blocked')
  await expectQuietRest(page)
  await expect(field(page)).not.toBeFocused()
  await slot(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(slot(page)).toHaveCount(0)
  await expect(field(page)).not.toBeFocused()
  await expectQuietRest(page)
})

test('A blocked microphone says so and leaves the field alone', async ({ page }) => {
  await openToday(page)
  await blockMicrophone(page)
  await page.reload()
  await field(page).fill('Draft I keep')
  await mic(page).click()
  await expect(composer(page).getByRole('alert')).toContainText('The microphone is blocked')
  await expect(field(page)).toHaveValue('Draft I keep')
  await button(page, 'Dismiss').click()
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
})

test('When the microphone fails to open, the next press tries again', async ({ page }) => {
  await openToday(page)
  await page.evaluate(() => {
    const devices = navigator.mediaDevices
    const open = devices.getUserMedia.bind(devices)
    devices.getUserMedia = () => { devices.getUserMedia = open; return Promise.reject(new DOMException('', 'NotReadableError')) }
  })
  await mic(page).click()
  await expect(composer(page).getByRole('alert')).toContainText('in use by another app')
  await dictate(page)
})

test('Going to another page turns the microphone off', async ({ page }) => {
  await openToday(page)
  await dictate(page)
  expect(await microphoneOn(page)).toBe(true)
  await page.goto('/?demo#/routines')
  await expect(composer(page)).toHaveCount(0)
  expect(await microphoneOn(page)).toBe(false)
})

test('A second press or leaving while the browser asks leaves no microphone on', async ({ page }) => {
  await openToday(page)
  await holdMicrophone(page)
  await mic(page).click()
  await expect(composer(page)).toHaveAttribute('data-dictation', 'asking')
  await mic(page).click()
  await page.goto('/?demo#/routines')
  await expect(composer(page)).toHaveCount(0)
  await allowMicrophone(page)
  // The stream did open, after they had gone, and was closed again.
  await expect.poll(() => page.evaluate(() => (window as unknown as { micStreams: MediaStream[] }).micStreams.length)).toBe(1)
  await expect.poll(() => microphoneOn(page)).toBe(false)
  expect(await timesAsked(page)).toBe(1)
})

test('A first press still loading does not turn the microphone on in the next task', async ({ page }) => {
  await openToday(page)
  const tasks = page.getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-open]')
  // The next task has cards, whose code the page waits for without a composer. Opened once already, it keeps the composer
  // that was pressed, which is the one that could carry the press along.
  await tasks.nth(1).click()
  await expect(tasks.nth(1)).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible()
  await tasks.nth(0).click()
  await expect(tasks.nth(0)).toHaveAttribute('aria-current', 'page')
  await composer(page).evaluate(el => { el.setAttribute('data-pressed-here', '') })
  await holdMicrophone(page)
  await allowMicrophone(page)
  // Dictation's own code, held back until they've moved on.
  let release = () => {}
  const moved = new Promise<void>(done => { release = done })
  let held = 0
  await page.route('**/assets/*.js', async route => { held++; await moved; await route.continue() })
  await mic(page).click()
  await expect.poll(() => held).toBeGreaterThan(0)
  const before = page.url()
  await tasks.nth(1).click()
  await expect(page).not.toHaveURL(before)
  await expect(tasks.nth(1)).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('[data-composer][data-pressed-here]')).toBeVisible()
  // That composer loads the engine last, with or without a press to serve. Once it has run and the page has drawn, a
  // press that had followed them here would have asked for the microphone.
  const engine = page.waitForResponse(/\/assets\/scripted-engine/)
  release()
  await page.evaluate(async url => {
    await import(url)
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
  }, (await engine).url())
  expect(await timesAsked(page)).toBe(0)
  await expect(composer(page)).not.toHaveAttribute('data-dictation')
  await dictate(page)
})

test('It works in a started task, and with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openToday(page, { finishMs: 50 })
  await field(page).fill('Hello')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/chats/)
  await expect(button(page, 'Stop')).toHaveCount(0, { timeout: 30_000 })
  await dictate(page)
  await expect(foot(page)).toHaveText(/Enter to finish, Esc to cancel$/)
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
  await expect(field(page)).toBeFocused()
})

// ---------- the first time ----------

const ask = async (page: Page) => {
  await mic(page).click()
  await expect(panel(page)).toHaveAttribute('data-step', 'ask')
}
const start = async (page: Page) => {
  await ask(page)
  await button(page, 'Download and start').click()
  await expect(panel(page)).toHaveAttribute('data-step', 'down')
}

test('One press sets it up and they are talking: nothing to press at the end', async ({ page }) => {
  await openToday(page, { model: 'none', finishMs: 50 })
  await ask(page)
  await expect(panel(page)).toContainText(/\d+ MB, one time\. Your voice never leaves this computer\./)
  await button(page, 'Download and start').click()
  await expect(panel(page).getByRole('progressbar', { name: 'Downloading dictation' })).toBeVisible()
  await expect(panel(page)).toContainText('Then just start talking')
  await expect(field(page)).toBeFocused()
  // The browser asked at the press. Until they talk, the microphone is off again.
  expect(await microphoneOn(page)).toBe(false)
  await expect(panel(page)).toContainText('Ready')
  await expect(timer(page)).toBeVisible()
  await expect(page.locator('[data-toast]')).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  await expect(composer(page).getByText('Start talking', { exact: true })).toBeVisible()
  await heard(page)
  await expect(composer(page).getByText('Start talking', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue(DEMO_DICTATION)
})

test('Typing while it downloads stops it from starting by itself', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await start(page)
  await page.keyboard.type('Refund')
  await expect(panel(page)).toContainText('Keep typing')
  await expect(foot(page)).toHaveText('Dictation is ready. Press the mic to talk')
  await expect(panel(page)).toHaveCount(0)
  await expect(mic(page)).toHaveAttribute('data-armed')
  await expect(timer(page)).toBeHidden()
  expect(await microphoneOn(page)).toBe(false)
  await expect(field(page)).toHaveValue('Refund')
})

test('Typing while the browser asks for the microphone counts too', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await holdMicrophone(page)
  await ask(page)
  await button(page, 'Download and start').click()
  await expect.poll(() => timesAsked(page)).toBe(1)
  await page.keyboard.type('Refund')
  await allowMicrophone(page)
  await expect(panel(page)).toContainText('Keep typing')
  await expect(foot(page)).toHaveText('Dictation is ready. Press the mic to talk')
  await expect(timer(page)).toBeHidden()
  await expect(field(page)).toHaveValue('Refund')
})

test('Leaving while it downloads stops it from starting by itself, and a toast says when it is ready', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await start(page)
  await page.goto('/?demo#/routines')
  await expect(page.getByText('Dictation is ready')).toBeVisible()
  expect(await microphoneOn(page)).toBe(false)
  await page.goto('/?demo#/today')
  await dictate(page)
})

test('Opening another task while it downloads leaves the panel and the microphone behind', async ({ page }) => {
  await openToday(page, { model: 'none' })
  const tasks = page.getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-open]')
  await tasks.nth(0).click()
  await expect(composer(page)).toBeVisible()
  await start(page)
  await tasks.nth(1).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(mic(page)).toHaveAttribute('data-armed')
  await expect(timer(page)).toBeHidden()
  expect(await microphoneOn(page)).toBe(false)
})

test('Sending a draft while it downloads stops it from starting by itself', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await page.getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-open]').first().click()
  await field(page).fill('Refund order 10442')
  await start(page)
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue('')
  await expect(mic(page)).toHaveAttribute('data-armed')
  await expect(timer(page)).toBeHidden()
  expect(await microphoneOn(page)).toBe(false)
})

test('A press outside closes the panel, the mic shows the download, and pressing it opens the panel again', async ({ page }) => {
  await openToday(page, { model: 'none', downloadMs: 6000 })
  await start(page)
  await page.locator('h1').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
  await expect(mic(page)).toHaveAccessibleName(/^Setting up, \d+%$/)
  await mic(page).click()
  await expect(panel(page)).toHaveAttribute('data-step', 'down')
  await button(page, 'Cancel').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(mic(page)).toHaveAccessibleName('Dictate')
  await ask(page)
})

test('If nobody speaks, a recording that started by itself turns the microphone off', async ({ page }) => {
  await openToday(page, { model: 'none', silent: true, downloadMs: 500 })
  await start(page)
  await expect(timer(page)).toBeVisible()
  await expect(foot(page)).toHaveText('Dictation is ready. Press the mic to talk', { timeout: 12_000 })
  await expect(timer(page)).toBeHidden()
  expect(await microphoneOn(page)).toBe(false)
})

test('A lost connection pauses the download, and it carries on by itself from where it was', async ({ page, context }) => {
  await openToday(page, { model: 'none', downloadMs: 4000, finishMs: 50 })
  await start(page)
  const share = () => panel(page).getByRole('progressbar').getAttribute('aria-valuenow').then(Number)
  await expect.poll(share).toBeGreaterThan(20)
  await context.setOffline(true)
  await expect(panel(page)).toContainText("Paused, you're offline")
  const paused = await share()
  await context.setOffline(false)
  await expect(panel(page)).toHaveAttribute('data-step', 'down')
  expect(await share()).toBeGreaterThanOrEqual(paused)
  // The rest of the download, then "Ready".
  await expect(timer(page)).toBeVisible({ timeout: 15_000 })
})

test('A download the server cut short says how much is saved, and Try again carries on from there', async ({ page }) => {
  await openToday(page, { model: 'none', stopAt: { share: 0.5, as: 'failed' } })
  await start(page)
  await expect(panel(page)).toContainText("The download stopped50% is saved, so it won't start over")
  await button(page, 'Try again').click()
  await expect(timer(page)).toBeVisible()
})

test('No room for it says how much it needs', async ({ page }) => {
  await openToday(page, { model: 'none', stopAt: { share: 0.1, as: 'full' } })
  await start(page)
  await expect(panel(page)).toContainText(/Not enough space on this computerDictation needs \d+ MB\. Free some up, then try again\./)
})

test('Not now changes nothing, and the next press asks again', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await ask(page)
  await button(page, 'Not now').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
  await ask(page)
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
})

test('A blocked microphone downloads nothing', async ({ page }) => {
  await openToday(page, { model: 'none' })
  await blockMicrophone(page)
  await page.reload()
  await ask(page)
  await button(page, 'Download and start').click()
  await expect(composer(page).getByRole('alert')).toContainText('The microphone is blocked')
  await expect(panel(page)).toHaveCount(0)
  await expect(mic(page)).toHaveAccessibleName('Dictate')
})

test('A browser that cannot run it says so in the pill', async ({ page }) => {
  await openToday(page, { model: 'none', canRun: false })
  await mic(page).click()
  await expect(slot(page).getByRole('alert')).toHaveText("This browser can't run dictation. Use a current Chrome or Edge.")
})

test('With no connection there is nothing to set up yet, and the pill says so', async ({ page, context }) => {
  await openToday(page, { model: 'none' })
  await ask(page)
  await button(page, 'Not now').click()
  await context.setOffline(true)
  await mic(page).click()
  await expect(slot(page).getByRole('alert')).toHaveText("You're offline. Connect to the internet once to set up dictation.")
})
