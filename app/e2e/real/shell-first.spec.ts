// A reload in a browser that was signed in (src/shell/start-screen.ts `wasSignedIn`) paints the shell's frame while the
// first read (`/api/me`) is in flight: the sidebar with skeleton rows where the tasks will be, the top bar's title
// skeleton and, for a chat's address, the thread's skeleton, in place of the full-screen loading screen. The test holds
// `/api/me` through the reload and reads every frame the reloaded document paints (an init script: a frame, then the task
// after it, as the app's `painted` marks read them). It would fail if, on that reload:
//  - the first frame that shows anything isn't the shell's frame with its skeletons (the sidebar, its skeleton rows, the
//    title skeleton, the thread's skeleton);
//  - the full-screen loading screen shows in any frame;
//  - the frame lets anything be done before the app knows who is signed in (it isn't inert);
//  - the frame shows a task's title or rows before the member is known (the saved session may be another member's);
//  - the app doesn't take over once `/api/me` answers (the name in the account row, the chat's words).
// The wrong-hint cases (signed out, not on the team, a load error) are e2e/real/start-errors.spec.ts.
import type { Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, people, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const TURN = 't_ShellFirstAAAAAAAAAAAA'
const RUN = 'r_ShellFirstAAAAAAAAAAAA'
const WORDS = 'words that only the shell-first test put in the chat'
/** Frames read while `/api/me` is held: long enough that a state between them can't hide. */
const HELD_FRAMES = 30

interface Frame {
  /** Anything of the app shows (the root has a box with a size): a frame before it is the browser's blank page. */
  painted: boolean
  loading: boolean
  sidebar: boolean
  rowSkeletons: number
  titleSkeleton: boolean
  threadSkeleton: boolean
  /** Rows of the sidebar's Recent tasks (a task's title). */
  chatRows: number
  inert: boolean
}

/** Reads every frame of every document the page loads from now on, into `window.__shellFrames`. */
async function sampleFrames(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return
    const frames: unknown[] = []
    ;(window as unknown as { __shellFrames: unknown[] }).__shellFrames = frames
    const seen = (el: Element | null) => !!el && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().height > 0
    const count = (q: string) => [...document.querySelectorAll(q)].filter(seen).length
    const read = () => {
      const root = document.getElementById('root')
      frames.push({
        painted: !!root && [...root.children].some(seen),
        loading: count('[data-app-loading]') > 0,
        sidebar: seen(document.getElementById('sidebar')),
        rowSkeletons: count('#sidebar [data-chat-skeleton]'),
        titleSkeleton: count('[data-topbar-title][data-naming]') > 0,
        threadSkeleton: count('[data-chat-loading]') > 0,
        chatRows: count('#sidebar [data-chat-row]'),
        inert: !!root?.querySelector('[inert][aria-busy]'),
      })
    }
    const after = new MessageChannel()
    after.port1.onmessage = () => { read(); requestAnimationFrame(tick) }
    const tick = () => after.port2.postMessage(null)
    requestAnimationFrame(tick)
  })
}
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __shellFrames: Frame[] }).__shellFrames)

/** A chat of dana's, with route 24 answered by the test: one question of ours, so the chat's words show once the app is in. */
async function chatWithWords(page: Page, request: Parameters<typeof createChat>[0]): Promise<string> {
  const id = await createChat(request, dana, undefined, `Shell first ${Date.now().toString(36)}`)
  const real = await call(request, dana, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  const at = { iso: new Date(1_800_000_000_000).toISOString(), ms: 1_800_000_000_000 }
  const body = { ...real.json, messages: [{ id: `${TURN}.u`, role: 'user', text: WORDS, turnId: TURN, runId: RUN, pos: 0, at }] }
  await page.route(`**/api/chats/${id}`, route => (route.request().method() === 'GET' ? route.fulfill({ json: body }) : route.fallback()))
  return id
}

/** Holds every `/api/me` from now on until the returned function is called. */
async function holdMe(page: Page): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await route.continue() })
  return release
}

test('a reload of a chat\'s address in a browser that was signed in paints the shell\'s frame first, never the loading screen', async ({ page, context, request }) => {
  await signInAs(context, 'dana')
  const id = await chatWithWords(page, request)
  // The first load: the app shows for dana, which leaves the hint in this browser.
  await open(page, 'dana', `#/chats/${id}`)
  await expect(page.getByText(WORDS)).toBeVisible()

  await sampleFrames(page)
  const release = await holdMe(page)
  try {
    await page.reload()
    await expect.poll(async () => (await framesOf(page)).length, { message: 'frames read while /api/me is held' }).toBeGreaterThan(HELD_FRAMES)
    const held = await framesOf(page)
    const first = held.findIndex(f => f.painted)
    expect(first, 'a frame painted the app while /api/me was held').toBeGreaterThanOrEqual(0)
    expect(held[first], 'the first painted frame is the shell\'s frame with its skeletons').toMatchObject({
      loading: false, sidebar: true, rowSkeletons: 6, titleSkeleton: true, threadSkeleton: true, chatRows: 0, inert: true,
    })
    // Every frame from the first one painted holds the same frame: nothing else shows while the member isn't known.
    const other = held.slice(first).filter(f => f.loading || !f.sidebar || !f.threadSkeleton || !f.titleSkeleton || f.rowSkeletons !== 6 || f.chatRows > 0 || !f.inert)
    expect(other, 'frames other than the shell\'s frame while /api/me was held').toEqual([])
    // Nothing in it acts: a click on New task opens no new task.
    await page.locator('#sidebar [data-new-chat]').click({ force: true })
    expect(new URL(page.url()).hash).toBe(`#/chats/${id}`)
  } finally {
    release()
  }
  // The app takes over: the account row names dana, the chat's words show, the frame is no longer inert.
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: `${people.dana.name}, account and settings` })).toBeVisible()
  await expect(page.getByText(WORDS)).toBeVisible()
  await expect(page.locator('[aria-busy][inert]')).toHaveCount(0)
  const all = await framesOf(page)
  expect(all.filter(f => f.loading), 'frames with the full-screen loading screen').toEqual([])
})

test('a page other than a chat shows the shell\'s frame with the page skeleton, then the page', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-data')
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  await sampleFrames(page)
  const release = await holdMe(page)
  try {
    await page.reload()
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect(page.locator('[data-page-loading]')).toBeVisible()
    await expect(page.locator('[data-chat-loading]')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Data and privacy', exact: true })).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  expect((await framesOf(page)).filter(f => f.loading), 'frames with the full-screen loading screen').toEqual([])
})
