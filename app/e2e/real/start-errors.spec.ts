// The first read (`/api/me`) failing: a sign-in the Worker refuses (401) is the signed-out screen with "Sign in again",
// and a server error is the load error whose Retry brings the app back without a reload. None is the neutral loading screen (NotConnected), which shows only while the first read is in flight.
// A browser that was signed in (the hint, src/shell/start-screen.ts) shows the shell's frame while the first read is in
// flight instead (e2e/real/shell-first.spec.ts); when the hint is wrong the frame gives way to the same screens, and a
// screen that says the person is out removes the hint.
import type { Page, Route } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, people, signInAs } from '../support/clients/real.js'
import { signIn } from '../support/test-build/index.js'
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { storeSignedInHint, storedSignedInHint } from '../support/clients/signed-in-hint.js'

// The loading screen (src/shell/NotConnected.tsx): a status "Loading…" and an sr-only h1 "Loading Inhouse". A failure or a
// final screen replaces it, so none of these may show beside one.
const loadingScreen = (page: Page) => page.getByRole('status').filter({ hasText: 'Loading…' })
const loadingHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Loading Inhouse', exact: true })

test('the first read in flight shows the neutral loading screen, then the app', async ({ page, context }) => {
  await signInAs(context, 'admin')
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  await open(page, 'admin', '#/settings/team-data')
  // A failed assertion must not leave /api/me held for the rest of the run: release in a finally.
  try {
    await expect(loadingScreen(page)).toBeVisible()
    await expect(loadingHeading(page)).toBeAttached()
    await expect(page.getByRole('heading', { name: 'Data and privacy', exact: true })).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  await expect(loadingScreen(page)).toHaveCount(0)
  await expect(loadingHeading(page)).toHaveCount(0)
})

test('a link followed while the loading screen shows opens that page, not the first one', async ({ page, context }) => {
  // Issue #461: the shell's hash listener mounts with the app, after the first read; a hash change before that was lost,
  // and the app opened the first link's page under the second link's address.
  await signInAs(context, 'admin')
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  await open(page, 'admin', '#/today')
  try {
    await expect(loadingHeading(page)).toBeAttached()
    await open(page, 'admin', '#/approvals')
    await expect(loadingHeading(page)).toBeAttached()
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/approvals')
  // Back goes to the first link's page: the late read added no entry of its own.
  await page.goBack()
  // Today's greeting: "Good morning, ..." or, while the test brand's first check hasn't run, "Welcome, ...".
  await expect(page.getByRole('heading', { level: 1, name: /^(Good \w+|Welcome), / })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/today')
})

test('a valid link followed while the loading screen shows, after a stale start link, opens that page, not the fallback', async ({ page, context }) => {
  // The first link names a chat that doesn't exist (its read leaves at once and answers 404): the app's tidying of an
  // unknown link must judge only that link, never the newer one the person followed while the app was still loading.
  await signInAs(context, 'admin')
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  await open(page, 'admin', '#/chats/00000000-0000-4000-8000-000000000000')
  try {
    await expect(loadingHeading(page)).toBeAttached()
    await open(page, 'admin', '#/approvals')
    await expect(loadingHeading(page)).toBeAttached()
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/approvals')
  await expect(page.getByText("That task isn't available.", { exact: false })).toHaveCount(0)
})

test('a link to a chat deleted since says the task isn\'t available and opens another chat, never showing its rows', async ({ page, context, request }) => {
  // Route 24 still answers for a deleted chat (200, the chat marked deleted): the app must judge it gone, as it does a 404.
  // The test answers that read with a message of its own beside the real chat, so rows shown from it would be seen.
  const dana = actor('memberA')
  const id = await createChat(request, dana, undefined, `Deleted ${Date.now().toString(36)}`)
  expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: [id] } })).status).toBe(200)
  const real = await call(request, dana, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  expect((real.json as { chat: { deleted: boolean } }).chat.deleted).toBe(true)
  const words = 'words of a chat that was deleted'
  const at = { iso: new Date(1_800_000_000_000).toISOString(), ms: 1_800_000_000_000 }
  const message = { id: 't_AAAAAAAAAAAAAAAAAAAAAA.u', role: 'user', text: words, turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos: 0, at }
  await page.route(`**/api/chats/${id}`, route => route.fulfill({ json: { ...(real.json as object), messages: [message] } }))
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${id}`)
  await expect(page.getByText("That task isn't available.", { exact: false })).toBeVisible()
  await expect.poll(() => new URL(page.url()).hash).not.toBe(`#/chats/${id}`)
  await expect(page.getByText(words)).toHaveCount(0)
})

test('a token for another app (wrong audience) shows that the sign-in ended, and Sign in again reloads the page', async ({ page, context }) => {
  // Another Access application's token on the app: the Worker answers 401, as it does when the Access session has expired.
  await context.setExtraHTTPHeaders(await signIn(people.admin.subject, '0f'.repeat(32)))
  await open(page, 'admin')
  await expect(page.getByRole('heading', { level: 1, name: 'Your sign-in ended', exact: true })).toBeVisible()
  await expect(loadingScreen(page)).toHaveCount(0)
  await expect(loadingHeading(page)).toHaveCount(0)
  const again = page.getByRole('button', { name: 'Sign in again', exact: true })
  await Promise.all([page.waitForEvent('load'), again.click()])
  await expect(page.getByRole('heading', { level: 1, name: 'Your sign-in ended', exact: true })).toBeVisible()
})

test('a 503 on the first read shows the load error, and Retry lands in the app', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await page.route('**/api/me', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable' } }) }))
  await open(page, 'admin', '#/settings/team-data')
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load Inhouse." })
  await expect(alert).toBeVisible()
  await expect(loadingScreen(page)).toHaveCount(0)
  await expect(loadingHeading(page)).toHaveCount(0)
  // The read Retry makes is held until the checks below have run: while it is under way the load error stays, with
  // Retry disabled, and the loading screen never shows.
  await page.unroute('**/api/me')
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  const loads: string[] = []
  page.on('load', () => loads.push(page.url()))
  const retry = alert.getByRole('button', { name: 'Retry', exact: true })
  await Promise.all([page.waitForRequest(r => new URL(r.url()).pathname === '/api/me'), retry.click()])
  await expect(retry).toBeDisabled()
  await expect(alert).toBeVisible()
  await expect(loadingScreen(page)).toHaveCount(0)
  await expect(loadingHeading(page)).toHaveCount(0)
  release()
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  expect(loads).toEqual([])
})

test('a valid link followed while the loading screen shows, after a start link to a settings tab that doesn\'t exist, opens that page, not the fallback', async ({ page, context }) => {
  // The first link names a settings tab that doesn't exist, which the app tidies the moment it mounts: that tidying must
  // judge only that link, never the newer one the person followed while the app was still loading.
  await signInAs(context, 'admin')
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  await open(page, 'admin', '#/settings/no-such-tab')
  try {
    await expect(loadingHeading(page)).toBeAttached()
    await open(page, 'admin', '#/approvals')
    await expect(loadingHeading(page)).toBeAttached()
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/approvals')
  await expect(page.getByText("That page doesn't exist.")).toHaveCount(0)
})

/** The shell's frame: the sidebar, inert and busy, in place of the loading screen. */
const shellFrame = (page: Page) => page.locator('[inert][aria-busy] #sidebar')

/**
 * Leaves the hint in this browser as a signed-in visit would, then reloads with `/api/me` held: the returned function lets
 * it through (`answer`: the server's own answer, or the test's).
 */
async function hintedAndHeld(page: Page, hash: string, answer: (route: Route) => Promise<void> = route => route.fallback()): Promise<() => void> {
  await open(page, 'admin', hash)
  // The first load's own start screen first: one that says the person is out removes the hint, so it must not come after.
  await expect(page.getByRole('heading', { level: 1 }).filter({ hasNotText: 'Loading Inhouse' }).first()).toBeVisible()
  await storeSignedInHint(page)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await answer(route) })
  await page.reload()
  return release
}

test('a browser that was signed in, whose sign-in ended: the shell\'s frame, then the signed-out screen, and the hint is gone', async ({ page, context }) => {
  await context.setExtraHTTPHeaders(await signIn(people.admin.subject, '0f'.repeat(32)))
  const release = await hintedAndHeld(page, '#/today')
  try {
    await expect(shellFrame(page)).toBeVisible()
    await expect(loadingScreen(page)).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Your sign-in ended', exact: true })).toBeVisible()
  await expect(page.locator('#sidebar')).toHaveCount(0)
  await expect.poll(() => storedSignedInHint(page), { message: 'the hint is removed' }).toBeNull()
  // The next load shows the plain loading screen, never a frame for someone who is out.
  await page.unroute('**/api/me')
  let releaseNext!: () => void
  const next = new Promise<void>(r => { releaseNext = r })
  await page.route('**/api/me', async route => { await next; await route.fallback() })
  await page.reload()
  try {
    await expect(loadingScreen(page)).toBeVisible()
    await expect(page.locator('#sidebar')).toHaveCount(0)
  } finally {
    releaseNext()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Your sign-in ended', exact: true })).toBeVisible()
})

test('a browser that was signed in, whose person isn\'t on the team: the shell\'s frame, then the not-on-team screen, and the hint is gone', async ({ page, context }) => {
  // An identity Access lets in that no member row has (never invited): the Worker answers 403 not invited.
  await context.setExtraHTTPHeaders(await signIn(`not-on-team-${Date.now().toString(36)}`))
  const release = await hintedAndHeld(page, '#/today')
  try {
    await expect(shellFrame(page)).toBeVisible()
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: "You're not on this team", exact: true })).toBeVisible()
  await expect(page.locator('#sidebar')).toHaveCount(0)
  await expect(loadingScreen(page)).toHaveCount(0)
  await expect.poll(() => storedSignedInHint(page), { message: 'the hint is removed' }).toBeNull()
})

test('a browser that was signed in, with a 503 on the first read: the shell\'s frame, then the load error, and Retry lands in the app', async ({ page, context }) => {
  await signInAs(context, 'admin')
  // The held read fails once let through: a server error, not a sign-in that ended.
  const release = await hintedAndHeld(page, '#/settings/team-data',
    route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable' } }) }))
  try {
    await expect(shellFrame(page)).toBeVisible()
  } finally {
    release()
  }
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load Inhouse." })
  await expect(alert).toBeVisible()
  await expect(page.locator('#sidebar')).toHaveCount(0)
  await expect(loadingScreen(page)).toHaveCount(0)
  // A load error says nothing about the sign-in: the hint stays.
  expect(await storedSignedInHint(page)).toBe('1')
  await page.unroute('**/api/me')
  await alert.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
})

test('a link followed while the shell\'s frame shows opens that page, not the first one', async ({ page, context }) => {
  await signInAs(context, 'admin')
  const release = await hintedAndHeld(page, '#/today')
  try {
    await expect(shellFrame(page)).toBeVisible()
    await open(page, 'admin', '#/approvals')
    await expect(shellFrame(page)).toBeVisible()
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/approvals')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: /^(Good \w+|Welcome), / })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#/today')
})
