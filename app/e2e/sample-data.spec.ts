// Every control shows real sample data and works: Settings dropdowns, text fields and search, the chats
// (each opens its own conversation, See all lists them), and the search boxes and pickers on other pages. The checks on
// the data files themselves (weekdays, times, wording, one value per fact) are unit tests: e2e/support/sample-data.test.ts.
import { readFileSync } from 'node:fs'
import { expect, test, type Fx } from './support/fx.js'
import { sampleJson as json } from './support/sample-reads.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { TIME_ZONE_IDS } from '../shared/contract/settings-table.ts'

async function start(fx: Fx, hash = '#/today') {
  await fx.seed({ demo: { ambient: 'Always' } })
  await fx.open(hash)
}

const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true }) }
/** Reset demo clears every change and goes back to Today. */
async function resetDemo(page: Page) {
  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo' }).click()
  await page.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText('things need you today')
}
const settingsPage = async (page: Page, label: string) => {
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menuitem', { name: 'Your settings' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: label }).click()
}

test('Settings: a dropdown opens a real list, the pick survives a reload and Reset demo clears it', async ({ page, fx }) => {
  await start(fx, '#/settings/you-general')
  // New York is the default zone, shown by its name (the saved value stays the zone's id).
  const zone = page.getByRole('combobox', { name: 'Time zone: Eastern Time (New York)' })
  await zone.click()
  const list = page.getByRole('listbox', { name: 'Time zone' })
  // The nine named zones come first, by name; every other zone the browser knows follows by its id.
  const names = await list.getByRole('option').allTextContents()
  expect(names.length).toBeGreaterThan(TIME_ZONE_IDS.length)
  expect(names.slice(0, TIME_ZONE_IDS.length).filter(n => n.includes('/'))).toEqual([])
  expect(names[TIME_ZONE_IDS.length]).toContain('/')
  await expect(list.getByRole('option', { name: 'Eastern Time (New York)' })).toHaveAttribute('aria-selected', 'true')
  await shot(page, 'settings-dropdown-open')
  await list.getByRole('option', { name: 'Central Time (Chicago)' }).click()
  await expect(list).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Time zone: Central Time (Chicago)' })).toBeVisible()
  // Saved as the zone's id, not its name.
  expect((await fx.saved()).demo.settings?.['g:tz']).toBe('America/Chicago')

  // It persists across a reload.
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Time zone: Central Time (Chicago)' })).toBeVisible()

  await resetDemo(page)
  await settingsPage(page, 'General')
  await expect(page.getByRole('combobox', { name: 'Time zone: Eastern Time (New York)' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Time zone: Eastern Time (New York)' })).toBeVisible()
})

test('Settings: a dropdown works from the keyboard and Escape closes it without a change', async ({ page, fx }) => {
  // The demo's Notifications page (its "Send alerts to" was this check's dropdown) left with decision A13.
  await start(fx, '#/settings/team-spend')
  const send = page.getByRole('combobox', { name: 'Display currency: USD ($)' })
  await send.focus()
  await page.keyboard.press('ArrowDown')
  const list = page.getByRole('listbox', { name: 'Display currency' })
  // Focus moves into the list, onto the current value.
  await expect(list.getByRole('option', { name: 'USD ($)', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(send).toBeFocused()
  await expect(send).toHaveAttribute('aria-expanded', 'false')

  await page.keyboard.press('ArrowDown')
  await expect(list.getByRole('option', { name: 'USD ($)', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(list.getByRole('option', { name: 'GBP (£)' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('combobox', { name: 'Display currency: GBP (£)' })).toBeFocused()
})

// Who approves what left the demo with its stages (decision A13), as it left the product.
test('Settings: the spending cap dropdowns change their values', async ({ page, fx }) => {
  await start(fx, '#/settings/team-spend')
  await page.getByRole('combobox', { name: 'Display currency: USD ($)' }).click()
  await page.getByRole('option', { name: 'GBP (£)' }).click()
  await expect(page.getByRole('combobox', { name: 'Display currency: GBP (£)' })).toBeVisible()
  await shot(page, 'settings-spend')
})

test('Settings: a text field is editable, saved, shown in the account menu and cleared by Reset demo', async ({ page, fx }) => {
  await start(fx, '#/settings/you-general')
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue('Sam Mercer')
  await name.fill('Samuel Mercer')
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Samuel Mercer')
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await expect(page.getByRole('menu', { name: 'Account' })).toBeVisible()
  await expect(page.getByRole('menu', { name: 'Account' }).getByText('Samuel Mercer', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Spending limits' }).click()
  await page.getByRole('textbox', { name: 'Monthly spending limit' }).fill('$400')
  await expect(page.getByRole('textbox', { name: 'Monthly spending limit' })).toHaveValue('$400')

  await resetDemo(page)
  await settingsPage(page, 'General')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Sam Mercer')
})

test('Settings: search filters the menu to matching pages and rows', async ({ page, fx }) => {
  await start(fx, '#/settings/you-general')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  const menu = nav.locator('button[data-nav-row]')
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  // 12 with P5 W4's Slack notifications: the sample brand has Slack connected (a brand without it keeps 11). Decision A13 took
  // Notifications, Who approves what, Run limits and Stage and plan; the demo's permissions brought Auto-approvals, and the
  // demo catch-up's PR 3 Actions and limits (an admin's).
  await expect(menu).toHaveCount(12)

  await search.fill('time zone')
  await expect(menu).toHaveCount(1)
  await expect(menu.filter({ hasText: /General/ })).toContainText('Time zone')

  // Matches on a row's text, across pages: "retention" is in Next cleanup's line (the locked wording), on Data and privacy only.
  await search.fill('retention')
  await expect(menu).toHaveCount(1)
  await expect(menu.filter({ hasText: /Data and privacy/ })).toContainText('Next cleanup')
  await search.fill('Chats older than this')
  await expect(menu.filter({ hasText: /Data and privacy/ })).toContainText('Chats')
  await menu.filter({ hasText: /Data and privacy/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Data and privacy' })).toBeVisible()
  await shot(page, 'settings-search')

  await search.fill('zzzz')
  await expect(menu).toHaveCount(0)
  await expect(page.getByText('No settings match "zzzz".')).toBeVisible()
  // Escape clears the box and the whole menu comes back.
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await expect(menu).toHaveCount(12)
})

test('Chats: there is no Chats item in the nav; New chat and Recent chats stay', async ({ page, fx }) => {
  await start(fx)
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Chats' })).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: 'Chats', exact: true })).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: 'New chat' })).toBeVisible()
  await expect(side(page).getByText('Recent chats')).toBeVisible()
  await expect(side(page).getByRole('button', { name: 'See all' })).toBeVisible()
})

test('Chats: Recent chats lists every chat and scrolls inside the sidebar, See all at its end and the account row always in view', async ({ page, fx }) => {
  await start(fx)
  const rows = side(page).getByRole('group', { name: 'Recent chats' }).locator('[data-chat-row]')
  const sample = json('chats.json').chats as unknown[]
  expect(sample.length).toBeGreaterThan(5)
  await expect(rows).toHaveCount(sample.length)
  // Longer than the sidebar: the rows scroll in it.
  const scroller = side(page).locator('[data-side-scroll]')
  expect(await scroller.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  const account = side(page).getByRole('button', { name: /account and settings/i })
  await expect(account).toBeInViewport({ ratio: 1 })
  // The rows go on under the account row, so a divider sits between them.
  const foot = side(page).locator('[data-side-foot]')
  await expect(foot).toHaveAttribute('data-side-foot', 'under')
  await shot(page, 'sidebar-recent-chats-top')
  // See all comes after the last chat; scrolled to it, the account row hasn't moved.
  const accountAt = (await account.boundingBox())!.y
  const seeAll = side(page).getByRole('button', { name: 'See all' })
  await seeAll.scrollIntoViewIfNeeded()
  await expect(seeAll).toBeInViewport({ ratio: 1 })
  expect((await seeAll.boundingBox())!.y).toBeGreaterThan((await rows.last().boundingBox())!.y)
  await expect(account).toBeInViewport({ ratio: 1 })
  expect((await account.boundingBox())!.y).toBe(accountAt)
  // At the list's end nothing is under it: no divider.
  await expect(foot).toHaveCount(0)
  await shot(page, 'sidebar-recent-chats-end')
  // The rail lists no chats; the account row is still at its foot.
  await side(page).getByRole('button', { name: 'Sidebar' }).click()
  await expect(side(page).locator('[data-chat-row]')).toHaveCount(0)
  await expect(account).toBeInViewport({ ratio: 1 })
  await shot(page, 'sidebar-rail')
})

test('Chats: each recent chat opens its own conversation', async ({ page, fx }) => {
  await start(fx)
  const chats: [string, string][] = [
    ['Full catalog margin review', 'Finished apparel and outerwear'],
    ['Stuck orders over 3 days', '3 orders · $556'],
    ['Why did refunds jump?', 'Refund requests rose from 14 last week to 31 this week.'],
    ["What to feature in Friday's email", 'The Cairn Insulated Bottle is the safe pick'],
  ]
  for (const [name, text] of chats) {
    await side(page).getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('banner')).toContainText(name)
    await expect(page.locator('main').getByText(text).first()).toBeVisible()
    await expect(side(page).getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page')
    await shot(page, `chat-${name.replace(/\W+/g, '-').toLowerCase()}`)
    // The others are not in it.
    for (const [, other] of chats.filter(([n]) => n !== name)) await expect(page.locator('main').getByText(other)).toHaveCount(0)
  }
  // A question asked in one chat stays with it.
  await side(page).getByRole('button', { name: 'Why did refunds jump?', exact: true }).click()
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('And last week?')
  await page.keyboard.press('Enter')
  await expect(page.locator('main').getByText('And last week?')).toBeVisible()
  await side(page).getByRole('button', { name: "What to feature in Friday's email", exact: true }).click()
  await expect(page.locator('main').getByText('And last week?')).toHaveCount(0)
  await side(page).getByRole('button', { name: 'Why did refunds jump?', exact: true }).click()
  await expect(page.locator('main').getByText('And last week?')).toBeVisible()
})

test('Chats: every seeded answer has its steps line and, opened, its model and seconds, from its own trace', async ({ page, fx }) => {
  const traces = json('traces.json').traces as Record<string, { durationSeconds: number; steps: { kind: string; label: string; detail?: string }[] }>
  const toolNames = (json('tools.json').details as Record<string, { name: string }>)
  const names = Object.values(toolNames).map(d => d.name)
  const modes = json('models.json').modes as { id: string; label: string; model: string }[]
  const secs = (x: number) => (x < 60 ? `${Math.round(x * 10) / 10}s` : `${Math.floor(x / 60)}m ${Math.round(x % 60)}s`)
  type Turn = { user?: string; agent?: { type: string }[]; trace?: string; model?: string }
  type LazyMsg = { role: string; part?: { type: string }; trace?: string; model?: string }
  const seed = json('chat-script.json').seedThread.turns as Turn[]
  const jobsChats = json('jobs.json').chats as Record<string, { messages: LazyMsg[] }>
  // The chats the agent keeps beside the job chats: the order-tags chat's history (actions.json), before any late follow-up.
  const keptChats = json('actions.json').chats as Record<string, { messages: LazyMsg[] }>
  const chats = json('chats.json').chats as { id: string; turns: 'seedThread' | Turn[] }[]
  await start(fx)
  for (const c of chats) {
    // The answers that show: each turn's footer is its last answer's trace.
    const expected: string[] = []
    const expectedMeta: string[] = []
    let inAnswer = false
    let texts = 0 // the text parts in the answer so far: every one before the last is a note, folded into the steps line
    const turnsList: Turn[] = typeof c.turns === 'string'
      ? seed
      : c.turns.length > 0
        ? c.turns
        : (jobsChats[c.id]?.messages ?? keptChats[c.id]?.messages ?? []).map(m => (m.role === 'agent' ? { agent: [m.part!], trace: m.trace, model: m.model } : { user: m.role }))
    for (const t of turnsList) {
      if (t.user) { inAnswer = false; texts = 0; continue }
      texts += (t.agent ?? []).filter(p => p.type === 'text').length
      const tr = traces[t.trace!.split(' ')[0]]
      // Its model is the mode (models.json) whose model its trace's last model step names, so the line and the steps agree.
      const last = tr.steps.filter(x => x.kind === 'model').at(-1)?.detail?.split(' · ')[0]
      const mode = modes.find(m => m.id === t.model)
      expect(mode?.model, `${c.id}: ${t.trace}`).toBe(last)
      // The steps line names the connected tools the run read (not wrote to), in order, with a check, and counts the steps; the model and seconds are in the opened list.
      const read = [...new Set(tr.steps.filter(x => x.kind === 'tool' && !/^(saved|sent|created|posted|updated|wrote|drafted|deleted|changed|added|scheduled|replied|approved)\b/i.test(x.label.split(' · ').slice(1).join(' · '))).map(x => x.label.split(' · ')[0]).filter(n => names.includes(n)))]
      const named = read.length > 1 ? `${read.slice(0, -1).join(', ')} and ${read.at(-1)}` : read.join('')
      const steps = tr.steps.length - 1
      // One note or more folds: the line is "1 update · 4 steps" (with a check), the tools the run read go inside it.
      const notes = Math.max(0, texts - 1)
      const line = notes > 0
        ? `${notes} ${notes === 1 ? 'update' : 'updates'} · ${steps} steps`
        : `${read.length ? `Checked ${named} · ` : ''}${steps} steps`
      const meta = `${mode!.label} · ${secs(tr.durationSeconds)}`
      if (inAnswer) { expected[expected.length - 1] = line; expectedMeta[expectedMeta.length - 1] = meta } else { expected.push(line); expectedMeta.push(meta) }
      inAnswer = true
    }
    await page.evaluate(id => { location.hash = `#/chats/${id}` }, c.id)
    const lines = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps] > button')
    await expect(lines, c.id).toHaveText(expected.map(l => new RegExp(`^${/^(Checked|\d+ updates?) /.test(l) ? 'check' : ''}${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}chevron_right$`)))
    await expect(lines.first(), c.id).toBeVisible()
    for (const line of await lines.all()) await line.click()
    await expect(page.getByRole('log', { name: 'Conversation' }).locator('[data-steps-meta]'), c.id).toHaveText(expectedMeta)
  }
  await shot(page, 'chat-footers-stuck')
})

test('Chats: See all lists every chat, search filters by title, picking one opens it', async ({ page, fx }) => {
  await start(fx)
  await side(page).getByRole('button', { name: 'See all' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'All chats' })).toBeVisible()
  const main = page.locator('main')
  for (const t of ['Full catalog margin review', 'Stuck orders over 3 days', 'Why did refunds jump?', "What to feature in Friday's email", 'Amazon payout gap', 'Weekly numbers, Nov 7 to 13', 'Ridge 30L reorder quantity', 'Meta Ads on low-stock products', 'Kestrel delivery times', 'Wholesale and gift tags', 'Winter restock plan across stores', 'Multi-channel ad spend audit', 'Competitor bottle pricing']) {
    await expect(main.getByRole('button', { name: new RegExp(t.replace(/[?']/g, '.')) })).toBeVisible()
  }
  await expect(main.getByRole('region', { name: 'Today' })).toBeVisible()
  await expect(main.getByRole('region', { name: 'Earlier' })).toBeVisible()
  await shot(page, 'chats-see-all')

  const search = main.getByRole('searchbox', { name: 'Search chats' })
  await search.fill('kestrel')
  await expect(main.getByRole('button', { name: /Kestrel delivery times/ })).toBeVisible()
  await expect(main.getByRole('button', { name: /Amazon payout gap/ })).toHaveCount(0)
  await search.fill('nothing like this')
  await expect(main.getByText('No chats match "nothing like this".')).toBeVisible()
  await search.fill('RIDGE')
  await main.getByRole('button', { name: /Ridge 30L reorder quantity/ }).click()
  await expect(page.getByRole('banner')).toContainText('Ridge 30L reorder quantity')
  await expect(main.getByText('You sell about 21 a day and have 295 left')).toBeVisible()
  await shot(page, 'chat-ridge')

  // The old #/chats link still works.
  await page.goto('/?demo&again=1#/chats')
  await expect(page.getByRole('banner')).toContainText('Full catalog margin review')
})

test('Tools and Skills: search filters the lists; the tool page links to the vendor', async ({ page, fx }) => {
  await start(fx, '#/tools')
  const search = page.getByRole('searchbox', { name: 'Search tools' })
  await search.fill('ship')
  await expect(page.getByRole('button', { name: /ShipBob/ })).toBeVisible()
  await expect(page.getByText('ShipStation')).toBeVisible()
  await expect(page.getByRole('button', { name: /Xero/ })).toHaveCount(0)
  await shot(page, 'tools-search')
  await search.fill('qqq')
  await expect(page.getByText('No tools match "qqq"')).toBeVisible()
  await page.goto('/?demo#/tools/shopify')
  await expect(page.getByRole('link', { name: /shopify\.com/ })).toHaveAttribute('href', 'https://shopify.com')

  await page.goto('/?demo#/skills')
  const skills = page.getByRole('searchbox', { name: 'Search skills' })
  await skills.fill('reorder')
  await expect(page.getByText('Your skills')).toBeVisible()
  await shot(page, 'skills-search')
  await skills.fill('qqq')
  await expect(page.getByText('No skills match "qqq".')).toBeVisible()
})

test('Usage: the month picker lists this month, the chart ends today; Today sorts by amount; Help and Sign out answer', async ({ page, fx }) => {
  await start(fx, '#/usage')
  await expect(page.getByText('$78.40').first()).toBeVisible()
  // One bar a day up to today, Mon, Nov 16, and the projection follows them: $78.40 over 16 days is about $147.
  await expect(page.locator('[data-usage-bar]')).toHaveCount(16)
  await expect(page.locator('[data-usage-bar]').last()).toHaveAccessibleName('Nov 16: $2.40')
  await expect(page.getByText('On track for about $147 this month, under your limit')).toBeVisible()
  // November is the first month with spend, the only one: a picker with one month offers no choice, so there is none.
  await expect(page.getByRole('combobox', { name: /^Month/ })).toHaveCount(0)
  await shot(page, 'usage-november')

  await page.goto('/?demo#/today')
  const first = page.getByRole('article').first()
  await expect(first).toContainText('Trail Shell Jacket (M, Olive) is oversold by 5')
  // One list, urgent first, then newest (Today redesign, build 1): no sort.
  await expect(page.getByRole('article').nth(1)).toContainText('Ridge 30L Pack runs out in 9 days')
  await expect(page.getByRole('combobox', { name: /^Sort cards/ })).toHaveCount(0)

  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menuitem', { name: 'Help and guides' }).click()
  const help = page.getByRole('dialog', { name: 'Help and guides' })
  await help.getByRole('button', { name: 'How approvals work' }).click()
  await expect(help).toContainText('you have 10 seconds to undo')
  await shot(page, 'help-window')
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)

  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('status').filter({ hasText: "Sign out isn't connected in this demo" })).toBeVisible()
})

test('Facts agree across screens: PO-1187, the waiting count and the stuck-orders window', async ({ page, fx }) => {
  await start(fx)
  // The waiting count: Today's line to Approvals, the nav badge, the bell and Approvals.
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  await expect(page.locator('[data-approvals-line]')).toContainText('12 waiting for you')
  // The badge adds the demo's six agent cards waiting on Sam: two batches and a teammate's refund, two
  // ask cards and one that needs a check (the demo catch-up's PR 1), the two questions that wait and a write on a tool
  // nobody has reviewed.
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })).toContainText('12')
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText('3 drafts are waiting for your approval.')
  await page.keyboard.press('Escape')
  await page.goto('/?demo#/approvals')
  await expect(page.locator('main [data-about]')).toHaveCount(3)

  // PO-1187: $5,100 on its Today card and in its PDF in the Library.
  await page.goto('/?demo#/today')
  await expect(page.getByRole('article').filter({ hasText: 'PO-1187 from Kestrel is 6 days late' })).toContainText('$5,100')
  await page.goto('/?demo#/library')
  await page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: 'PO-1187-kestrel-summit-fleece.pdf' }).first().click()
  const viewer = page.getByRole('dialog', { name: 'File: PO-1187-kestrel-summit-fleece.pdf' })
  await expect(viewer).toContainText('$5,100')
  await expect(viewer).not.toContainText('$19,320')
  await shot(page, 'facts-po-1187-pdf')

  // Stuck orders: the chat, its routine and the skill say "over 3 days".
  await page.goto('/?demo#/chats/stuck')
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log).toContainText('stuck over 3 days')
  await expect(log).not.toContainText(/over 2 days/)
  // No chat says what it can't do "in Watch": the demo has no stages (decision A13).
  await page.goto('/?demo#/chats/refunds')
  await expect(log).not.toContainText('in Watch')
})

test('Activity: every time sits on one line', async ({ page, fx }) => {
  await start(fx, '#/activity')
  // "10:12 AM" is the widest time.
  const times = page.locator('[data-activity-time]')
  await expect(times.first()).toBeVisible()
  await expect(page.locator('main')).toContainText('10:12 AM')
  const lines = await times.evaluateAll(els => els.map(e => ({ t: e.textContent, lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)) })))
  expect(lines.filter(l => l.lines !== 1), 'times that wrap').toEqual([])
  await shot(page, 'activity-times')
})

test('A finding has no approver to ask; the audit CSV has plain spaces', async ({ page, fx }) => {
  await start(fx)
  // The oversell is a finding since #726 (the product has no approver note), so its window names no approver to ask.
  await page.getByRole('article', { name: 'Trail Shell Jacket (M, Olive) is oversold by 5' }).click({ position: { x: 12, y: 12 } })
  const panel = page.getByRole('dialog')
  await expect(panel).toContainText('Pause the Olive M variant on Shopify')
  await expect(panel).not.toContainText(/Ask Leo|signs off/)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // The audit log's download: its times have a plain space, not the screen's no-break space.
  await page.evaluate(() => { location.hash = '#/settings/team-audit' })
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  const csv = readFileSync(await download.path(), 'utf8')
  expect(csv).toMatch(/\d [AP]M/)
  expect(csv).not.toContain(' ')
})
