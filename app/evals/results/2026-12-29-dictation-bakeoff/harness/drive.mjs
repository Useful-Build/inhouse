// Drives the browser bench in the installed Chrome, headless, and waits for the page to post its results.
const { chromium } = await import(process.env.PLAYWRIGHT_MJS ?? new URL('../../../../node_modules/playwright/index.mjs', import.meta.url).href)
const url = process.argv[2]
const browser = await chromium.launch({ headless: true, channel: 'chrome' })  // the installed Google Chrome: what users run
const page = await browser.newPage(); page.on('console', m => console.log('page:', m.text())); page.on('pageerror', e => console.log('pageerror:', e.message))
await page.goto(url)
await page.waitForFunction(() => window.__done === true, null, { timeout: 3_000_000, polling: 5000 })
console.log(await page.textContent('#log')); await browser.close()
