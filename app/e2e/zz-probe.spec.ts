import { test } from './csp.js'
import { openState, STATES } from './states.js'

for (const name of ['act-today-paused', 'act-quiet-day']) {
  test(`probe ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      const log: string[] = []
      ;(window as unknown as { __log: string[] }).__log = log
      let last = ''
      const tick = () => {
        const h = document.querySelector('[data-today-header]')
        const banner = document.querySelector('main [role=alert]')
        const now = JSON.stringify([h && Math.round(h.getBoundingClientRect().top), h?.querySelector('h1')?.textContent, !!banner, banner?.parentElement?.parentElement && Math.round(banner.parentElement.parentElement.getBoundingClientRect().height), !!document.querySelector('[data-today-frame]'), document.querySelector('[data-today-view]')?.getAttribute('data-today-view'), !!document.querySelector('[data-bar]')])
        if (now !== last) log.push(`${Math.round(performance.now())} ${last = now}`)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await openState(page, STATES.find(s => s.name === name)!, 'light')
    await page.waitForTimeout(1500)
    console.log(name, (await page.evaluate(() => (window as unknown as { __log: string[] }).__log)).join('\n'))
  })
}
