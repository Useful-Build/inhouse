import type { Page } from '@playwright/test'

/**
 * Parks the pointer where it hovers nothing: the window's top right corner, over the page's top edge. Not 0,0: on
 * desktop that corner is inside the sidebar, whose rows wake (turn from quiet to ink) while the pointer is in it, so
 * every shot would show the woken sidebar instead of the resting one. A page's own pointer starts at 0,0 too.
 */
export async function pointerAway(page: Page) {
  await page.mouse.move(page.viewportSize()!.width - 1, 0)
}
