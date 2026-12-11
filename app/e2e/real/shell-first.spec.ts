// A reload in a browser that was signed in (src/shell/start-screen.ts `wasSignedIn`) paints the shell's frame while the
// first read (`/api/me`) is in flight: the sidebar with skeleton rows where the tasks will be, the top bar's title
// skeleton and, for a chat's address, the thread's skeleton, in place of the full-screen loading screen. The test holds
// `/api/me` through the reload and reads every frame the reloaded document paints (e2e/support/frames.ts, from the
// document's first script). It would fail if, on that reload:
//  - the first frame that shows anything isn't the shell's frame with its skeletons (the sidebar, its six skeleton rows,
//    the title skeleton, the thread's skeleton);
//  - the full-screen loading screen (or a page skeleton) shows in any frame, or the new-task hero;
//  - the states go back (blank, then the thread's skeleton, then rows);
//  - the frame lets anything be done before the app knows who is signed in (it isn't inert);
//  - the frame shows a task's title or rows before the member is known (the saved session may be another member's);
//  - the app doesn't take over once `/api/me` answers (the name in the account row, the chat's words).
// The wrong-hint cases (signed out, not on the team, a load error) are e2e/real/start-errors.spec.ts.
import type { Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, people, signInAs } from '../support/clients/real.js'
import { framesWhere, sampleFramesFromLoad, stateOf, stateRuns, statesForward } from '../support/frames.js'
import type { FrameSample } from '../support/frames.js'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const TURN = 't_ShellFirstAAAAAAAAAAAA'
const RUN = 'r_ShellFirstAAAAAAAAAAAA'
const WORDS = 'words that only the shell-first test put in the chat'
/** Frames read while `/api/me` is held: long enough that a state between them can't hide. */
const HELD_FRAMES = 30
/** The shell's frame, counted in each frame beside the sampler's own states. */
const COUNT = {
  sidebar: '#sidebar',
  rowSkeletons: '#sidebar [data-chat-skeleton]',
  chatRows: '#sidebar [data-chat-row]',
  titleSkeleton: '[data-topbar-title][data-naming]',
  inert: '[inert][aria-busy]',
  loadingScreen: '[data-app-loading]',
}
const n = (f: FrameSample, k: keyof typeof COUNT) => f.counts?.[k] ?? 0
/** The shell's frame with every skeleton, and nothing of a task's: what each frame shows while the member isn't known. */
const isShellFrame = (f: FrameSample) => n(f, 'sidebar') === 1 && n(f, 'rowSkeletons') === 6 && n(f, 'titleSkeleton') === 1
  && f.threadSkeleton && n(f, 'chatRows') === 0 && n(f, 'inert') === 1 && !f.shell && !f.hero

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

  const sampler = await sampleFramesFromLoad(page, { count: COUNT })
  const release = await holdMe(page)
  try {
    await page.reload()
    await sampler.more(HELD_FRAMES)
    // Nothing in the frame acts: a click on New task opens no new task.
    await page.locator('#sidebar [data-new-chat]').click({ force: true })
    expect(new URL(page.url()).hash).toBe(`#/chats/${id}`)
    await sampler.phase('released')
  } finally {
    release()
  }
  // The app takes over: the account row names dana, the chat's words show, the frame is no longer inert.
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: `${people.dana.name}, account and settings` })).toBeVisible()
  await expect(page.getByText(WORDS)).toBeVisible()
  await expect(page.locator('[aria-busy][inert]')).toHaveCount(0)
  await sampler.more(10)
  const { frames } = await sampler.stop()

  const first = frames.findIndex(f => stateOf(f) !== 'blank' || n(f, 'sidebar') > 0)
  expect(first, 'a frame painted the app').toBeGreaterThanOrEqual(0)
  expect(isShellFrame(frames[first]!), `the first painted frame is the shell's frame with its skeletons: ${JSON.stringify(frames[first])}`).toBe(true)
  const held = frames.slice(first).filter(f => f.phase !== 'released')
  expect(held.length, 'frames read while /api/me was held').toBeGreaterThan(HELD_FRAMES / 2)
  expect(held.filter(f => !isShellFrame(f)), 'frames other than the shell\'s frame while /api/me was held').toEqual([])
  expect(framesWhere(frames, f => n(f, 'loadingScreen') > 0 || f.shell), 'frames with the loading screen or a page skeleton').toEqual([])
  expect(framesWhere(frames, f => f.hero), 'frames with the new-task hero').toEqual([])
  expect(statesForward(frames, ['blank', 'skeleton', 'rows']), `states: ${stateRuns(frames).join(' > ')}`).toEqual([])
})

test('a page other than a chat shows the shell\'s frame with the page skeleton, then the page', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-data')
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  const sampler = await sampleFramesFromLoad(page, { count: COUNT })
  const release = await holdMe(page)
  try {
    await page.reload()
    await expect(page.locator('[inert][aria-busy] #sidebar')).toBeVisible()
    await expect(page.locator('[data-page-loading]')).toBeVisible()
    await expect(page.locator('[data-chat-loading]')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Data and privacy', exact: true })).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy', exact: true })).toBeVisible()
  const { frames } = await sampler.stop()
  expect(framesWhere(frames, f => n(f, 'loadingScreen') > 0), 'frames with the full-screen loading screen').toEqual([])
})
