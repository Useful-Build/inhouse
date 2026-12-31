// The chart card in a demo answer, in a real browser (FEATURE_MAP "Chat: answer actions", charts): every type draws, a
// chart in a note before a tool step draws too, the streaming box is the drawn card's height, the table, Copy CSV, Code,
// Enlarge and Save PNG work, and a block the reader refuses is the failed card over its source. The demo's answer is
// mock-script.ts CHART_TYPES_ANSWER (mock-charts.test.ts pins what each block is).
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'

const Q = 'Show me one of each chart type'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const card = (page: Page, title: string) => log(page).locator('[data-md-chart]').filter({ hasText: title })
const BAR = 'Orders fell 18% after Nov 28'

/** Every card's height as it streams and once drawn, by title, recorded from before the question is sent. */
async function recordHeights(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { chartHeights: { title: string; state: string; h: number }[] }
    w.chartHeights = []
    const read = () => {
      for (const el of document.querySelectorAll<HTMLElement>('[role=log] [data-md-chart]')) {
        const title = el.querySelector('[data-chart-title]')?.textContent ?? ''
        w.chartHeights.push({ title, state: el.getAttribute('data-state') ?? '', h: el.getBoundingClientRect().height })
      }
    }
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
  })
}

async function ask(page: Page, theme: 'light' | 'dark' = 'light') {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme })
  await page.goto('/?demo#/chats/new')
  await recordHeights(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(Q)
  await page.keyboard.press('Enter')
  // The answer has ended once its last card (the failed one) is there and the log isn't busy.
  await expect(log(page).locator('[data-md-chart][data-state="failed"]')).toBeVisible({ timeout: 30_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
}

const drawnAs = async (c: Locator, type: string) => {
  await expect(c).toHaveAttribute('data-state', 'ready')
  await expect(c.locator(`[data-chart="${type}"]`)).toBeVisible()
  await expect(c.locator('svg').first()).toBeVisible()
}

/** While its fence was open the card held the drawn chart's height. */
async function expectNoJump(page: Page, title: string) {
  const heights = await page.evaluate(() => (window as unknown as { chartHeights: { title: string; state: string; h: number }[] }).chartHeights)
  const mine = heights.filter(x => x.title === title)
  const streaming = mine.filter(x => x.state === 'drawing').at(-1)
  // The last drawn record: the drawn chart, not a box held while the card's code loaded.
  const ready = mine.filter(x => x.state === 'ready').at(-1)
  expect(streaming, `${title} streamed`).toBeDefined()
  expect(ready, `${title} drew`).toBeDefined()
  expect(Math.abs(streaming!.h - ready!.h), `${title}: ${streaming!.h} streaming, ${ready!.h} drawn`).toBeLessThan(1)
}

test('Chart card: every type draws, before a tool step too, and the streaming box is the drawn height', async ({ page }) => {
  await ask(page)
  await drawnAs(card(page, 'Returning customers grew every month this autumn'), 'area')
  await drawnAs(card(page, BAR), 'bar')
  await expect(card(page, BAR).locator('[data-chart-legend]')).toBeVisible()
  await drawnAs(card(page, 'The Trail Shell Jacket sold the most in November'), 'bar')
  await drawnAs(card(page, 'Shopify brought in more than half of November revenue'), 'pie')
  await drawnAs(card(page, 'One visitor in 40 bought something last week'), 'funnel')

  // The line chart was a note before the order search: it folded into the steps row, and draws there.
  const row = log(page).locator('[data-steps][data-folded]').last()
  await row.getByRole('button', { name: /^Worked for/ }).click()
  await drawnAs(row.locator('[data-md-chart]').filter({ hasText: 'Web orders dipped midweek' }), 'line')

  // While each fence was open the card held the drawn card's height: no jump when the chart arrived.
  for (const title of ['Returning customers grew every month this autumn', BAR]) await expectNoJump(page, title)
})

test('Chart card: a long legend stays one row, keeps the card height, and holds the rest behind +N more', async ({ page }) => {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme: 'light' })
  await page.goto('/?demo#/chats/new')
  await recordHeights(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Show me a chart with a long legend')
  await page.keyboard.press('Enter')
  const log = page.getByRole('log', { name: 'Conversation' })
  const title = 'Every product line grew, led by the Trail Shell Jacket'
  const c = card(page, title)
  await expect(c).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  await expect(log).not.toHaveAttribute('aria-busy', 'true')
  await drawnAs(c, 'line')
  const legend = c.locator('[data-chart-legend]')
  await expect(legend).toBeVisible()
  await expect.poll(async () => (await legend.boundingBox())?.height).toBe(28)
  const more = legend.locator('button').last()
  const moreText = (await more.textContent())!
  expect(moreText).toMatch(/^\+\d+ more$/)
  const hidden = Number(/\d+/.exec(moreText)![0])
  expect(hidden).toBeGreaterThan(0)
  await expectNoJump(page, title)
  await expect(legend.getByRole('button', { name: `Show ${hidden} more series` })).toBeVisible()
  // Paging with "+N more" brings every entry fully into view in turn, and each one toggles by pointer there.
  const entries = legend.locator('button[aria-pressed]')
  const total = await entries.count()
  // The button under either label ("+N more", then "Show first"): its scroll event can relabel it after a click.
  const pager = legend.locator('button:not([aria-pressed])')
  const toFirst = legend.getByRole('button', { name: 'Show the first series' })
  /** Two frames: the row's scroll event and the render it starts are done. */
  const settled = () => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const seen = new Set<number>()
  for (let pageNo = 0; pageNo <= total; pageNo++) {
    await settled()
    const row = (await legend.boundingBox())!
    const edge = row.x + row.width - (await pager.boundingBox())!.width
    for (let i = 0; i < total; i++) {
      const r = (await entries.nth(i).boundingBox())!
      if (seen.has(i) || r.x < row.x - 1 || r.x + r.width > edge + 1) continue
      seen.add(i)
      await entries.nth(i).click()
      await expect(entries.nth(i)).toHaveAttribute('aria-pressed', 'false')
      await entries.nth(i).click()
      await expect(entries.nth(i)).toHaveAttribute('aria-pressed', 'true')
    }
    if ((await toFirst.count()) > 0) break
    await pager.click()
  }
  expect(seen.size, 'every series came into view').toBe(total)
  await expect(toFirst).toHaveText('Show first')
  await expect.poll(() => legend.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
  await toFirst.click()
  await expect.poll(() => legend.evaluate(el => el.scrollLeft)).toBe(0)
})

test('Chart card: table, Copy CSV, Code, Enlarge, Save PNG and the failed card', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await ask(page)
  const bar = card(page, BAR)
  await drawnAs(bar, 'bar')

  // Table and back: the data as a real table, then the same chart.
  await bar.getByRole('radio', { name: 'Table' }).click()
  const table = bar.getByRole('region', { name: `${BAR}, table` })
  await expect(table).toBeVisible()
  await expect(table.getByRole('columnheader')).toHaveText(['week', 'Web', 'App', '3-week average'])
  await expect(table.getByRole('row').nth(1)).toHaveText(/Nov 2\s*820\s*410\s*1,190/)
  await expect(table.getByRole('row')).toHaveCount(7)
  await bar.getByRole('radio', { name: 'Chart' }).click()
  await expect(table).toHaveCount(0)
  await expect(bar.locator('[data-chart="bar"] svg').first()).toBeVisible()

  // Copy CSV: the block's data, with the app's toast.
  await bar.getByRole('button', { name: 'Copy CSV' }).click()
  await expect(page.getByText('CSV copied')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'week,Web,App,3-week average\nNov 2,820,410,1190\nNov 9,860,430,1243\nNov 16,910,450,1293\nNov 23,980,470,1370\nNov 30,790,390,1300\nDec 7,760,380,1227\n',
  )

  // Code: the raw block.
  await bar.getByRole('button', { name: 'Code' }).click()
  await expect(bar.getByRole('region', { name: 'Chart source' })).toContainText('line: 3-week average')
  await bar.getByRole('button', { name: 'Code' }).click()
  await expect(bar.getByRole('region', { name: 'Chart source' })).toHaveCount(0)

  // Enlarge, by keyboard: a window with the chart larger; Escape closes it and focus goes back to Enlarge.
  const enlarge = bar.getByRole('button', { name: 'Enlarge' })
  // Measured first: the open window hides the rest of the page from the accessibility tree, the log included.
  const small = (await bar.locator('[data-chart="bar"]').boundingBox())!
  await enlarge.focus()
  await page.keyboard.press('Enter')
  const big = page.getByRole('dialog', { name: BAR })
  await expect(big.locator('[data-chart-enlarged] [data-chart="bar"] svg').first()).toBeVisible()
  const large = (await big.locator('[data-chart="bar"]').boundingBox())!
  expect(large.height).toBeGreaterThan(small.height)
  await page.keyboard.press('Escape')
  await expect(big).toHaveCount(0)
  await expect(enlarge).toBeFocused()

  // Save PNG: a real PNG named for the title, twice the card's size.
  const box = (await bar.boundingBox())!
  const [download] = await Promise.all([page.waitForEvent('download'), bar.getByRole('button', { name: 'Save PNG' }).click()])
  expect(download.suggestedFilename()).toBe(`${BAR}.png`)
  const chunks: Buffer[] = []
  for await (const c of await download.createReadStream()) chunks.push(c as Buffer)
  const png = Buffer.concat(chunks)
  expect(png.toString('latin1', 0, 4)).toBe('\u0089PNG')
  expect(png.readUInt32BE(16)).toBe(Math.ceil(box.width * 2))
  expect(png.readUInt32BE(20)).toBe(Math.ceil(box.height * 2))

  // The block it can't read: the failed card, with the reader's reason, over the block's source.
  const failed = log(page).locator('[data-md-chart][data-state="failed"]')
  await expect(failed).toContainText("Couldn't draw this chart.")
  await expect(failed).toContainText('Row 2, refunds: "n/a" isn\'t a number.')
  await expect(failed.getByRole('region', { name: 'Chart source' })).toContainText('Damaged,n/a')
  await expect(failed.locator('svg[role="img"]')).toHaveCount(0)
})

// The widths a card has in a 1440 px window with a file open beside the chat: one where the buttons themselves must
// wrap, and one where a single row of them would fit but leave the source line a sliver.
for (const theme of ['light', 'dark'] as const) {
  test(`Chart card: in a narrow card every button stays inside and the source line stays readable, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await ask(page, theme)
    const bar = card(page, BAR)
    await drawnAs(bar, 'bar')
    for (const width of [274, 340]) {
      await bar.evaluate((el, w) => { (el as HTMLElement).style.width = `${w}px` }, width)
      const box = (await bar.boundingBox())!
      expect(box.width).toBe(width)
      for (const name of ['Copy CSV', 'Save PNG', 'Enlarge', 'Code']) {
        const button = (await bar.getByRole('button', { name }).boundingBox())!
        expect(button.x, `${name} starts inside the ${width} px card`).toBeGreaterThanOrEqual(box.x)
        expect(button.x + button.width, `${name} ends inside the ${width} px card`).toBeLessThanOrEqual(box.x + box.width)
      }
      const source = (await bar.locator('[data-chart-source]').boundingBox())!
      expect(source.width, `the source line's width in the ${width} px card`).toBeGreaterThanOrEqual(160)
      const shot = test.info().outputPath(`chart-card-${width}-${theme}.png`)
      // Clear of the fade above the composer, which would grey the card's foot in the picture.
      await bar.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await bar.screenshot({ path: shot })
      await test.info().attach(`chart-card-${width}-${theme}`, { path: shot, contentType: 'image/png' })
    }
  })
}
