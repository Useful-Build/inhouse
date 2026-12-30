// The checks of PR 7 (Pages and windows), shared by the desktop spec (pages-polish.spec.ts) and the phone spec
// (pages-polish-phone.spec.ts): the same scenarios at 1440 and at 390.
import { expect } from '@playwright/test'
import type { Page, TestType } from '@playwright/test'
import { atRest } from './states.js'
import { mockClient } from './support/clients/mock.js'

async function start(page: Page, scenario: string, hash: string) {
  const client = mockClient(page)
  await client.seed({ scenario })
  await client.open(hash)
}
const go = (page: Page, h: string) => page.evaluate(x => { location.hash = x }, h)
const noSideways = (page: Page) => page.evaluate(() => [document.documentElement, document.querySelector('main')!].every(e => e.scrollWidth - e.clientWidth <= 1))
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: `${process.env.VERIFY_DIR ?? 'e2e-artifacts'}/${name}.png`, fullPage: true }) }
const ability = (page: Page, key: string) => page.locator(`[data-ability="${key}"]`)
/** Shopify's page opens on Overview; its tools and their levels are under Permissions. */
const permissions = (page: Page) => page.getByRole('main').getByRole('tab', { name: 'Permissions', exact: true }).click()
const overview = (page: Page) => page.getByRole('main').getByRole('tab', { name: 'Overview', exact: true }).click()
const notice = (page: Page) => page.locator('[data-tool-notice]')

export function pagesPolish(test: TestType<{ page: Page }, object>, size: 'desktop' | 'phone') {
  test(`Tool page (${size}): pausing a tool changes its reads, its notice and the suggestions, and Resume brings them back`, async ({ page }) => {
    await start(page, 'Normal', '#/tools/shopify')
    await permissions(page)
    await expect(ability(page, 'orders_search').getByRole('radio', { name: 'Always allow', checked: true })).toBeVisible()
    await expect(ability(page, 'shopify.order.tag_add').getByRole('radio', { name: 'Ask first', checked: true })).toBeVisible()
    await overview(page)
    await expect(notice(page)).toHaveCount(0)
    // The suggested questions are plain rows: no tool chip in front of each.
    const example = page.locator('[data-try-asking]').first()
    await expect(example).toBeVisible()
    expect((await example.innerText()).trim().startsWith('Shopify')).toBe(false)
    await page.getByRole('button', { name: 'Pause access' }).click()
    await expect(page.locator('[data-tool-status]')).toHaveText('Paused')
    await permissions(page)
    await expect(ability(page, 'orders_search')).toContainText('Paused')
    // An admin's change keeps its switch, so it can be blocked before Shopify is back.
    await expect(ability(page, 'shopify.order.tag_add').getByRole('radio', { name: 'Ask first', checked: true })).toBeEnabled()
    await overview(page)
    // Paused, it claims nothing Inhouse can do now.
    await expect(page.locator('[data-can], [data-try-asking]')).toHaveCount(0)
    await expect(notice(page)).toContainText('Inhouse stopped reading Shopify. Checks and skills that use it leave it out.')
    await expect.poll(() => noSideways(page)).toBe(true)
    await shot(page, `pages-polish-${size}-tool-paused`)
    // The list agrees, then Resume restores the page.
    await go(page, '#/tools')
    await expect(page.locator('[data-tool-row]').filter({ hasText: 'Shopify' })).toContainText('Paused')
    await go(page, '#/tools/shopify')
    await page.getByRole('button', { name: 'Resume access' }).click()
    await permissions(page)
    await expect(ability(page, 'orders_search').getByRole('radio', { name: 'Always allow', checked: true })).toBeVisible()
    await overview(page)
    await expect(notice(page)).toHaveCount(0)
    await expect(page.locator('[data-try-asking]').first()).toBeVisible()
  })

  test(`Tool disconnected (${size}): the page claims no read access, and offers the sign-in`, async ({ page }) => {
    await start(page, 'Tool disconnected', '#/tools/gorgias')
    await expect(notice(page)).toContainText("Inhouse can't read Gorgias until someone signs in again.")
    await expect(notice(page).getByRole('button', { name: 'Sign in again' })).toBeVisible()
    await expect(page.locator('[data-can], [data-try-asking]')).toHaveCount(0)
  })

  for (const scenario of ['First day', 'Loading']) {
    test(`${scenario} (${size}): Routines, Skills, Tools, Usage, Activity and the audit log each show a real state`, async ({ page }) => {
      const errors: string[] = []
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
      page.on('pageerror', e => errors.push(e.message))
      const firstDay = scenario === 'First day'
      await start(page, scenario, '#/routines')
      const main = page.locator('main')
      // Routines: the team's own on day one (none run yet), a waiting note while loading.
      if (firstDay) {
        await expect(page.getByRole('button', { name: 'Morning check', exact: true })).toBeVisible()
        await expect(main).toContainText('Not run yet')
      } else {
        // U-03: a list being read shows its skeleton, never words about it.
        await expect(main.locator('[data-list-loading]')).toBeVisible()
        await expect(page.getByRole('switch')).toHaveCount(0)
      }
      await shot(page, `pages-polish-${size}-routines-${firstDay ? 'first-day' : 'loading'}`)
      // Skills: no "Ideas" heading over nothing.
      await go(page, '#/skills')
      await expect(page.getByRole('radio', { name: 'Skills', exact: true, checked: true })).toBeVisible()
      if (firstDay) await expect(main).toContainText('Ideas for Shopify brands')
      else {
        await expect(main.locator('[data-list-loading]')).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Ideas for Shopify brands' })).toHaveCount(0)
      }
      await shot(page, `pages-polish-${size}-skills-${firstDay ? 'first-day' : 'loading'}`)
      // A suggestion's Create is the Skill Creator in a new chat, asked with the suggestion's own description.
      if (firstDay) {
        await main.getByRole('button', { name: /^Create, / }).first().click()
        await expect(page).toHaveURL(/#\/chats\/new$/)
        await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue(/^Create a skill that [a-z]/)
      }
      // Tools: the list opens with its headings, never an empty frame; while it's read, its skeleton (no Connect offered
      // before it's known which tools are connected).
      await go(page, '#/tools')
      if (firstDay) await expect(page.getByRole('heading', { name: /^Store and shipping/ })).toBeVisible()
      else {
        await expect(main.locator('[data-list-loading]')).toBeVisible()
        await expect(main.getByRole('button', { name: /^Connect, / })).toHaveCount(0)
      }
      // Usage: nothing spent, and the breakdown says so instead of an empty table.
      await go(page, '#/usage')
      await expect(main).toContainText('$0.00')
      await expect(main).toContainText(firstDay ? 'Nothing spent yet. Costs show here once your Inhouse agent starts working.' : 'Still reading your tools. Costs show here once your Inhouse agent has worked.')
      // Activity.
      await go(page, '#/activity')
      if (firstDay) await expect(main).toContainText('Nothing yet. Lines show here once your Inhouse agent starts working.')
      else await expect(main.locator('[data-list-loading]')).toBeVisible()
      // The change history.
      await go(page, '#/settings/team-audit')
      await expect(page.getByRole('heading', { level: 1, name: 'Change history' })).toBeVisible()
      if (firstDay) await expect(main).toContainText('No changes yet.')
      else await expect(main.locator('[data-list-loading]')).toBeVisible()
      await expect.poll(() => noSideways(page)).toBe(true)
      expect(errors, errors.join('\n')).toEqual([])
    })
  }

  test(`Routines (${size}): a run from Run now lands in Last runs with its result, for two routines, and survives a reload`, async ({ page }) => {
    await start(page, 'Normal', '#/routines')
    await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
    // The last run sits on its own line under the chips, and the row fits the screen.
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Morning check', exact: true }) })
    await expect(row).toContainText('Last run today at 7:30 AM · found 5 things')
    await expect.poll(() => noSideways(page)).toBe(true)
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await shot(page, `pages-polish-${size}-routines`)

    for (const [name, result] of [['Morning check', 'found 5 things'], ['Amazon payout check', 'found a $1,240 gap']] as const) {
      await page.getByRole('button', { name, exact: true }).click()
      const sheet = page.getByRole('dialog', { name })
      await expect(sheet).toBeVisible()
      const runs = sheet.getByRole('list', { name: 'Last runs' })
      // The runs load after the sheet opens (route 86): count them once they're there.
      await expect(runs.getByRole('listitem').first()).toBeVisible()
      const before = await runs.getByRole('listitem').count()
      await sheet.getByRole('button', { name: 'Run now' }).click()
      await expect(runs.getByRole('listitem')).toHaveCount(before + 1)
      const runAt = (await runs.getByRole('listitem').first().locator('.tabular-nums').innerText()).trim().replace(/^Today, /, '')
      await expect(runs.getByRole('listitem').first()).toContainText(`Run now · ${result}`)
      // The row agrees with the sheet once it closes.
      await shot(page, `pages-polish-${size}-routine-run-${name.split(' ')[0].toLowerCase()}`)
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(page.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) })).toContainText(`Last run today at ${runAt} · ${result}`)
    }
    await page.reload()
    await page.getByRole('button', { name: 'Amazon payout check', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Amazon payout check' }).getByRole('list', { name: 'Last runs' }).getByRole('listitem').first()).toContainText('Run now · found a $1,240 gap')
  })

  test(`Routines (${size}): with no last-run note a run says plain "Run now", on the row and in the sheet`, async ({ page }) => {
    await start(page, 'First day', '#/routines')
    const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Morning check', exact: true }) })
    await expect(row).toContainText('Not run yet')
    await page.getByRole('button', { name: 'Morning check', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Morning check' })
    await sheet.getByRole('button', { name: 'Run now' }).click()
    const first = sheet.getByRole('list', { name: 'Last runs' }).getByRole('listitem').first()
    await expect(first).toContainText('Run now')
    await expect(first).not.toContainText('Run now ·')
    await page.keyboard.press('Escape')
    await expect(row.getByText(/^Last run today at \d{1,2}:\d\d\s?[AP]M$/)).toBeVisible()
    await expect(row).not.toContainText('Not run yet')
  })

  test(`Morning check (${size}): Last runs shows filled counts, not placeholders`, async ({ page }) => {
    await start(page, 'Normal', '#/routines')
    await page.getByRole('button', { name: 'Morning check', exact: true }).click()
    const runs = page.getByRole('dialog', { name: 'Morning check' }).getByRole('list', { name: 'Last runs' })
    await expect(runs.getByRole('listitem').first()).toBeVisible()
    await expect(runs).not.toContainText(/[{}]/)
  })
}
