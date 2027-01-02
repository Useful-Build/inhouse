// Shared by today-approvals.spec.ts and today-approvals-phone.spec.ts: start the demo, and find any text a card cuts.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { mockClient } from './support/clients/mock.js'
import { requests } from './support/approvals.js'

export async function start(page: Page, hash: string, scenario = 'Normal') {
  const client = mockClient(page)
  await client.seed({ scenario })
  await client.open(hash)
}

/**
 * Text a card cuts, in a Today card, an Approvals card or an agent's action card: any element whose own box clips its content
 * sideways or down (overflow not visible), and any text element whose box sticks out of the card or out of a clipping parent.
 * Hidden skeletons and icon spans are skipped, and so is a long argument value folded behind "Show all" (S-39: its whole text
 * is on the card, only its height is clamped; e2e/real/connected-write-card-ui.spec.ts opens it). A row's text on a card of
 * Approvals' one height may stop at its last line only where the card offers Show all. Also any sideways scroll of the page.
 */
export async function cutText(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  return page.evaluate(() => {
    const cut: string[] = []
    const label = (el: Element) => `<${el.tagName.toLowerCase()}> "${(el.textContent ?? '').trim().slice(0, 48)}"`
    const skip = (el: Element) => !!el.closest('[aria-hidden=true]') || el.classList.contains('ms')
    const clips = (el: Element) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible' }
    for (const root of document.querySelectorAll<HTMLElement>('main article, main [data-draft-card], main [data-action-card], main [data-like-group], main [data-question]')) {
      if (skip(root)) continue
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        if (skip(el)) continue
        const own = Array.from(el.childNodes).some(n => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '')
        const behindShowAll = el.hasAttribute('data-fit') && root.querySelector('[data-show-all]') !== null
        if (clips(el) && !el.hasAttribute('data-arg-folded') && !behindShowAll && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) cut.push(`${label(el)} clipped by its own box: scroll ${el.scrollWidth}x${el.scrollHeight}, client ${el.clientWidth}x${el.clientHeight}`)
        if (!own) continue
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        const bounds = [root]
        if (behindShowAll) continue
        for (let p = el.parentElement; p && p !== root; p = p.parentElement) if (clips(p)) bounds.push(p)
        for (const b of bounds) {
          const c = b.getBoundingClientRect()
          if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1) { cut.push(`${label(el)} sticks out of ${b === root ? 'its card' : `a clipping <${b.tagName.toLowerCase()}>`}`); break }
        }
      }
    }
    const side = [document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth)
    if (side.some(px => px > 1)) cut.push(`page scrolls sideways by ${side}`)
    return cut
  })
}

/** Today's cards, then Approvals' cards (the agent's action cards with them): nothing is cut on either page. */
export async function expectNothingCut(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Good morning, Sam.')
  await expect(page.getByRole('article').first()).toBeVisible()
  expect(await cutText(page), 'Today').toEqual([])
  await page.evaluate(() => { location.hash = '#/approvals' })
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('One at a time')
  expect(await requests(page).count()).toBeGreaterThan(0)
  expect(await cutText(page), 'Approvals').toEqual([])
}
