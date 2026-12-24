// Stage 1 M4-U2b in the demo, on a phone (390px), in both themes: the tools connected by address (the list, a changed tool's page, one being
// set up), the card for an unreviewed write (the one that must hold up narrow: admins approve on the go) and a script's step in its chat. The
// behavior is src/agent/mock-actions.test.ts and mock.connections.test.ts, with e2e/real/connect-ui.spec.ts and tool-page-ui.spec.ts. It would fail if:
//  - any of them scrolled sideways, clipped a word, or ran a control or a long label past the screen (the long note on the card wraps
//    and is on screen whole);
//  - the card's names didn't stack over their values on a phone, or its two answers didn't both fit (an admin's, and a Member's on the
//    tool marked "members can approve", Stage 2 S-40); the tool page's approvals row ran past the screen;
//  - any state failed axe (WCAG 2.1 A and AA) in light or dark.
// Named screenshots of each state go to the run's artifacts.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test, type Theme } from './support/fx.js'
import { settleAnimations } from './support/settle-animations.js'

const NOTE = 'Hi Maya, your refund of $64.00 for order 4807 has gone back to your card. It should show in 3 to 5 working days. Thanks for your patience, and sorry about the torn seam.'

async function start(page: Page, hash: string, theme: Theme) {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme })
  await page.goto('/?demo' + hash)
}
/** axe, no sideways scroll, nothing clipped in a text or control we drew, and a named screenshot. */
async function checked(page: Page, name: string) {
  await settleAnimations(page)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), name).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} scrolls sideways`).toBe(true)
  // A word or a label that runs past its own box is clipped (a long host, an argument's value, a button's words).
  const clipped = await page.locator('main').evaluate(main => [...main.querySelectorAll<HTMLElement>('h1, h2, h3, button, [data-arg-label], [data-arg-value], [data-card-unreviewed], [data-card-tool], [data-tool-notice] p, [data-tool-setup] p, [data-ability] div')]
    .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
    .map(el => `${el.tagName} ${(el.textContent ?? '').slice(0, 40)}`))
  expect(clipped, `${name} has clipped text`).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true })
}
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
const inside = async (page: Page, selector: string) => {
  const width = page.viewportSize()!.width
  for (const box of await page.locator(selector).evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.x, right: r.right } }))) {
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(width)
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`the Tools list holds both tools connected by address, and the changed tool's page says one thing (${theme})`, async ({ page }) => {
    await start(page, '#/tools', theme)
    await expect(page.locator('[data-mcp-row="mcp:larkdesk"]')).toContainText('Connected')
    await expect(page.locator('[data-mcp-row="mcp:ledgerline"]')).toContainText("Didn't connect")
    await inside(page, '[data-mcp-row]')
    await checked(page, `demo-tools-by-address-phone-${theme}`)

    await page.locator('[data-mcp-row="mcp:larkdesk"]').click()
    await expect(h1(page, 'Larkdesk')).toBeVisible()
    await expect(page.locator('[data-tool-notice]')).toContainText('One tool is waiting for a check')
    await page.getByRole('main').getByRole('tab', { name: 'Permissions' }).click()
    await expect(page.locator('[data-permission="update_ticket"]')).toContainText('Hidden')
    await inside(page, '[data-tool-notice], [data-permission]')
    await checked(page, `demo-tool-changed-phone-${theme}`)
  })

  test(`a tool being set up fits a phone: the Admin gets the team's card and its button (${theme})`, async ({ page }) => {
    await start(page, '#/tools/mcp:ledgerline', theme)
    await expect(h1(page, 'Ledgerline')).toBeVisible()
    await expect(page.locator('[data-tool-status]')).toHaveText("Didn't connect")
    await expect(page.locator('[data-tool-setup]')).toContainText("Ledgerline didn't connect")
    await expect(page.locator('[data-tool-setup]').getByRole('button', { name: 'Continue connecting' })).toBeVisible()
    await inside(page, '[data-tool-setup], [data-tool-setup] button')
    await checked(page, `demo-tool-setup-phone-${theme}`)
  })

  test(`the card for an unreviewed write fits a phone: it leads with the inputs as sent, the inputs stack in the panel, the note is whole, and both answers show (${theme})`, async ({ page }) => {
    await start(page, '#/chats/ticket-refund', theme)
    const card = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: 'Close ticket in Larkdesk', exact: true }) })
    await expect(card).toBeVisible()
    // No sentence of ours: the first inputs by name and value as sent, and the rest counted behind Show more.
    await expect(card.locator('[data-card-says]')).toHaveCount(0)
    await expect(card.locator('[data-card-unreviewed]')).toBeVisible()
    await expect(card.locator('[data-arg]')).toHaveCount(2)
    await expect(card.locator('[data-card-more]')).toContainText('and 5 more')
    await card.scrollIntoViewIfNeeded()
    await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve', 'Change something', 'No'])
    await card.getByRole('button', { name: /^Show 5 more/ }).click()
    const rows = page.locator('[data-card-sheet] [data-arg]')
    await expect(rows.first()).toBeVisible()
    // In the panel each name sits over its value, not beside it, and the whole note is there.
    for (const row of (await rows.all()).slice(0, 3)) {
      const [l, v] = await Promise.all([row.locator('[data-arg-label]').boundingBox(), row.locator('[data-arg-value]').boundingBox()])
      expect(l!.y + l!.height).toBeLessThanOrEqual(v!.y + 1)
    }
    await expect(page.locator('[data-card-sheet] [data-arg-value]').nth(2)).toHaveText(NOTE)
    await page.keyboard.press('Escape')
    await inside(page, '[data-action-card], [data-action-card] button')
    await checked(page, `demo-unreviewed-card-phone-${theme}`)
  })

  test(`a script's step in its chat's steps, on a phone (${theme})`, async ({ page }) => {
    await start(page, '#/chats/ticket-refund', theme)
    const line = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps] > button')
    await expect(line).toContainText('Worked for 9s')
    await line.click()
    await expect(line).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('log', { name: 'Conversation' }).locator('[data-steps]')).toContainText('Worked through your data')
    await checked(page, `demo-script-step-phone-${theme}`)
  })
}

test("View as Member on a phone: Larkdesk is marked \"members can approve\", so the same card offers Approve and No, both on screen", async ({ page }) => {
  await start(page, '#/approvals', 'light')
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(panel).toHaveCount(0)
  const card = page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: 'Close ticket in Larkdesk', exact: true }) })
  await expect(card).toBeVisible()
  await expect(card.locator('[data-card-tool]')).toHaveText('Larkdesk')
  await expect(card.locator('[data-card-kicker]')).toHaveText('Needs your approval')
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve', 'Change something', 'No'])
  await inside(page, '[data-action-card], [data-action-card] button')
  await checked(page, 'demo-unreviewed-card-member-phone')
  // The tool's page says it in plain words, inside the screen.
  await page.evaluate(() => { location.hash = '#/tools/mcp:larkdesk' })
  await expect(page.locator('[data-members-approve]')).toContainText('You approve your own changes in Larkdesk.')
  await inside(page, '[data-members-approve]')
  await checked(page, 'demo-members-approve-member-phone')
})
