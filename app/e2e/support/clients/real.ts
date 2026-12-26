// The real client's side of the spec fixtures, beside clients/mock.ts: signing in on the test build as one of the
// seeded people (server/seed/brand.ts, W2) and opening the app there. The `real` project's specs and the ship spec in
// test-build mode use it, so none of them knows the test issuer or the seed's subjects.
// Access sets `Cf-Access-Jwt-Assertion` on each request it lets through; here the browser context sets it on every one
// (`extraHTTPHeaders`, so a spec that leaves the app's origin would send it there too: none does). The token is the
// test issuer's, for the app the page will open, and lasts 10 minutes: sign in per test.
import type { BrowserContext, Page, Response, Route } from '@playwright/test'
import { SEED_PEOPLE } from '../../../server/seed/brand.ts'
import { appOrigin, signIn } from '../test-build/issuer.js'

/** The seeded people on the app, with the names and emails the seed gave them: an Admin and two Members. */
export const people = SEED_PEOPLE

export type Who = keyof typeof SEED_PEOPLE

/** Signs the context in as `who`: every request it makes from now on carries their token. Replaces an earlier sign-in. */
export async function signInAs(context: BrowserContext, who: Who): Promise<void> {
  await context.setExtraHTTPHeaders(await signIn(SEED_PEOPLE[who].subject))
}

/** Where the app is: `http://brand.localhost:<port>`. */
export const originFor = (_who: Who): string => appOrigin()

/** Opens the app as `who` at a route ("#/settings"). The context must be signed in as them (`signInAs`). */
export function open(page: Page, who: Who, hash = ''): Promise<Response | null> {
  return page.goto(`${originFor(who)}/${hash}`)
}

/** The app's saved UI session (src/state/store-session.ts), as stored: read in the page. Null when none is saved. */
export const storedSession = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem('inhouse.ui.session.v1'))

/** The sidebar is collapsed to its rail before the page's first script (src/state/store-navigation.ts keeps it per browser). */
export async function startCollapsed(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('inhouse.ui.sidebar.v1', 'collapsed'))
}

/** Holds every `/api/me` from now on until the returned function is called; each is then answered by `answer`. */
export async function holdMe(page: Page, answer: (route: Route) => Promise<void> = route => route.continue()): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await answer(route) })
  return release
}
