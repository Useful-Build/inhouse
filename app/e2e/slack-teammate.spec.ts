// Tools > Slack in the demo: an Admin picks a channel and links their account without leaving the page, a Member can only
// link, and the addresses Slack sends a browser to open the page. It would fail if:
//  - a pick, Remove, the switch or a link didn't show at once, or a shared channel could be picked;
//  - the Tools list lost the Slack row while it's off, or showed two;
//  - a Member got the switch, Remove or the picker;
//  - `/tools/slack` opened Today, or how linking ended was said twice, not at all, or stayed in the address;
//  - a task from Slack had a composer, with Slack on or off, or no way on;
//  - the page scrolled sideways at 390 px.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'

async function start(page: Page, fx: Fx) {
  await fx.seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools/slack')
  await expect(page.getByText('Linked as Sam Mercer')).toBeVisible()
}
const row = (page: Page, title: string) => page.locator('[data-slack-row]').filter({ has: page.getByText(title, { exact: true }) })

test('an Admin adds a channel, removes one, links again and turns it off, and Tools keeps one Slack row', async ({ page, fx }) => {
  await start(page, fx)
  await page.getByRole('combobox', { name: 'Add a channel: Choose a channel' }).click()
  const shared = page.getByRole('option', { name: '#supplier-kestrel' })
  await expect(shared).toBeDisabled()
  await expect(shared).toContainText('Shared with another company')
  await page.getByRole('option', { name: '#marketing' }).click()
  await expect(row(page, '#marketing')).toBeVisible()
  await page.getByRole('button', { name: 'Remove #ops' }).click()
  await expect(row(page, '#ops')).toHaveCount(0)

  await page.getByRole('button', { name: 'Unlink' }).click()
  await page.getByRole('button', { name: 'Link Slack' }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Your Slack account is linked' })).toHaveCount(1)
  await expect(page.getByText('Linked as Sam Mercer')).toBeVisible()
  await expect(page).toHaveURL(/#\/tools\/slack$/)

  await page.getByRole('switch', { name: 'Inhouse in Slack' }).click()
  await expect(row(page, 'Answer in Slack')).toContainText("Inhouse doesn't answer in Slack while this is off.")
  await expect(row(page, '#marketing')).toHaveCount(0)
  await page.locator('main').getByRole('button', { name: 'Connectors', exact: true }).click()
  await expect(page.locator('[data-channel-row]')).toHaveText(/Slack.*Off/)
})

test('a task from Slack is asked there, and goes on in a new one while Slack is off', async ({ page, fx }) => {
  await start(page, fx)
  await page.goto('/?demo#/chats/order-note')
  const note = page.locator('[data-slack-reply]')
  await expect(note).toContainText('This task is in Slack. Reply in its thread there.')
  await expect(note.getByRole('button', { name: 'Open Slack' })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.goto('/?demo#/tools/slack')
  await page.getByRole('switch', { name: 'Inhouse in Slack' }).click()
  await page.goto('/?demo#/chats/order-note')
  await expect(note).toContainText("Inhouse isn't on there now")
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await note.getByRole('button', { name: 'New task' }).click()
  await expect(note).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible()
})

test('a Member reads the switch and the channels, and changes only their own link', async ({ page, fx }) => {
  await start(page, fx)
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(row(page, 'Answer in Slack').getByText('On', { exact: true })).toBeVisible()
  await expect(row(page, '#ops')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Inhouse in Slack' })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: /^Add a channel/ })).toHaveCount(0)
  await expect(page.locator('[data-slack-row]').getByRole('button')).toHaveText(['Unlink'])
})

test("the private link opens Slack's page, and a sign-in that came back says how it ended once and leaves the address clean", async ({ page, fx }) => {
  await fx.seed({ scenario: 'Normal' })
  await page.goto('/tools/slack')
  await expect(page.getByRole('heading', { level: 1, name: 'Slack' })).toBeVisible()
  await expect(page).toHaveURL(/\/#\/tools\/slack$/)
  await page.goto('/tools/slack?slack_link=taken')
  await expect(page.locator('[data-toast]').filter({ hasText: 'That Slack account is already linked to someone else on your team.' })).toHaveCount(1)
  await expect(page.getByRole('heading', { level: 1, name: 'Slack' })).toBeVisible()
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/')
})

test('at 390 px nothing scrolls sideways', async ({ page, fx }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page, fx)
  await expect(page.getByRole('combobox', { name: 'Add a channel: Choose a channel' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => [document.documentElement, document.querySelector('main')!].every(e => e.scrollWidth - e.clientWidth <= 1))).toBe(true)
})
