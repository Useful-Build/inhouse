// The JS budget for Today's first load (production plan P-2). Run after `npm run build`.
// Reads the built index.html, takes its module script and modulepreload links, follows each chunk's static imports
// (dynamic `import()` calls are the lazy routes and don't count), and gzips what the browser needs before Today shows.
// Fails when the total is over BUDGET_KB, in KiB gzipped. Why it stands where it does (each raise replaces this line):
// 365: main measured 355.4 KB in CI. The room is for the merge queue, which builds several PRs together: set at the
// measured size plus about 1 KB, the budget soon had 0.1 KB left, and PRs that each fit were thrown out as a group for a
// sum about 0.1 KB over. So this ceiling stops steady growth and no longer a few bytes; a check of each PR against its
// base is to take over the fine work.
// The budget covers Today's first load only: a deep link to a lazy route adds that route's chunk on top. Raise it only on purpose, with the reason.
// DIST overrides the build folder (for trying the script on a fake build).
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { firstLoadFiles } from './first-load.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const budgetKb = Number(process.env.BUDGET_KB ?? 365)
if (!Number.isFinite(budgetKb) || budgetKb <= 0) {
  console.error(`check-bundle: BUDGET_KB must be a positive number, got "${process.env.BUDGET_KB}".`)
  process.exit(1)
}

// The Cloudflare Vite plugin writes the client build to dist/client; a plain Vite build writes dist.
const dist = process.env.DIST ? resolve(process.env.DIST) : join(root, 'dist')
const clientDir = [join(dist, 'client'), dist].find(d => existsSync(join(d, 'index.html')))
if (!clientDir) {
  console.error(`check-bundle: no client/index.html or index.html in ${dist}. Run \`npm run build\` first.`)
  process.exit(1)
}

let files
try {
  files = firstLoadFiles(clientDir)
} catch (e) {
  console.error(`check-bundle: ${e.message}`)
  process.exit(1)
}
const seen = new Map(files.map(f => [f, gzipSync(readFileSync(f), { level: 9 }).length])) // absolute path -> gzip bytes

const kb = n => (n / 1024).toFixed(1)
let total = 0
for (const [file, bytes] of [...seen].sort((a, b) => b[1] - a[1])) {
  total += bytes
  console.log(`${kb(bytes).padStart(8)} KB gzip  ${file.slice(clientDir.length + 1)}`)
}
console.log(`${kb(total).padStart(8)} KB gzip  total initial JS for Today (budget ${budgetKb} KB)`)
if (total > budgetKb * 1024) {
  console.error(`check-bundle: ${kb(total)} KB is over the ${budgetKb} KB budget.`)
  process.exit(1)
}
