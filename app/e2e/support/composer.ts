// The composer's model pick and the watchers for its morph, shared by the specs that drive it.
import type { Page } from '@playwright/test'
import { atRest } from '../states.js'
import { expect } from './fx.js'

/** Picks Fast for the next turn (the scripted model answers only Fast), from the model button or, on a phone, the + menu. */
export async function pickFast(page: Page): Promise<void> {
  const modelMenu = page.getByRole('button', { name: /^Model:/ })
  const plusMenu = page.getByRole('button', { name: 'Attach, tools and model' })
  // The composer draws once the chat is read, so an immediate visibility check would race it.
  await expect(modelMenu.or(plusMenu), 'the composer shows neither a "Model: ..." button nor an "Attach, tools and model" button').toBeVisible({ timeout: 60_000 })
  if (await modelMenu.isVisible()) await modelMenu.click()
  else await plusMenu.click()
  // A computer's switch has its modes as radios; the phone's "+" menu lists them as menu items.
  await page.getByRole('radio', { name: 'Fast', exact: true }).or(page.getByRole('menuitemradio', { name: /^Fast/ })).click()
  await page.keyboard.press('Escape')
}

const box = (page: Page) => page.locator('[data-composer]')

/** The box's height once its morph has finished. */
export async function composerHeight(page: Page) { await atRest(page); return (await box(page).boundingBox())!.height }

/** Records every `data-composer-flex` change on the composer during one control flow. */
export async function watchQuiet(page: Page) {
  await box(page).evaluate(el => {
    const seen: string[] = []
    ;(window as unknown as { seenQuietFlex: string[] }).seenQuietFlex = seen
    new MutationObserver(() => seen.push(el.getAttribute('data-composer-flex') ?? '')).observe(el, { attributes: true, attributeFilter: ['data-composer-flex'] })
  })
}
export const seenQuietFlex = (page: Page) => page.evaluate(() => (window as unknown as { seenQuietFlex: string[] }).seenQuietFlex)

/** The pill at rest during a quiet control flow: 56px high, the hint line live and never a frame open. */
export async function expectQuietRest(page: Page) {
  await expect(box(page)).toHaveAttribute('data-composer-flex', 'rest')
  await expect.poll(() => composerHeight(page)).toBe(56)
  await expect(page.locator('[data-ring-hint]')).toHaveJSProperty('inert', false)
  expect(await seenQuietFlex(page), 'never flickered open').toEqual([])
}
