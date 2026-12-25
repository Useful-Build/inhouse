// What the ship specs share: one browser context per person, the loaded app, requests from inside a page.
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { originFor, signInAs } from './clients/real.js'
import type { Who } from './clients/real.js'
import { settleAnimations } from './settle-animations.js'
import { expect, test } from './test-build/index.js'

export const phone = () => test.info().project.name === 'ship-phone'

/** Waits for menus and windows to finish their finite animations, then attaches a screenshot named by the item. */
export async function shot(page: Page, name: string) {
  // The words of an answer are revealed over about a second (reveal.ts) and the log is busy until they are all there: shoot the finished answer.
  await expect(page.locator('[role="log"][aria-busy="true"]')).toHaveCount(0)
  await settleAnimations(page)
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' })
}

/** Waits for the app to have loaded for whoever the context is signed in as: the sidebar's account button, or Menu on a phone. */
export async function ready(page: Page) {
  if (phone()) await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible()
  else await expect(page.getByRole('button', { name: /, account and settings$/ })).toBeVisible()
}

// One browser context per person, so a second person's tab never shares the first one's sign-in header. The test's own
// `context` and `page` are the first person; a spec that opens others calls this once, so they close after each test.
const opened: BrowserContext[] = []
export function closeOpenedAfterEach() {
  test.afterEach(async () => { for (const c of opened.splice(0)) await c.close() })
}

export async function newContext(browser: Browser, timezoneId?: string): Promise<BrowserContext> {
  const { viewport, hasTouch, isMobile, userAgent, deviceScaleFactor } = test.info().project.use
  const context = await browser.newContext({ viewport, hasTouch, isMobile, userAgent, deviceScaleFactor, ...(timezoneId ? { timezoneId } : {}) })
  opened.push(context)
  return context
}

export async function openAs(context: BrowserContext, page: Page, who: Who, hash = '') {
  await signInAs(context, who)
  await page.goto(`${originFor(who)}/${hash}`)
  await ready(page)
}

/** A new tab for someone, loaded. */
export async function pageFor(browser: Browser, who: Who, hash = '', timezoneId?: string): Promise<Page> {
  const context = await newContext(browser, timezoneId)
  const page = await context.newPage()
  await openAs(context, page, who, hash)
  return page
}

/** A request from inside the page: same origin, so it carries the page's sign-in and its Origin (the API refuses a write without it). */
export async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return page.evaluate(async ([m, p, b]) => {
    const res = await fetch(p as string, { method: m as string, ...(b === null ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }) })
    return { status: res.status, json: await res.json().catch(() => null) }
  }, [method, path, body ?? null] as const)
}
