// A returning visitor keeps their demo: the browser storage that main's build wrote before the agent seam -- a started
// chat, a draft, the model pick and an approval mid-hold -- opens on the new build with all of it intact.
// The fixture is e2e/support/fixtures/demo-storage-pre-seam.json.
import { readFileSync } from 'node:fs'
import { expect, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { frontCard, ringCards, turnTo } from './support/today-ring.js'

type Stored = Record<string, string>
const stored: Stored = JSON.parse(readFileSync(new URL('./support/fixtures/demo-storage-pre-seam.json', import.meta.url), 'utf8'))
const parsed = Object.entries(stored).map(([key, value]) => ({ key, value, json: JSON.parse(value) as Record<string, any> }))
// The demo's own state is the entry that carries the demo clock's zero; the rest (the session, the runs) are written as they were.
const demoEntry = parsed.find(e => 'demoStartedAt' in e.json)
const demoState = demoEntry?.json as Record<string, any>
const rest = parsed.filter(e => e !== demoEntry)
const session = parsed.map(e => e.json).find(j => Array.isArray(j.started)) as {
  started: { id: string; title: string }[]
  chats: Record<string, { extras: { role: string; text?: string; part?: { type: string; text?: string; table?: { summary: string } } }[] }>
  drafts: Record<string, { text: string }>
  modelSel: string
}

/** Writes the fixture's other entries before the app loads, once per tab (a reload keeps what the page saved). */
const restore = (entries: [string, string][]) => {
  if (sessionStorage.getItem('upgrade-restored')) return
  for (const [k, v] of entries) localStorage.setItem(k, v)
  sessionStorage.setItem('upgrade-restored', '1')
}

const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })

test('A demo stored by the build before the seam opens with its chat, draft and model pick intact, and drops the approval of what is now a finding', async ({ fx, page }) => {
  expect(demoEntry, 'the fixture holds the demo state').toBeDefined()
  const [approvalId, approval] = Object.entries(demoState.approved as Record<string, { ms: number; title: string; by: string; atMin: number }>)[0]
  // The card's aria-label is its problem's title: problem `stock` in src/agent/sample-data/problems.json, which the
  // fixture's approval is for (copied: a spec reads sample data only through `fx`).
  expect(approvalId).toBe('stock')
  const problemTitle = 'Ridge 30L Pack runs out in 9 days'
  const chat = session.started[0]
  const answer = session.chats[chat.id].extras.find(m => m.part?.type === 'text')!.part!.text!
  const table = session.chats[chat.id].extras.find(m => m.part?.type === 'table')!.part!.table!.summary
  const [draftChat, draft] = Object.entries(session.drafts)[0]
  const draftTitle = fx.names.chats.find(c => c.id === draftChat)!.title

  // The page clock starts at the moment the approval was logged and keeps ticking while the page loads, so it is paused
  // as soon as the app is up: the hold (10 s from the approval) is then still pending, and only runFor moves it. If a
  // very slow load let the hold run out before the pause, the held check below fails rather than passes by accident.
  await page.clock.install({ time: approval.ms })
  // The seed carries no demo switches: the restore below writes the fixture's own switches entry, whose ambient is Off.
  // Passing `demo: { ambient: 'Always' }` here would be silently overridden by it, so it isn't passed.
  await fx.seedSaved({}, demoState)
  // After the seed (which clears storage first), so the fixture's other entries stay.
  await page.addInitScript(restore, rest.map(e => [e.key, e.value] as [string, string]))
  await fx.open('#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Good morning, ${fx.names.user.name.split(' ')[0]}.`)
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 100)

  // The model pick.
  const pick = { sonnet: 'Fast' }[session.modelSel] ?? session.modelSel
  await expect(page.getByRole('button', { name: `Model: ${pick}` })).toBeVisible()

  // The started chat, with its answer and table.
  await side(page).getByRole('button', { name: chat.title, exact: true }).click()
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.getByText(answer)).toBeVisible()
  // The table card's code loads on its own, and React waits on a timer before it shows a part that came late: on a paused
  // clock it would never show, so the clock moves a little at each look.
  await expect.poll(async () => { await page.clock.runFor(350); return log.getByText(table).isVisible() }).toBe(true)

  // The draft in the other chat's composer.
  await side(page).getByRole('button', { name: draftTitle, exact: true }).click()
  await expect(page.getByRole('banner')).toContainText(draftTitle)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue(draft.text)

  // The fixture approved the Ridge reorder, which is a finding now (issue 747): its approval is dropped on load, so the card
  // shows its suggestion, nothing is going out, and nothing goes out on the clock.
  await side(page).getByRole('button', { name: 'Today', exact: true }).click()
  await turnTo(page, problemTitle)
  const ridge = frontCard(page)
  await expect(ridge).toContainText('Reorder 600 from Kestrel Supply today')
  await expect(ringCards(page).filter({ hasText: 'going out' })).toHaveCount(0)
  await page.clock.runFor(12_000)
  await expect(ridge).not.toContainText('Approved by')
  expect(Object.keys(((await fx.saved()).demo.sent as Record<string, unknown>) ?? {})).not.toContain(approvalId)
  // The CSP guard's teardown waits one animation frame per page, and a paused fake clock holds animation frames too.
  await page.clock.resume()
})
