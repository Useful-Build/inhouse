// The composer that opens, on Today and a blank New Task at 1440, in both themes: a 56px pill at rest with no tools, the
// 110px box on focus or words, 146px with an attached card, and back. It would fail if:
//  - a part sat anywhere but the board's place for it (the pill's + 40px filled 8px in, the open box's + 34px outlined,
//    the field 44px tall 52px above the foot, the right group on its 40px line), or the radius wasn't 28 / 24;
//  - the tools stack showed (or could be reached) in the pill, or didn't show open;
//  - focus leaving an empty box, Escape or a send left it open, or focus leaving a box with words closed it;
//  - Ask Inhouse on a card sent at once instead of attaching the card and putting its one short question in the field;
//  - a send from Today's box stayed on Today instead of opening the task it started;
//  - a press on the open box's own ground (a gap, beside the tools, a disabled Send) blurred the field, so it flickered;
//  - a focus request left by another page opened Today on arrival, or an unsent Ask Inhouse came back without its card;
//  - Attach, the model picker or Dictate opened a resting pill, flickered through open, or the rest chip or timer were
//    missing or the field click didn't open it;
//  - a blank New Task's box ever closed or was wider than Today's, or reduced motion still animated the morph.
// The numbers are the board's (ComposerFlex); the shots go to the run's artifacts for a side-by-side with it.
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { dock, turnTo } from './support/today-ring.js'

const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
/** The card's one short question (the sample data's), which Ask Inhouse puts in the box; its facts go as the quote. */
const ASKED = 'How did the Olive M Trail Shell Jacket oversell, and what do I tell the 5 customers?'

async function open(page: Page, fx: Fx, theme: 'dark' | 'light', hash = '#/today') {
  await fx.seed({ theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo' + hash)
  await expect(box(page)).toBeVisible()
  await fontsReady(page)
}
const box = (page: Page) => page.locator('[data-composer]')
const todayField = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
const tools = (page: Page) => box(page).getByRole('button', { name: /^Tools read in this task/ })
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const ringStage = (page: Page) => page.locator('[data-ring-stage]')
const ringHint = (page: Page) => page.locator('[data-ring-hint]')
const restNote = (page: Page) => box(page).locator('[data-composer-rest-note]')
const modelPicker = (page: Page) => box(page).getByRole('button', { name: /^Model/ })

/** Records every `data-composer-flex` change on Today's composer during one control flow. */
async function watchQuiet(page: Page) {
  await box(page).evaluate(el => {
    const seen: string[] = []
    ;(window as unknown as { seenQuietFlex: string[] }).seenQuietFlex = seen
    new MutationObserver(() => seen.push(el.getAttribute('data-composer-flex') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-composer-flex'] })
  })
}
const seenQuietFlex = (page: Page) => page.evaluate(() => (window as unknown as { seenQuietFlex: string[] }).seenQuietFlex)

/** The pill at rest during a quiet control flow: 56px high, the hint line live and never a frame open. */
async function expectQuietRest(page: Page) {
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  await expect.poll(() => height(page)).toBe(56)
  await expect(ringHint(page)).toHaveJSProperty('inert', false)
  expect(await seenQuietFlex(page), 'never flickered open').toEqual([])
}

async function uploadFiles(page: Page, names: string[]) {
  await box(page).getByRole('button', { name: 'Attach' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.getByRole('menuitem', { name: /Upload files/ }).click()
  await box(page).locator('input[type=file]').setInputFiles(names.map(name => ({ name, mimeType: 'text/csv', buffer: Buffer.from('sku,qty\nmug,12\n') })))
  // The menu fades out after the pick; a press on Attach before it's gone lands on the closing menu and dismisses it.
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Records every `data-composer-flex` value Today's composer takes on a navigation, so a brief open can't slip through. */
async function watchArrival(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { seenArrivalFlex: string[]; arrivalWatching?: boolean; watchArrival?: boolean }
    w.seenArrivalFlex = []
    w.watchArrival = true
    if (w.arrivalWatching) return
    w.arrivalWatching = true
    new MutationObserver(() => {
      if (!w.watchArrival) return
      const el = document.querySelector('[data-today-frame] [data-composer]')
      if (el) w.seenArrivalFlex.push(el.getAttribute('data-composer-flex') ?? '')
    }).observe(document.body, { attributes: true, attributeFilter: ['data-composer-flex'], subtree: true, childList: true })
  })
}
const seenArrivalFlex = (page: Page) => page.evaluate(() => (window as unknown as { seenArrivalFlex: string[] }).seenArrivalFlex)

/** Picks a New Task card (a focus request on its composer), then clears the field. */
async function leaveFocusRequest(page: Page) {
  await side(page).getByRole('button', { name: 'New Task' }).click()
  await expect(page).toHaveURL(/#\/chats\/new$/)
  const card = page.locator('main [data-pick-fan] [data-pick-card]').first()
  await expect(card).toBeVisible()
  await card.click()
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.fill('')
}

/** Today arrived at rest: no open state on the way, the field not focused, the h1 focused and the ring not lifted. */
async function expectTodayAtRest(page: Page) {
  await expect(page).toHaveURL(/#\/today$/)
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  expect(await seenArrivalFlex(page), 'never open on arrival').not.toContain('open')
  await expect(todayField(page)).not.toBeFocused()
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  expect(await ringStage(page).evaluate(el => getComputedStyle(el.parentElement!).scale)).not.toBe('0.94')
}
/** A card's Ask Inhouse: the dock's, with the card turned to the front of Today's ring. */
async function askAbout(page: Page, title: string) {
  await turnTo(page, title)
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
}
const shot = async (page: Page, name: string) => { await atRest(page); await box(page).screenshot({ path: test.info().outputPath(`${name}.png`) }) }

/** Where a part sits inside the box: from the box's inner left, right and foot (inside its 1px border), and its size. */
async function place(page: Page, part: Locator) {
  await atRest(page)
  const b = (await box(page).boundingBox())!
  const p = (await part.boundingBox())!
  // To a tenth of a pixel: the column can sit on a half pixel, and the subtraction leaves float dust.
  const r = (n: number) => Math.round(n * 10) / 10
  return { left: r(p.x - b.x - 1), right: r(b.x + b.width - 1 - (p.x + p.width)), bottom: r(b.y + b.height - 1 - (p.y + p.height)), width: r(p.width), height: r(p.height) }
}
/** The box's height once its morph has finished. */
async function height(page: Page) { await atRest(page); return (await box(page).boundingBox())!.height }
const radius = (page: Page) => box(page).evaluate(el => getComputedStyle(el).borderTopLeftRadius)

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: the pill at rest, the open box on focus, and back when focus leaves it empty`, async ({ fx, page }) => {
    await open(page, fx, theme)
    const plus = box(page).getByRole('button', { name: 'Attach' })
    const send = box(page).getByRole('button', { name: 'Send' })
    const dictate = box(page).getByRole('button', { name: 'Dictate' })
    const model = box(page).getByRole('button', { name: /^Model/ })

    // At rest: the board's pill, no tools stack.
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
    await expect.poll(() => height(page)).toBe(56)
    expect(await radius(page)).toBe('28px')
    await expect(tools(page)).toHaveCount(0)
    await expect.poll(() => place(page, plus)).toMatchObject({ left: 8, bottom: 7, width: 40, height: 40 })
    await expect.poll(() => place(page, send)).toMatchObject({ right: 8, bottom: 9, width: 36, height: 36 })
    await expect.poll(() => place(page, dictate)).toMatchObject({ right: 48, bottom: 9, width: 36, height: 36 })
    const picker = await place(page, model)
    expect(picker).toMatchObject({ right: 88, bottom: 10, height: 34 })
    // The field ends 2px clear of the model picker, whatever its name.
    await expect.poll(() => place(page, todayField(page))).toMatchObject({ left: 56, right: Math.round((picker.right + picker.width + 2) * 10) / 10, bottom: 16, height: 22 })
    await expect(todayField(page)).toHaveAttribute('placeholder', 'Ask about orders, stock, refunds or sales')
    await shot(page, `composer-rest-${theme}`)

    // Clicked into: 110px, radius 24, the + outlined, the tools stack beside it.
    await todayField(page).click()
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
    await expect.poll(() => height(page)).toBe(110)
    expect(await radius(page)).toBe('24px')
    await expect(tools(page)).toBeVisible()
    await expect.poll(() => place(page, plus)).toMatchObject({ left: 12, bottom: 8, width: 34, height: 34 })
    await expect.poll(() => place(page, tools(page))).toMatchObject({ left: 54, bottom: 11, height: 32 })
    await expect.poll(() => place(page, todayField(page))).toMatchObject({ left: 14, right: 14, bottom: 52, height: 44 })
    await expect.poll(() => place(page, send)).toMatchObject({ right: 10, bottom: 10 })
    await expect.poll(() => place(page, dictate)).toMatchObject({ right: 50, bottom: 10 })
    await expect.poll(() => place(page, model)).toMatchObject({ right: 90, bottom: 11 })
    // The stack's tiles are the board's 24px rounds.
    const tile = tools(page).locator('img').first().locator('..')
    await expect.poll(async () => (await tile.boundingBox())?.width).toBe(24)
    await shot(page, `composer-open-${theme}`)

    // Focus leaving with the field empty closes it.
    await page.locator('h1').click()
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
    await expect.poll(() => height(page)).toBe(56)
  })
}

test('Words hold it open after focus leaves; Escape closes it once empty; Tab reaches the tools only open', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await todayField(page).fill('Where is order 4821?')
  await page.locator('h1').click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  // The send turns ink once there are words.
  await expect(box(page).getByRole('button', { name: 'Send' })).toBeEnabled()

  await todayField(page).fill('')
  await todayField(page).focus()
  await page.keyboard.press('Escape')
  await expect(todayField(page)).not.toBeFocused()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')

  // Into the field and on by keyboard: + then the tools stack, with the box open all the way.
  await todayField(page).focus()
  await page.keyboard.press('Tab')
  await expect(box(page).getByRole('button', { name: 'Attach' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tools(page)).toBeFocused()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  // A menu of the box keeps it open while focus is in the menu.
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await page.keyboard.press('Escape')
  await expect(tools(page)).toBeFocused()
})

test('A press anywhere inside the open box keeps it open: the gap over the bar, beside the tools, a disabled Send', async ({ fx, page }) => {
  await open(page, fx, 'light')
  await todayField(page).click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await atRest(page)
  // Every state the box passes through, so a flicker (rest for a frame, then open again) can't slip between two reads.
  await box(page).evaluate(el => {
    const seen: string[] = []
    ;(window as unknown as { seenFlex: string[] }).seenFlex = seen
    new MutationObserver(() => seen.push(el.getAttribute('data-composer-flex') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-composer-flex'] })
  })
  const b = (await box(page).boundingBox())!
  const t = (await tools(page).boundingBox())!
  const send = (await box(page).getByRole('button', { name: 'Send' }).boundingBox())!
  // The gap between the field (52px above the foot) and the bar, beside the tools stack, and the empty box's disabled Send
  // (a press on a disabled button blurs the field in Chromium, so the Send lets it through to the box).
  for (const [x, y] of [[b.x + b.width / 2, b.y + b.height - 48], [t.x + t.width + 24, t.y + t.height / 2], [send.x + send.width / 2, send.y + send.height / 2]]) {
    await page.mouse.click(x, y)
    await expect(todayField(page)).toBeFocused()
  }
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  expect(await page.evaluate(() => (window as unknown as { seenFlex: string[] }).seenFlex)).toEqual([])
  // A press outside still closes it.
  await page.locator('h1').click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
})

test('Today arrives at rest after a focus request from another page, by the sidebar, Approvals and browser Back', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await watchArrival(page)
  await leaveFocusRequest(page)
  await nav(page).getByRole('button', { name: 'Today', exact: true }).click()
  await expectTodayAtRest(page)

  // Through Approvals, then back to Today by the sidebar.
  await leaveFocusRequest(page)
  await nav(page).getByRole('button', { name: /^Approvals/ }).click()
  await expect(page).toHaveURL(/#\/approvals$/)
  await watchArrival(page)
  await nav(page).getByRole('button', { name: 'Today', exact: true }).click()
  await expectTodayAtRest(page)

  // Back from Approvals: Today again, still at rest.
  await nav(page).getByRole('button', { name: /^Approvals/ }).click()
  await expect(page).toHaveURL(/#\/approvals$/)
  await watchArrival(page)
  await page.goBack()
  await expectTodayAtRest(page)
})

test('At rest, Attach and its files stay in the pill as one compact chip; the field click opens the full row', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await atRest(page)
  await watchQuiet(page)
  // The menu and picking files keep the pill at rest, with one chip in the field's slot: the count, or the name for one.
  await uploadFiles(page, ['orders.csv', 'stock.csv'])
  await expect(restNote(page)).toContainText('2 files')
  await expect(restNote(page).getByRole('button', { name: 'Remove all files' })).toBeVisible()
  await expect(todayField(page)).not.toHaveAttribute('placeholder')
  await expect(box(page).locator('[data-slot=attachment]')).toHaveCount(0)
  await expectQuietRest(page)

  // Removing all from the rest chip leaves the pill at rest with the placeholder back.
  await restNote(page).getByRole('button', { name: 'Remove all files' }).click()
  await expect(restNote(page)).toHaveCount(0)
  await expect(todayField(page)).toHaveAttribute('placeholder', 'Ask about orders, stock, refunds or sales')
  await expectQuietRest(page)

  // One file shows its name; the field click then opens the box with the full chip row.
  await uploadFiles(page, ['orders.csv'])
  await expect(restNote(page)).toContainText('orders.csv')
  await expectQuietRest(page)
  await todayField(page).click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(restNote(page)).toHaveCount(0)
  await expect(box(page).getByRole('button', { name: 'Remove orders.csv' })).toBeVisible()
})

test('At rest, a rejected file dismisses alone and the accepted files show again', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await uploadFiles(page, ['orders.csv'])
  await expect(restNote(page)).toContainText('orders.csv')
  const longName = `${'a'.repeat(201)}.csv`
  await uploadFiles(page, [longName])
  await expect(restNote(page)).toContainText(longName)
  await expect(restNote(page).getByRole('button', { name: `Dismiss ${longName}` })).toBeVisible()
  await restNote(page).getByRole('button', { name: `Dismiss ${longName}` }).click()
  // The accepted file is still there, with its own remove.
  await expect(restNote(page)).toContainText('orders.csv')
  await expect(restNote(page).getByRole('button', { name: 'Remove orders.csv' })).toBeVisible()
  await expect(box(page).locator('[data-slot=attachment]')).toHaveCount(0)
  await restNote(page).getByRole('button', { name: 'Remove orders.csv' }).click()
  await expect(restNote(page)).toHaveCount(0)
  await expect(todayField(page)).toHaveAttribute('placeholder', 'Ask about orders, stock, refunds or sales')
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
})

test('Closing Attach from an open empty box keeps it open, by Escape and by choosing an item', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await todayField(page).click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  // Watch every value from here: closing a menu must never collapse the box.
  await box(page).evaluate(el => {
    const seen: string[] = []
    ;(window as unknown as { seenMenuFlex: string[] }).seenMenuFlex = seen
    new MutationObserver(() => seen.push(el.getAttribute('data-composer-flex') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-composer-flex'] })
  })
  const attach = box(page).getByRole('button', { name: 'Attach' })
  await attach.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(attach).toBeFocused()

  // Choosing an item closes the menu back onto the trigger, still open.
  await attach.click()
  await page.getByRole('menuitem', { name: /From Google Drive/ }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(attach).toBeFocused()
  expect(await page.evaluate(() => (window as unknown as { seenMenuFlex: string[] }).seenMenuFlex)).toEqual([])
})

test('At rest, the model picker by pointer and by keyboard keeps the pill collapsed and updates the label', async ({ fx, page }) => {
  await open(page, fx, 'dark')
  await atRest(page)
  await watchQuiet(page)
  // Pointer: opening the menu and picking another model closes it back onto the trigger, still at rest.
  await expect(modelPicker(page)).toHaveAccessibleName('Model: Smart')
  await modelPicker(page).click()
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  await page.getByRole('menuitemradio', { name: /Fast/ }).click()
  await expect(modelPicker(page)).toHaveAccessibleName('Model: Fast')
  await expectQuietRest(page)

  // Keyboard: focus on the trigger, Enter, an arrow, Enter picks another model and leaves the pill at rest.
  await modelPicker(page).focus()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(modelPicker(page)).not.toHaveAccessibleName('Model: Fast')
  await expect(modelPicker(page)).toHaveAccessibleName(/^Model: /)
  await expectQuietRest(page)

  await todayField(page).click()
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
})

test("A blank New Task's box is as wide as Today's", async ({ fx, page }) => {
  await open(page, fx, 'light')
  const today = (await box(page).boundingBox())!.width
  await page.goto('/?demo#/chats/new')
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect.poll(async () => (await box(page).boundingBox())?.width).toBe(today)
})

const LONG_PASTE = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: which Trail Shell Jacket orders are still waiting to ship?`).join('\n')

for (const width of [1280, 1440] as const) {
  test(`At ${width}px, a long paste fills the field to one height and the composer is one width on Today, a blank New Task and a started chat`, async ({ fx, page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.setViewportSize({ width, height: 900 })
    await open(page, fx, 'light')
    const measure = async (field: Locator) => {
      await field.click()
      await field.fill('')
      await page.evaluate(t => navigator.clipboard.writeText(t), LONG_PASTE)
      await page.keyboard.press('ControlOrMeta+V')
      await expect(field).toHaveValue(LONG_PASTE)
      await atRest(page)
      return { field: (await field.boundingBox())!.height, box: (await box(page).boundingBox())!.width }
    }
    const today = await measure(todayField(page))
    await page.goto('/?demo#/chats/new')
    const newTask = await measure(page.getByRole('textbox', { name: 'Message Inhouse' }))
    await page.goto('/?demo#/chats/refunds')
    const chat = await measure(page.getByRole('textbox', { name: 'Message Inhouse' }))
    // Past the 8-line cap all three fields scroll at the same height; the composer is one 720px column everywhere.
    expect(today.field).toBeGreaterThan(44)
    expect(newTask.field).toBeCloseTo(today.field, 0)
    expect(chat.field).toBeCloseTo(today.field, 0)
    expect(newTask.box).toBeCloseTo(today.box, 0)
    expect(chat.box).toBeCloseTo(today.box, 0)
    expect(today.box).toBeCloseTo(720, 0)
  })
}

test('Deleting a long draft while the field keeps focus shrinks the open box back to its open height', async ({ fx, page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, fx, 'light')
  for (const [hash, name] of [['#/today', 'Ask Inhouse'], ['#/chats/new', 'Message Inhouse']] as const) {
    await page.goto(`/?demo${hash}`)
    const field = page.getByRole('textbox', { name })
    await field.click()
    await page.evaluate(t => navigator.clipboard.writeText(t), LONG_PASTE)
    await page.keyboard.press('ControlOrMeta+V')
    await expect(field).toHaveValue(LONG_PASTE)
    await expect.poll(async () => (await box(page).boundingBox())?.height).toBeGreaterThan(240)
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await expect(field).toHaveValue('')
    await expect(field).toBeFocused()
    await expect.poll(async () => (await box(page).boundingBox())?.height).toBeCloseTo(110, 0)
  }
})

test('Typing in a grown draft never dips the field: measuring its height starts no transition', async ({ fx, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, fx, 'light')
  const field = todayField(page)
  await field.click()
  for (let i = 0; i < 6; i++) { await page.keyboard.type(`Line ${i + 1} of a draft that grows the box`); await page.keyboard.press('Shift+Enter') }
  await atRest(page)
  const settled = (await field.boundingBox())!.height
  expect(settled).toBeGreaterThan(44)
  // The field's lowest height over the frames after one more key: a measure that let the transition see its 44px read
  // would animate it back up from there.
  await page.evaluate(() => {
    const el = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!
    const w = window as unknown as { lowest: number; frames: number }
    w.lowest = Infinity
    w.frames = 0
    const sample = () => { w.lowest = Math.min(w.lowest, el.getBoundingClientRect().height); if (++w.frames < 12) requestAnimationFrame(sample) }
    el.addEventListener('input', () => requestAnimationFrame(sample), { once: true })
  })
  await page.keyboard.type('x')
  await expect.poll(() => page.evaluate(() => (window as unknown as { frames: number }).frames)).toBe(12)
  expect(await page.evaluate(() => (window as unknown as { lowest: number }).lowest)).toBeGreaterThanOrEqual(settled - 1)
})

test('A narrow window (900px): the placeholder and a long tools label stop short of the model picker', async ({ fx, page }) => {
  await page.setViewportSize({ width: 900, height: 900 })
  await open(page, fx, 'dark')
  const model = box(page).getByRole('button', { name: /^Model/ })
  const edge = async (l: Locator) => { await atRest(page); const b = (await l.boundingBox())!; return { left: b.x, right: b.x + b.width } }
  await expect.poll(async () => (await edge(model)).left - (await edge(todayField(page))).right).toBeGreaterThanOrEqual(0)

  // A tool switched off writes the label out ("7 of 8 tools on in this task"): it truncates before the picker.
  await todayField(page).click()
  await tools(page).click()
  await page.getByRole('menu').getByRole('menuitemcheckbox', { name: /Shopify/ }).click()
  await page.keyboard.press('Escape')
  await expect(tools(page)).toContainText('7 of 8 tools on in this task')
  await expect.poll(async () => (await edge(model)).left - (await edge(tools(page))).right).toBeGreaterThanOrEqual(0)
})

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: Ask Inhouse attaches the card and its question; removing the card empties the box; Enter sends`, async ({ fx, page }) => {
    await open(page, fx, theme)
    await askAbout(page, OVERSELL)
    // Nothing is sent: the card rides over the question, and the caret waits at its end.
    await expect(page).toHaveURL(/#\/today$/)
    const chip = box(page).locator('[data-composer-about]')
    await expect(chip.getByText(`About: ${OVERSELL}`, { exact: true })).toBeVisible()
    await expect(todayField(page)).toBeFocused()
    await expect(todayField(page)).toHaveValue(ASKED)
    // One line, read from its start: nothing cut off above it.
    // The field grows as the box opens, so it can sit a little down until the open settles.
    await expect.poll(() => todayField(page).evaluate(el => el.scrollTop)).toBe(0)
    expect(await todayField(page).evaluate(el => { const t = el as HTMLTextAreaElement; return t.selectionStart === t.value.length && t.selectionEnd === t.value.length })).toBe(true)
    await expect.poll(() => height(page)).toBe(146)
    await expect.poll(() => place(page, chip)).toMatchObject({ left: 14, bottom: 106, height: 28 })
    await shot(page, `composer-about-${theme}`)

    // The card holds the box open after focus leaves.
    await page.locator('h1').click()
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')

    // Removing it takes its question with it, and the caret stays in the field.
    await chip.getByRole('button', { name: 'Remove the card from this question' }).click()
    await expect(chip).toHaveCount(0)
    await expect(todayField(page)).toHaveValue('')
    await expect(todayField(page)).toBeFocused()
    await expect.poll(() => height(page)).toBe(110)

    // Asked again and sent: the task it started opens, and Today's box is empty when the person comes back.
    await askAbout(page, OVERSELL)
    await expect(chip).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
    await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(ASKED)
    // Back through the sidebar, not a reload (which would empty the demo's state whatever the send did).
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true }).click()
    await expect(todayField(page)).toHaveValue('')
    await expect(chip).toHaveCount(0)
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: a blank New Task's box is held open with its tools, and its first send turns it into the chat's box`, async ({ fx, page }) => {
    await open(page, fx, theme, '#/chats/new')
    const field = page.getByRole('textbox', { name: 'Message Inhouse' })
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
    await expect.poll(() => height(page)).toBe(110)
    await expect(tools(page)).toBeVisible()
    await page.getByRole('heading', { name: 'What should we work on today?' }).click()
    await expect(box(page)).toHaveAttribute('data-composer-flex', 'open')
    await shot(page, `composer-new-task-${theme}`)

    await field.fill('Where is order 4821?')
    await page.keyboard.press('Enter')
    // The same box, now the chat's own: not the box that opens, and the field keeps focus.
    await expect(box(page)).not.toHaveAttribute('data-composer-flex')
    await expect(field).toBeFocused()
  })
}

test('Reduced motion: the box and its parts jump, with no morph', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx, 'dark')
  // Every part that morphs (the box, the field, each button) names any transition it still runs.
  const moving = await box(page).evaluate(el => [el, ...el.querySelectorAll('[class*="composer-morph"]')]
    // The base's own reduced-motion rule leaves a 0.01ms duration on everything; a transition of `none` runs nothing.
    .filter(e => getComputedStyle(e).transitionProperty !== 'none' && getComputedStyle(e).transitionDuration.split(',').some(x => parseFloat(x) > 0.001))
    .map(e => `${e.tagName.toLowerCase()} ${e.getAttribute('aria-label') ?? ''}: ${getComputedStyle(e).transitionProperty} ${getComputedStyle(e).transitionDuration}`))
  expect(moving).toEqual([])
  await todayField(page).click()
  // No transition runs: the open height is there at once.
  expect(await box(page).evaluate(el => el.getAnimations().length)).toBe(0)
  await expect.poll(() => height(page)).toBe(110)
})
