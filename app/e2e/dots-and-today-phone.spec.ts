// UI polish A at 390 px: dots behind the cards, a clean Today, and no logo row in its box (the tools are in "+").
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { skyspaceBehind } from './support/checks.js'

async function start(page: Page, hash: string) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}

async function shot(page: Page, name: string) {
  await atRest(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true })
}

test('Phone: All chats has the plain background, Today has full-shell Skyspace and no logo row, started chat dims Skyspace', async ({ page }) => {
  await start(page, '#/chats/all')
  await expect(page.getByRole('heading', { name: 'All tasks' })).toBeVisible()
  await expect(page.locator('[data-skyspace]')).toHaveCount(0)
  await shot(page, 'all-chats-390')

  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Good morning, Sam.')
  await expect(page.getByText(/Nothing goes out until you approve it/)).toHaveCount(0)
  await skyspaceBehind(page, 'hero', ['.today-card', '[data-composer]'])
  // A phone's box has no logo stack: the tools are in "+".
  await expect(page.getByRole('button', { name: /Tools read in this task/ })).toHaveCount(0)
  await shot(page, 'today-390')

  // A chat with messages dims Skyspace softly behind messages.
  await page.goto('/?demo#/chats')
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible()
  await expect(page.locator('[data-chat-msg]').first()).toBeVisible()
  await skyspaceBehind(page, 'subtle', ['[data-chat-msg]', '[data-composer]'])
  await shot(page, 'chat-390')

  // An empty new chat keeps the hero Skyspace.
  await page.goto('/?demo#/chats/new')
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  await skyspaceBehind(page, 'hero', ['[data-composer]'])
})

test('Phone pages: every other page has no Skyspace layer, so nothing can sit under a card', async ({ page }) => {
  for (const [name, hash] of [['library', '#/library'], ['approvals', '#/approvals'], ['routines', '#/routines'], ['activity', '#/activity'], ['tools', '#/tools'], ['skills', '#/skills'], ['usage', '#/usage'], ['settings', '#/settings/you-general']]) {
    await page.goto('/?demo' + hash)
    await expect(page.locator('main')).toBeVisible()
    await expect(page.locator('[data-skyspace]')).toHaveCount(0)
    await shot(page, `${name}-390`)
  }
})
