// `npm run lint` (so `ci`): app/quarantine.json keeps the lane's terms (scripts/quarantine.mjs): at most 5 entries, none
// past its expiry or kept more than 3 working days, none on the do-not-touch list, each naming a Playwright test that
// exists. Usage: node scripts/check-quarantine.mjs [file] [today]; build-support/quarantine.test.ts passes both.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveQuarantine } from './quarantine.mjs'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = process.argv[2] ?? join(appDir, 'quarantine.json')
const today = process.argv[3] ?? new Date().toISOString().slice(0, 10)
try {
  const entries = liveQuarantine(file, today, appDir)
  console.log(`quarantine: ${entries.length} of 5 entries, none expired`)
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
}
