// Ship spec for Inhouse in Slack, on the demo build at 1440x900: what a person sees inside Inhouse. Slack's own side (the
// thread, its cards, a file) has no demo, so the live QA reel on house shows it. Each test is titled `S<n>: ...` (the card
// before its clip). slack-teammate.spec.ts checks the same screens in depth; this one is made to be watched, so it rests
// the pointer (`look`) on what matters.
import { expect, test, type Fx } from '../support/fx.js'
import type { Locator, Page } from '@playwright/test'

const main = (page: Page) => page.getByRole('main')
const row = (page: Page, title: string) => page.locator('[data-slack-row]').filter({ has: page.getByText(title, { exact: true }) })
const look = (at: Locator) => at.hover()

async function start(page: Page, fx: Fx, hash: string) {
  await page.emulateMedia({ colorScheme: 'light' })
  await fx.seed({ scenario: 'Normal', theme: 'light', demo: { ambient: 'Off' } })
  await page.goto(`/?demo${hash}`)
}

test('S1: Slack sits in your tools. An admin picks the channels Inhouse works in', async ({ fx, page }) => {
  await start(page, fx, '#/tools')
  await page.locator('[data-channel-row]').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Slack' })).toBeVisible()
  await look(row(page, 'Answer in Slack'))
  await page.getByRole('combobox', { name: 'Add a channel: Choose a channel' }).click()
  await expect(page.getByRole('option', { name: '#supplier-kestrel' })).toContainText('Shared with another company')
  await page.getByRole('option', { name: '#marketing' }).click()
  await expect(row(page, '#marketing')).toBeVisible()
  await look(row(page, '#marketing'))
  await look(row(page, 'In channels'))
})

test('S2: Each person links their own Slack account once', async ({ fx, page }) => {
  await start(page, fx, '#/tools/slack')
  await page.getByRole('button', { name: 'Unlink' }).click()
  await look(row(page, 'Link your Slack account'))
  await page.getByRole('button', { name: 'Link Slack' }).click()
  await expect(page.getByText('Linked as Sam Mercer')).toBeVisible()
  await look(row(page, 'Linked as Sam Mercer'))
})

test('S3: A task asked in Slack is here too, and goes on in its thread', async ({ fx, page }) => {
  await start(page, fx, '#/today')
  await page.getByRole('group', { name: 'Recent tasks' }).getByRole('button', { name: 'Order 4601 and its note', exact: true }).click()
  const note = page.locator('[data-slack-reply]')
  await expect(note).toContainText('This task is in Slack. Reply in its thread there.')
  await look(main(page).getByRole('log', { name: 'Conversation' }).getByText('Refund this order.'))
  await look(note.getByRole('button', { name: 'Open Slack' }))
})
