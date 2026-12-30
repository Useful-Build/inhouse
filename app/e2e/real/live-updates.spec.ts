// Live updates in the browser, on the test build: what one tab, another device or the agent changes shows on an open
// page with no reload. Every test marks its pages when they have loaded and checks the mark at the end: a page that got
// its new rows by loading again (a reload, a navigation) fails. Each change is made only once the page has its first
// read and an open socket, so it can only arrive by a notice. The two tests that run a turn need a container
// (`needsContainer()`), so they run on the per-PR deployment.
// It would fail if:
//  - a limit an Admin switches in one tab stays as it was in their other tab (the page keeps its own copy of the list,
//    read once), or the audit log open elsewhere doesn't gain the change's line;
//  - a chat the person starts on another device doesn't join their open sidebar;
//  - a routine the agent makes in a chat doesn't appear on an open Routines page;
//  - an answer given after the asking run has ended starts a turn the open chat never shows;
//  - a new chat keeps its first message as its title after the agent names it, in the top bar or the sidebar.
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { QUESTION_ASKED, QUESTION_REPLY } from '../../test/scripted-model/scenarios/questions.ts'
import { CHAT_TITLE, CHAT_TITLE_ANSWER, ROUTINE_CREATE_INPUT } from '../../test/scripted-model/scenarios.ts'
import { createChat, needsContainer, send } from '../api/chat-kit.ts'
import { hook, hubCall } from '../api/fakes-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const main = (page: Page) => page.getByRole('main')

/** Marks the page as loaded now; `sameLoad` is false after any reload or navigation away. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { liveMark?: true }).liveMark = true })
const sameLoad = (page: Page) => page.evaluate(() => (window as unknown as { liveMark?: true }).liveMark === true)

/**
 * Has each page of the context say when its chat socket opens (`listening`). A change made before that is told to no
 * one in the tab, and the page's first reads may or may not hold it: a test that changed something at once would pass
 * or fail by timing, and could pass with no live notice at all. So each test waits for the page's first read and for
 * its socket, and only then changes something, and checks that the notice of the change was sent to the tab (`told`).
 */
const watchSocket = (context: BrowserContext) => context.addInitScript(() => {
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      // The socket's own story, for a failure's report (`witness`): opens, closes, and each message either way.
      const log = (kind: string, data = '') => { ((window as unknown as { liveLog?: string[] }).liveLog ??= []).push(`${Math.round(performance.now())}ms ${kind} ${data.slice(0, 240)}`) }
      this.addEventListener('open', () => { (window as unknown as { liveOpen?: true }).liveOpen = true; log('open') })
      this.addEventListener('close', e => { log('close', String(e.code)) })
      this.addEventListener('message', (e: MessageEvent) => { log('in', typeof e.data === 'string' ? e.data : '(binary)') })
      const send = this.send.bind(this)
      this.send = (data: Parameters<WebSocket['send']>[0]) => { log('out', typeof data === 'string' ? data : '(binary)'); send(data) }
      // Every notice the tab is sent, in order: each list a `changed` names, and `run.started` by its type.
      this.addEventListener('message', (e: MessageEvent) => {
        if (typeof e.data !== 'string' || !e.data.startsWith('{')) return
        const m = JSON.parse(e.data) as { type?: string; lists?: string[] }
        const w = window as unknown as { liveTold?: string[] }
        if (m.type === 'changed') (w.liveTold ??= []).push(...(m.lists ?? []))
        else if (m.type === 'run.started') (w.liveTold ??= []).push('run.started')
      })
    }
  }
})
const listening = (page: Page) => page.waitForFunction(() => (window as unknown as { liveOpen?: true }).liveOpen === true)
/** How many notices the tab has been sent so far: a later `told` counts only what comes after. */
const toldSoFar = (page: Page) => page.evaluate(() => (window as unknown as { liveTold?: string[] }).liveTold?.length ?? 0)
/**
 * The server sent this tab the notice (a list's name, or `run.started`) after the first `from` ones. Without it a
 * test could pass on rows a catch-up read brought in (the window's focus, a socket that opened again), with no notice sent.
 */
const told = (page: Page, name: string, from = 0, timeout = 30_000) => expect.poll(
  () => page.evaluate(([n, f]) => ((window as unknown as { liveTold?: string[] }).liveTold ?? []).slice(f as number).includes(n as string), [name, from] as const),
  { timeout, message: `a "${name}" notice on the tab's socket` },
).toBe(true)

/**
 * Runs a step that waits on the page; if it fails, its error gains what tells "the agent never did it" from "the page
 * missed it": the tab's socket story (opens, closes, every message both ways), what the page warned about, and the
 * server's own answers about the chat (its stored messages, the active runs, the open questions). Test data only.
 */
async function witness<T>(page: Page, request: APIRequestContext, chat: string, warned: string[], step: () => Promise<T>): Promise<T> {
  try { return await step() } catch (e) {
    const read = async (path: string) => { const r = await call(request, dana, 'GET', path); return { status: r.status, body: r.text.slice(0, 2500) } }
    const report = {
      socket: await page.evaluate(() => ({ now: `${Math.round(performance.now())}ms`, log: (window as unknown as { liveLog?: string[] }).liveLog ?? [] })).catch((x: unknown) => String(x)),
      warned,
      thread: await main(page).innerText().then(t => t.slice(0, 1500), (x: unknown) => String(x)),
      chat: await read(`/api/chats/${chat}`),
      runs: await read('/api/runs/active'),
      questions: await read('/api/questions'),
    }
    if (e instanceof Error) e.message += `\n\nWhat the tab and the server saw:\n${JSON.stringify(report, null, 1)}`
    throw e
  }
}

test.describe('a change made in another tab', () => {
  const OP = 'shopify.draft_order.create'
  const TITLE = 'Create draft orders'
  const off = async (request: Parameters<typeof hook>[0]) => { expect((await hook(request, { op: 'ceiling', operation: OP, enabled: false, perDayMax: 50 })).status).toBe(200) }
  // Until its first read Shopify isn't connected, and each action says so in place of its level.
  test.beforeAll(async ({ request }) => {
    expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  })
  test.beforeEach(async ({ request }) => { await off(request) })
  test.afterEach(async ({ request }) => { await off(request) })

  test("a limit an Admin switches on shows in their other tab, and the audit log open there gains the change's line", async ({ page, context, request }) => {
    // A daily limit no earlier line of the log names: other specs switch this limit too, and their lines are in the log
    // this page loads with. This test's own two lines are told from them by the number, so the counts below are exact.
    const perDay = 1000 + Math.floor(Math.random() * 9000)
    expect((await hook(request, { op: 'ceiling', operation: OP, enabled: false, perDayMax: perDay })).status).toBe(200)
    await watchSocket(context)
    await signInAs(context, 'admin')
    const other = await context.newPage()
    await Promise.all([open(page, 'admin', '#/settings/team-ceiling'), open(other, 'admin', '#/settings/team-ceiling')])
    const levelOf = (p: Page, name: 'Ask first' | 'Block') =>
      main(p).getByRole('radiogroup', { name: `Permission for ${TITLE}`, exact: true }).getByRole('radio', { name, exact: true })
    await expect(levelOf(page, 'Block')).toBeChecked()
    await expect(levelOf(other, 'Block')).toBeChecked()
    await listening(other)
    await mark(other)

    await levelOf(page, 'Ask first').click()
    await expect(levelOf(page, 'Ask first')).toBeChecked()
    await expect(levelOf(other, 'Ask first')).toBeChecked()
    await told(other, 'permissions')

    // The other tab moves to the change history (a hash route: the same load), which reads the line of the switch above as it
    // opens (the log it loaded with is older than the switch).
    await other.evaluate(() => { location.hash = '#/settings/team-audit' })
    await expect(other.getByRole('heading', { level: 1, name: 'Change history', exact: true })).toBeVisible()
    const lines = main(other).getByText(`up to ${perDay.toLocaleString('en-US')} a day`)
    await expect(lines).toHaveCount(1)
    // Blocking it asks first; the line of that change ("was on, up to ... a day") joins the open log.
    await levelOf(page, 'Block').click()
    const ask = `Block "${TITLE}"?`
    await page.getByRole('dialog', { name: ask }).or(page.getByRole('alertdialog', { name: ask })).getByRole('button', { name: 'Block', exact: true }).click()
    await expect(levelOf(page, 'Block')).toBeChecked()
    await expect(lines).toHaveCount(2)
    expect(await sameLoad(other)).toBe(true)
    await other.close()
  })
})

test('a chat the person starts on another device joins their open sidebar', async ({ page, context, request }) => {
  await watchSocket(context)
  await signInAs(context, 'dana')
  // A chat from before the page opens: once the sidebar shows it, its first read is in, so the next chat can only
  // arrive by a notice.
  const earlier = `Live ${crypto.randomUUID().slice(0, 8)}`
  const ids = [await createChat(request, dana, undefined, earlier)]
  try {
    await open(page, 'dana', '#/today')
    const recent = page.getByRole('group', { name: 'Recent tasks' })
    await expect(recent.getByText(earlier, { exact: true })).toBeVisible()
    await listening(page)
    await mark(page)
    const title = `Live ${crypto.randomUUID().slice(0, 8)}`
    ids.push(await createChat(request, dana, undefined, title))
    await expect(recent.getByText(title, { exact: true })).toBeVisible()
    await told(page, 'chat')
    expect(await sameLoad(page)).toBe(true)
    // Deleted there, it leaves here too.
    expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: [ids.pop()!] } })).status).toBe(200)
    await expect(recent.getByText(title, { exact: true })).toHaveCount(0)
  } finally {
    expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids } })).status).toBe(200)
  }
})

test('a routine the agent makes in a chat appears on an open Routines page', { tag: '@remote' }, async ({ page, context, request }) => {
  needsContainer()
  test.setTimeout(300_000)
  await watchSocket(context)
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/routines')
  await expect(page.getByRole('heading', { level: 1, name: 'Routines', exact: true })).toBeVisible()
  const rows = main(page).locator('[data-routine-open]').filter({ hasText: ROUTINE_CREATE_INPUT.name })
  const listed = async () => ((await call(request, dana, 'GET', '/api/routines')).json.routines as { id: string; name: string }[]).filter(r => r.name === ROUTINE_CREATE_INPUT.name).map(r => r.id)
  const had = await listed()
  await expect(rows).toHaveCount(had.length)
  await listening(page)
  await mark(page)

  const chat = await createChat(request, dana)
  await send(request, dana, chat, 'scenario:routine-create please set up a daily stock check')
  try {
    await expect(rows).toHaveCount(had.length + 1, { timeout: 180_000 })
    await told(page, 'routines')
    expect(await sameLoad(page)).toBe(true)
  } finally {
    const now = (await call(request, dana, 'GET', '/api/routines')).json.routines as { id: string; name: string; rev: number }[]
    for (const r of now.filter(x => x.name === ROUTINE_CREATE_INPUT.name && !had.includes(x.id))) {
      expect((await call(request, dana, 'POST', `/api/routines/${r.id}/delete`, { json: { ifRev: r.rev } })).status).toBe(200)
    }
  }
})

test("an answer given after the asking run ended starts a turn the open chat shows as it's written", { tag: '@remote' }, async ({ page, context, request }) => {
  needsContainer()
  test.setTimeout(420_000)
  const title = `Live ${crypto.randomUUID().slice(0, 8)}`
  const chat = await createChat(request, dana, undefined, title)
  await watchSocket(context)
  const warned: string[] = []
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warned.push(m.text().slice(0, 300)) })
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chat}`)
  // The chat is in the page's list and the socket is open: the run below is told to the page, not found by its first reads.
  await expect(page.getByRole('group', { name: 'Recent tasks' }).getByText(title, { exact: true })).toBeVisible()
  await listening(page)
  await mark(page)
  // Asked from another device: the open chat follows the run it started, and shows the question.
  await send(request, dana, chat, 'scenario:question Should we restock?')
  await witness(page, request, chat, warned, () => expect(main(page).getByText(QUESTION_ASKED.question).first()).toBeVisible({ timeout: 180_000 }))
  // The asking turn parks on the question and its run ends: nothing of this chat is live any more.
  await expect.poll(async () => {
    const r = await call(request, dana, 'GET', '/api/runs/active')
    expect(r.status, r.text).toBe(200)
    return (r.json.runs as { chatId: string; live: boolean }[]).some(x => x.chatId === chat && x.live)
  }, { timeout: 180_000, message: 'the asking run to end' }).toBe(false)
  const open_ = ((await call(request, dana, 'GET', '/api/questions')).json.items as { id: string; chatId: string }[]).find(q => q.chatId === chat)
  expect(open_, 'the open question of the chat').toBeDefined()
  // Answered on that other device: the resume turn is a new run, started by the server.
  const before = await toldSoFar(page)
  const answered = await call(request, dana, 'POST', `/api/questions/${open_!.id}/answer`, { json: { choice: QUESTION_ASKED.options[1] } })
  expect(answered.status, answered.text).toBe(200)
  await witness(page, request, chat, warned, () => expect(main(page).getByText(QUESTION_REPLY, { exact: false }).first()).toBeVisible({ timeout: 180_000 }))
  // The resume turn reached the tab as a run the server started, not as rows a later read found.
  await told(page, 'run.started', before)
  expect(await sameLoad(page)).toBe(true)
})

test("a new chat's first message gives way to the short title the agent names it, in the open top bar and sidebar", { tag: '@remote' }, async ({ page, context, request }) => {
  needsContainer()
  test.setTimeout(300_000)
  // The placeholder is the first message, as the app sends it when the chat starts.
  const question = `scenario:chat-title What sold best last week, by channel? ${crypto.randomUUID().slice(0, 8)}`
  const chat = await createChat(request, dana, undefined, question)
  await watchSocket(context)
  const warned: string[] = []
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warned.push(m.text().slice(0, 300)) })
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chat}`)
  const recent = page.getByRole('group', { name: 'Recent tasks' })
  const top = page.getByRole('banner').locator('[data-topbar-title]')
  await expect(recent.getByText(question, { exact: true })).toBeVisible()
  await expect(top).toHaveText(question)
  await listening(page)
  await mark(page)
  const before = await toldSoFar(page)
  await send(request, dana, chat, question)
  await witness(page, request, chat, warned, () => expect(main(page).getByText(CHAT_TITLE_ANSWER).first()).toBeVisible({ timeout: 180_000 }))
  await witness(page, request, chat, warned, () => expect(top).toHaveText(CHAT_TITLE, { timeout: 60_000 }))
  await expect(recent.getByText(CHAT_TITLE, { exact: true })).toBeVisible()
  await expect(recent.getByText(question, { exact: true })).toHaveCount(0)
  await told(page, 'chat', before)
  expect(await sameLoad(page)).toBe(true)
  // A later message never names it again, and a name the person gives is never replaced (the server's tests cover both).
  const stored = await call(request, dana, 'GET', '/api/chats?limit=50')
  expect(stored.status, stored.text).toBe(200)
  expect((stored.json.items as { id: string; title: string; customTitle: string | null }[]).find(c => c.id === chat)).toMatchObject({ title: CHAT_TITLE, customTitle: null })
  expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: [chat] } })).status).toBe(200)
})
