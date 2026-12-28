// A lazy route's chunk failing to load (an old tab after a deploy, or only read ahead), a chunk read ahead on intent,
// and focus staying put on in-page hash changes (desktop).
// Production plan H3: P-2, A-10.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

const CHUNK = /\/assets\/Usage-[^/]*\.js(\?.*)?$/
const SETTINGS = /\/assets\/Settings-[^/]*\.js(\?.*)?$/
const CRASH = 'inhouse.e2e.crash-seen'

/** Seeds the demo once per tab, and records in sessionStorage (so it survives a reload) every moment the crash screen was in the DOM. */
async function start(page: Page, fx: Fx, hash: string) {
  await page.addInitScript(crashKey => {
    new MutationObserver(() => {
      if ([...document.querySelectorAll('h1, h2')].some(h => h.textContent === 'Something went wrong.')) sessionStorage.setItem(crashKey, '1')
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }, CRASH)
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}
const crashSeen = (page: Page) => page.evaluate(k => sessionStorage.getItem(k) === '1', CRASH)
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
/** Usage, from the account menu (it left the sidebar's nav). */
async function openUsage(page: Page) {
  await sidebar(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Usage', exact: true }).click()
}
const crashHeading = (page: Page) => page.getByRole('heading', { name: 'Something went wrong.' })

test('A lazy chunk that fails once reloads into the route, keeps the draft and never shows the crash screen', async ({ fx, page }) => {
  let loads = 0
  page.on('load', () => { loads++ })
  await start(page, fx, '#/today')
  const composer = page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ })
  await composer.fill('A question I had half typed')

  // The account row's press reads Settings ahead. Keep it pending until the reload cancels the request.
  const settings = page.waitForRequest(SETTINGS)
  await page.route(SETTINGS, () => {}, { times: 1 })
  let failed = 0
  await page.route(CHUNK, async route => {
    await settings
    if (failed === 0) { failed++; return route.abort() }
    return route.continue()
  })
  await openUsage(page)

  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
  expect(failed).toBe(1)
  expect(loads, 'the first load and one reload').toBe(2)
  await expect(crashHeading(page)).toHaveCount(0)
  expect(await crashSeen(page), 'the crash screen was never in the page').toBe(false)

  await sidebar(page).getByRole('button', { name: 'Today' }).click()
  await expect(composer).toHaveValue('A question I had half typed')
})

test("A page's chunk loads while the pointer rests on its nav item, so the first click shows no loading fallback", async ({ fx, page }) => {
  // Every moment the page's loading fallback is in the DOM, recorded from the start (a flash is too quick to catch by polling).
  await page.addInitScript(() => {
    new MutationObserver(() => { if (document.querySelector('[data-page-loading]')) sessionStorage.setItem('inhouse.e2e.fallback-seen', '1') })
      .observe(document, { childList: true, subtree: true })
  })
  // The scripts still on their way: a chunk is ready once it and the chunks it imports have all arrived.
  const pending = new Set<string>()
  page.on('request', r => { if (r.url().includes('/assets/')) pending.add(r.url()) })
  page.on('requestfinished', r => { pending.delete(r.url()) })
  page.on('requestfailed', r => { pending.delete(r.url()) })
  await start(page, fx, '#/today')
  // Library and Settings are left out of the idle prefetch (the big ones): only a pointer resting on the item asks for them.
  const library = sidebar(page).getByRole('button', { name: 'Library', exact: true })
  const account = sidebar(page).getByRole('button', { name: /account and settings/i })
  for (const [chunk, item] of [[/\/assets\/Library-[^/]*\.js(\?.*)?$/, library], [/\/assets\/Settings-[^/]*\.js(\?.*)?$/, account]] as const) {
    const asked = page.waitForRequest(r => chunk.test(r.url()))
    await item.hover()
    await asked
  }
  await expect.poll(() => pending.size).toBe(0)
  await library.click()
  await expect(page).toHaveTitle('Library · Inhouse')
  await expect(page.locator('main h1').first()).toBeVisible()
  await account.click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Your settings', exact: true }).click()
  await expect(page).toHaveURL(/#\/settings\//)
  await expect(page.locator('main h1').first()).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('inhouse.e2e.fallback-seen')), 'the loading fallback never showed').toBeNull()
})

// A stale tab's read-ahead: the pointer resting on a nav item asks for a chunk the deploy removed. That alone mustn't
// reload the tab (the person may be half way through a form); going to the page does, as any visit's failure does.
test('A chunk read ahead under a resting pointer that fails keeps the tab; going to the page reloads into it', async ({ fx, page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { preloadErrors: number }
    w.preloadErrors = 0
    window.addEventListener('vite:preloadError', () => { w.preloadErrors++ })
  })
  await start(page, fx, '#/today')
  let loads = 0
  page.on('load', () => { loads++ })
  // Only this document has it: a reload starts a new one without.
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true })
  // The Library's chunk is gone until the tab reloads (it isn't in the idle prefetch, so only the read-ahead asks for it).
  await page.route(/\/assets\/Library-[^/]*\.js(\?.*)?$/, route => (loads === 0 ? route.abort() : route.continue()))
  const library = sidebar(page).getByRole('button', { name: 'Library', exact: true })
  await library.hover()
  await expect.poll(() => page.evaluate(() => (window as unknown as { preloadErrors: number }).preloadErrors), 'the read-ahead failed').toBe(1)
  // Two frames later: a reload would have replaced this document by now.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept), 'the read-ahead kept the tab').toBe(true)
  expect(loads).toBe(0)
  await expect(crashHeading(page)).toHaveCount(0)

  await library.click()
  await expect(page.getByRole('list', { name: 'Files' })).toBeVisible()
  expect(loads, 'the visit reloaded the tab once').toBe(1)
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept), 'a new document').toBeUndefined()
  expect(await crashSeen(page), 'the crash screen was never in the page').toBe(false)
})

test('a failed Settings read-ahead leaves typed text in the Tools search form', async ({ fx, page }) => {
  await start(page, fx, '#/tools')
  const search = page.getByLabel('Search connectors')
  await search.fill('desk')
  await page.evaluate(() => {
    window.addEventListener('vite:preloadError', event => {
      document.body.dataset.failedAhead = event.defaultPrevented ? 'reloading' : 'kept'
    }, { once: true })
  })
  await page.route(SETTINGS, route => route.abort())
  await sidebar(page).getByRole('button', { name: /account and settings/i }).hover()
  await expect(page.locator('body')).toHaveAttribute('data-failed-ahead', 'kept')
  await expect(search).toHaveValue('desk')
})

test('A second chunk failure inside the guard window reaches the error screen instead of looping', async ({ fx, page }) => {
  await start(page, fx, '#/today')
  let loads = 0
  page.on('load', () => { loads++ })
  await page.route(CHUNK, route => route.abort())
  await openUsage(page)

  await expect(crashHeading(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible()
  // The first failure reloaded once (two loads in all); the second didn't reload again.
  expect(loads).toBe(1)
})

test('Offline, a chunk failure reaches the error screen and does not reload', async ({ fx, page }) => {
  await start(page, fx, '#/today')
  let loads = 0
  page.on('load', () => { loads++ })
  await page.context().setOffline(true)
  try {
    await openUsage(page)
    await expect(crashHeading(page)).toBeVisible()
    expect(loads, 'no extra page load').toBe(0)
  } finally {
    await page.context().setOffline(false)
  }
})

test('In-page hash changes leave focus where the person put it', async ({ fx, page }) => {
  await start(page, fx, '#/chats/all')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  const moved = () => page.evaluate(() => {
    const a = document.activeElement
    return !!a && (a.id === 'main' || (a.tagName === 'H1' && !!a.closest('main')))
  })

  // Opening a chat.
  const row = sidebar(page).locator('[data-chat-row]').first()
  await row.click()
  await expect(page).toHaveURL(/#\/chats\/(?!all)/)
  expect(await moved(), 'opening a chat moved focus to the page').toBe(false)

  // Switching a settings tab (opening Settings itself is a route change and does move focus).
  await sidebar(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Your settings', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible()
  const tab = page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Auto-approvals', exact: true })
  await tab.focus()
  await tab.click()
  await expect(page).toHaveURL(/#\/settings\/you-permissions/)
  await expect(tab).toBeFocused()

  // Opening a Library file.
  await sidebar(page).getByRole('button', { name: 'Library' }).click()
  await expect(page.getByRole('list', { name: 'Files' })).toBeVisible()
  await page.getByRole('list', { name: 'Files' }).getByRole('listitem').first().click()
  await expect(page).toHaveURL(/#\/library\/./)
  expect(await moved(), 'opening a file moved focus to the page').toBe(false)
})
