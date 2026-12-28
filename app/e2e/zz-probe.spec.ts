import { test } from './csp.js'
import { openState, STATES } from './states.js'

test('probe handled', async ({ page }) => {
  await page.addInitScript(() => {
    const log: string[] = []
    ;(window as unknown as { __log: string[] }).__log = log
    let last = ''
    const tick = () => {
      const r = (sel: string) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? [Math.round(b.top), Math.round(b.height)] : null }
      const now = JSON.stringify({ header: r('[data-today-header]'), side: r('[data-today-side]'), banner: r('[data-today-header] [role=alert]'), middle: r('[data-today-middle]'), panel: r('[data-today-view]'), sw: r('[data-today-switch]'), view: document.querySelector('[data-today-view]')?.getAttribute('data-today-view'), composer: r('[data-composer]') })
      if (now !== last) log.push(`${Math.round(performance.now())} ${last = now}`)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await openState(page, STATES.find(s => s.name === 'act-today-handled')!, 'light')
  await page.waitForTimeout(1500)
  console.log((await page.evaluate(() => (window as unknown as { __log: string[] }).__log)).join('\n'))
})
