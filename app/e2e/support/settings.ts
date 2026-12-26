// What the Settings specs share.
import type { Page } from '@playwright/test'
import { expect } from './fx.js'

export const main = (page: Page) => page.getByRole('main')
export const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
export const goTo = (page: Page, tab: string) => page.evaluate(t => { location.hash = `#/settings/${t}` }, tab)

/** Reset demo (Act and Normal come back, Today opens). */
export async function resetDemo(page: Page) {
  await page.getByRole('button', { name: /Demo switches/ }).click()
  const switches = page.getByRole('dialog', { name: 'Demo switches' })
  await switches.getByRole('button', { name: 'Reset demo' }).click()
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText('things need you today')
  await page.getByRole('button', { name: 'Close demo switches' }).click()
}
