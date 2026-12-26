// The Library and an earlier month's spending are read when their page asks for them, counted in the browser against the
// real server. It would fail if:
//  - the app started on another page reads the Library, or an earlier month of spending, anyway;
//  - opening the Library reads its list twice: the read starts as the page opens, so on a slow line it can end before the
//    page's own code has arrived, and that code must not read it all again;
//  - a later visit reads nothing (its list goes stale), or reads twice;
//  - a month picked, left and picked again before its answer is in is asked for twice.
// A focus and a `changed` notice read lists again too, rightly (src/agent/http/library-on-demand.test.ts counts those). The
// browser may or may not send a focus, and a socket that opens is told what changed in the last 30 seconds, so a file an
// earlier spec saved would add a read: the pages here hear neither, and each read counted is the visit's own.
import type { Page, Request } from '@playwright/test'
import { writeSql } from '../api/db.ts'
import { needsLocalD1 } from '../api/watch-kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const LIBRARY_CODE = /\/assets\/Library-[^/]*\.js(\?.*)?$/
const MONTH = '2025-05'
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const query = (r: Request) => new URL(r.url()).searchParams
const isDeletedList = (url: string) => { const u = new URL(url); return u.pathname === '/api/library' && u.searchParams.has('deleted') }

/** Every page of the live files the page asks for, in order, from now on. */
function libraryReads(page: Page): Request[] {
  const reads: Request[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/library' && !isDeletedList(r.url())) reads.push(r) })
  return reads
}
/** How many times the list was read from its top. */
const fromTheTop = (reads: Request[]) => reads.filter(r => !query(r).has('cursor')).length
/** The newest read has its last page in. */
const readToTheEnd = (reads: Request[]) => expect.poll(async () => {
  const last = await reads.at(-1)?.response()
  return last ? (await last.json() as { nextCursor: string | null }).nextCursor : 'nothing read'
}, { message: 'the Library is read to its last page' }).toBeNull()
/** Every first read of the app has settled. */
const appReady = (page: Page) => page.waitForFunction(() => performance.getEntriesByName('ih:app-ready').length > 0)

/** Holds what `matches` names until `release`, then lets it through. */
async function hold(page: Page, matches: RegExp | ((url: URL) => boolean)) {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  await page.route(matches, async route => { await gate; await route.continue() })
  return release
}

test.beforeEach(async ({ page, context }) => {
  await page.addInitScript(() => {
    window.addEventListener('focus', e => { if (e.target === window) e.stopImmediatePropagation() }, true)
    const Native = window.WebSocket
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        // Added before the app's own listener, so it hears each message first.
        this.addEventListener('message', (e: MessageEvent) => {
          if (typeof e.data === 'string' && e.data.startsWith('{') && (JSON.parse(e.data) as { type?: string }).type === 'changed') e.stopImmediatePropagation()
        })
      }
    }
  })
  await signInAs(context, 'dana')
})

for (const from of ['Today', 'its own address'] as const) {
  test(`the Library opened from ${from} is read once, however late the page's code arrives`, async ({ page }) => {
    const reads = libraryReads(page)
    const release = await hold(page, LIBRARY_CODE)
    try {
      const code = page.waitForRequest(LIBRARY_CODE)
      if (from === 'Today') {
        await open(page, 'dana', '#/today')
        await appReady(page)
        expect(reads.map(r => r.url()), 'Today reads nothing of the Library').toEqual([])
        await nav(page, 'Library').click()
      } else await open(page, 'dana', '#/library')
      await code
      await readToTheEnd(reads)
      // The page asks for the deleted files as it mounts, with any other read of its own: their answer comes after it.
      const mounted = page.waitForResponse(r => isDeletedList(r.url()))
      release()
      await mounted
    } finally { release() }
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
    await readToTheEnd(reads)
    expect(fromTheTop(reads), 'one read of the whole list').toBe(1)

    await nav(page, 'Today').click()
    await expect(page.getByRole('heading', { level: 1, name: 'All files' })).toHaveCount(0)
    const again = page.waitForResponse(r => isDeletedList(r.url()))
    await nav(page, 'Library').click()
    await again
    await readToTheEnd(reads)
    expect(fromTheTop(reads), 'the second visit reads it once more').toBe(2)
  })
}

test.describe('an earlier month of spending', () => {
  const clear = () => writeSql('DELETE FROM usage_months WHERE month = ?', MONTH)
  test.beforeEach(() => {
    needsLocalD1()
    clear()
    writeSql('INSERT INTO usage_months (month, cap_micro, spent_micro) VALUES (?, ?, ?)', MONTH, 100_000_000, 12_340_000)
  })
  test.afterEach(() => { if (process.env.E2E_TEST_BUILD_REMOTE === undefined) clear() })

  test('is read when it is picked, and once though it is left and picked again before the answer is in', async ({ page }) => {
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname === '/api/usage' && query(r).has('month')) asked.push(query(r).get('month')!) })
    const release = await hold(page, url => url.pathname === '/api/usage' && url.searchParams.has('month'))
    try {
      await open(page, 'dana', '#/usage')
      await appReady(page)
      const main = page.getByRole('main')
      const picker = main.getByRole('combobox', { name: /^Month/ })
      const pick = async (at: number | string) => {
        await picker.click()
        const options = page.getByRole('option')
        await (typeof at === 'number' ? options.nth(at) : options.filter({ hasText: at })).click()
      }
      await expect(main.getByText('Spent this month', { exact: true })).toBeVisible()
      expect(asked, 'no earlier month is read before it is picked').toEqual([])

      await pick('May 2025')
      await expect(main.getByText('Loading usage.')).toBeVisible()
      await pick(0)
      await expect(main.getByText('Spent this month', { exact: true })).toBeVisible()
      await pick('May 2025')
      await expect(main.getByText('Loading usage.')).toBeVisible()
      release()
      await expect(main.getByText('Spent in May', { exact: true })).toBeVisible()
      await expect(main.getByText('$12.34').first()).toBeVisible()

      // Held from then on: picked once more, it shows with no read.
      await pick(0)
      await expect(main.getByText('Spent this month', { exact: true })).toBeVisible()
      await pick('May 2025')
      await expect(main.getByText('Spent in May', { exact: true })).toBeVisible()
      expect(asked).toEqual([MONTH])
    } finally { release() }
  })
})
