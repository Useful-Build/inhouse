// The real client's "was signed in" hint (src/shell/start-screen.ts SIGNED_IN_KEY): one flag in this browser, set once the
// app shows for a signed-in member. With it a reload paints the shell's frame while the first read is in flight.
import type { Page } from '@playwright/test'

const HINT = 'inhouse.ui.signedIn'

/** The hint as stored (read in the page): '1', or null when none is. */
export const storedSignedInHint = (page: Page): Promise<string | null> => page.evaluate(k => localStorage.getItem(k), HINT)

/** Leaves the hint in the page's browser, as a signed-in visit would. The page must be on the app's origin. */
export async function storeSignedInHint(page: Page): Promise<void> {
  await page.evaluate(k => localStorage.setItem(k, '1'), HINT)
}

/** The hint is there before the page's first script, in every document it loads: a browser that was signed in. */
export async function startSignedInHint(page: Page): Promise<void> {
  await page.addInitScript(k => localStorage.setItem(k, '1'), HINT)
}
