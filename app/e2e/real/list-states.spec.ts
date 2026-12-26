// Lists being read, and lists whose read failed, on the test build (U-03, U-04). The pages are real; the test holds or
// fails one route at a time with `page.route`. It would fail if: Today showed the day-one screen ("Let's get your Inhouse agent ready")
// while its lists were still read; a page said "nothing here" while its list was read or after its read failed; a failed
// read offered no Retry, or Retry didn't load the list; Today's composer left its foot while its lists were read, or
// settling remounted the composer (losing its text and focus); or opening a stored chat showed a
// blank thread with no sign.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'

/** Holds every request matching `glob` until the returned release is called. */
async function hold(page: Page, glob: string) {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route(glob, async route => { await held; await route.fallback() })
  return release
}

/** Holds `/api/today` until the returned release is called, then answers an empty day so no earlier spec's card shows. */
async function holdToday(page: Page) {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route(url => url.pathname === '/api/today', async route => {
    await held
    await route.fulfill({ json: { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } })
  })
  return release
}

test('Today never shows the day-one screen while its lists are read: the skeleton does', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const releases = await Promise.all([hold(page, '**/api/tools'), holdToday(page), hold(page, '**/api/routines*')])
  // Watch the whole time, not only at the end: the flash was a moment long.
  await page.addInitScript(() => {
    const w = window as unknown as { sawSetup: boolean }
    w.sawSetup = false
    new MutationObserver(() => { if (document.body?.textContent?.includes("Let's get your Inhouse agent ready")) w.sawSetup = true })
      .observe(document, { subtree: true, childList: true, characterData: true })
  })
  await open(page, 'admin', '#/today')
  try {
    await expect(page.locator('[data-list-loading]').first()).toBeAttached()
    // Read while the lists are still held: once they're in, the test brand (store connected, first check not run yet)
    // rightly shows its checklist (Today redesign, build 1).
    expect(await page.evaluate(() => (window as unknown as { sawSetup: boolean }).sawSetup), "\"Let's get your Inhouse agent ready\" showed while the lists were read").toBe(false)
  } finally { releases.forEach(r => r()) }
  await expect(page.locator('[data-list-loading]')).toHaveCount(0)
})

test('Today keeps one composer docked at its foot while its lists are read, and settling keeps the composer, its text and its focus', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const releases = await Promise.all([hold(page, '**/api/tools'), holdToday(page), hold(page, '**/api/routines*')])
  await open(page, 'admin', '#/today')
  const box = page.getByRole('textbox', { name: 'Ask Inhouse' })
  const docked = page.locator('[data-today-frame] > [data-bottom-dock] [data-composer]')
  try {
    await expect(page.locator('[data-list-loading]').first()).toBeAttached()
    await expect(docked).toBeVisible()
    await box.fill('half a question')
    await page.evaluate(() => { (window as unknown as { composerEl: Element | null }).composerEl = document.querySelector('[data-composer]') })
  } finally { releases.forEach(r => r()) }
  // The empty Today answers no cards: it settles on a scene, with the composer where it was.
  await expect(page.locator('[data-today-scene]')).toBeVisible()
  await expect(docked).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { composerEl: Element | null }).composerEl === document.querySelector('[data-composer]')), 'the same composer').toBe(true)
  await expect(box).toBeFocused()
  await expect(box).toHaveValue('half a question')
})

test('a failed skills read says so with Retry, never "No skills in this list", and Retry loads the list', async ({ page, context }) => {
  await signInAs(context, 'admin')
  let fail = true
  await page.route('**/api/skills', route => (fail && route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { error: { code: 'unavailable' } } }) : route.fallback()))
  await open(page, 'admin', '#/skills')
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load your skills." })
  await expect(alert).toBeVisible()
  await expect(page.getByText('No skills in this list.')).toHaveCount(0)
  fail = false
  await alert.getByRole('button', { name: 'Retry' }).click()
  await expect(alert).toHaveCount(0)
  await expect(page.locator('[data-list-loading]')).toHaveCount(0)
})

test('opening a stored chat shows a quiet loading state until its history is in', async ({ page, context, request }) => {
  const chatId = await createChat(request, actor('memberA'), undefined, 'Loading state')
  await signInAs(context, 'dana')
  const release = await hold(page, `**/api/chats/${chatId}`)
  await open(page, 'dana', `#/chats/${chatId}`)
  try {
    await expect(page.locator('[data-chat-loading]')).toBeVisible()
  } finally { release() }
  await expect(page.locator('[data-chat-loading]')).toHaveCount(0)
})
