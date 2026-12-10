// The answer's words as the model writes them, end to end: the scripted model's `stream-words` scenario sends one text
// block in 24 deltas 150 ms apart, the runner's live lane carries them, the BrandAgent sends them to the chat socket and the
// page shows them in the status line's place. Ways it could fail, written first:
//  - the words show only once the answer is stored (no growth while the turn is open);
//  - a live word is a link or an image (an anchor or img element inside the live words), before the server checked it;
//  - live words stay on screen next to the stored answer, or the stored answer differs from what streamed;
//  - the status line still shows over the words.
// A turn needs a container, so this runs on the per-PR test deployment (E2E_TEST_BUILD_REMOTE) and skips on the local test
// build. No real model is called.
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'

const FIRST_SENTENCE = 'Streaming words arrive a few at a time while the model writes them.'

test('the answer streams in as the model writes it, inert, and its stored part takes its place', { tag: '@remote' }, async ({ page, context }) => {
  test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'a turn needs a container: this runs on the per-PR test deployment')
  // A cold container start can take a minute or two: the test's own timeout is longer than the waits below.
  test.setTimeout(240_000)
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/today')
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('scenario:stream-words write it as you go')
  // The scripted model answers only for the harness model (the picker's "Fast"), as socket-csp.spec.ts picks it.
  const modelMenu = page.getByRole('button', { name: /^Model:/ })
  const plusMenu = page.getByRole('button', { name: 'Attach, tools and model' })
  await expect(modelMenu.or(plusMenu)).toBeVisible({ timeout: 60_000 })
  if (await modelMenu.isVisible()) await modelMenu.click()
  else await plusMenu.click()
  await page.getByRole('menuitemradio', { name: /^Fast/ }).click()
  await page.keyboard.press('Escape')
  // Every change of the page while the answer is written: what the live words held, whether any of it was a link or a
  // picture, and whether a status line showed beside them. Read once the answer is stored.
  await page.evaluate(() => {
    const seen: { text: string; links: number; images: number; status: number }[] = []
    ;(window as unknown as { __live: typeof seen }).__live = seen
    new MutationObserver(() => {
      const els = [...document.querySelectorAll('[data-live-words]')]
      if (els.length === 0) return
      const text = els.map(el => el.textContent ?? '').join('')
      if (seen.at(-1)?.text === text) return
      seen.push({ text, links: els.reduce((n, el) => n + el.querySelectorAll('a').length, 0), images: els.reduce((n, el) => n + el.querySelectorAll('img').length, 0), status: document.querySelectorAll('[data-thinking]').length })
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const stored = page.getByText('The end.', { exact: false })
  const miss = page.getByText(/scripted model miss/)
  await expect(stored.or(miss).first()).toBeVisible({ timeout: 150_000 })
  expect(await miss.count()).toBe(0)
  // The stored answer takes the live words' place: none left, and the whole answer once.
  await expect(stored).toHaveCount(1)
  await expect(page.locator('[data-live-words]')).toHaveCount(0)

  // While the turn was open: the words grew, nothing in them was a link or a picture, and no status line showed with them.
  const snaps = await page.evaluate(() => (window as unknown as { __live: { text: string; links: number; images: number; status: number }[] }).__live)
  const seen = snaps.map(s => s.text)
  for (const s of snaps) expect([s.links, s.images, s.status], `live words held a link or an image, or showed with the status line: ${s.text}`).toEqual([0, 0, 0])
  const grew = seen.filter((t, i) => i > 0 && t.length > seen[i - 1]!.length && t.startsWith(seen[i - 1]!))
  expect(grew.length, `the live words never grew: ${JSON.stringify(seen)}`).toBeGreaterThan(2)
  const answer = (await stored.textContent()) ?? ''
  for (const t of seen) {
    const head = t.slice(0, Math.min(t.length, FIRST_SENTENCE.length))
    expect(answer.startsWith(head), `the stored answer "${answer.slice(0, 80)}" doesn't start as the live words did: "${head}"`).toBe(true)
  }
})
