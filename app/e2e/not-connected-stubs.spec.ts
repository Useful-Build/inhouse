// Buttons that nothing sits behind yet each say so in a toast, in the same sentence: "<What> isn't connected in this
// demo." Google Drive (composer's Attach menu) and Slack (an answer's "Send to Slack").
// The approver's "Ask Leo" button is checked in `sample-data.spec.ts`. Dictation is wired now: e2e/dictation.spec.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash: string, ready: (page: Page) => Promise<void>) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
  await ready(page)
}

/** A page with a title: Today. A chat has none, so it waits for its own answer. */
const titled = (page: Page) => expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()

const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
const composer = (page: Page) => page.locator('[data-composer]')

test('Composer: "From Google Drive" says Google Drive isn\'t connected and attaches nothing', async ({ fx, page }) => {
  await start(page, fx, '#/today', titled)
  const field = page.getByRole('textbox', { name: 'Ask Inhouse' })
  await composer(page).getByRole('button', { name: 'Attach', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: /From Google Drive/ })).toBeVisible()
  await menu.getByRole('menuitem', { name: /From Google Drive/ }).click()
  await expect(toast(page, "Google Drive isn't connected in this demo.")).toBeVisible()
  // Nothing was attached: Send stays off while the field is empty.
  await expect(field).toHaveValue('')
  await expect(composer(page).getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
})

test('Answer menu: "Send to Slack" says Slack isn\'t connected', async ({ fx, page }) => {
  const answer = page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]').filter({ hasText: 'Refund requests rose from 14 last week to 31 this week' })
  await start(page, fx, '#/chats/refunds', () => expect(answer).toBeVisible())
  await answer.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menu', { name: 'Message actions' }).getByRole('menuitem', { name: 'Send to Slack' }).click()
  await expect(toast(page, "Send to Slack isn't connected in this demo.")).toBeVisible()
})
