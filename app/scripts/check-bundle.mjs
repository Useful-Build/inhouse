// The JS budget for Today's first load (production plan P-2). Run after `npm run build`.
// Reads the built index.html, takes its module script and modulepreload links, follows each chunk's static imports
// (dynamic `import()` calls are the lazy routes and don't count), and gzips what the browser needs before Today shows.
// Fails when the total is over BUDGET_KB (default 300, in KiB gzipped): the split measured 226 KB on 2026-11-19
// (247 KB before the split), with about 6% of room then. Raised to 241 on 2026-11-23 (Wasim's OK): blank New chat's
// prompt cards load with the page (+0.7 KB, 240.3 KB, so 0.7 KB of room), because loading them lazily made the composer
// jump on every load. Raised to 252 on 2026-11-25 (Wasim's OK) for the ui-base v2 round (`docs/history/UI_BASE_V2.md`): Today
// and Chats share the entry chunk, so the composer's Input Group and Attachment (+1.3 KB), the thread's Message Scroller
// with `@shadcn/react` and the trace rows load with Today. Streamdown loads on demand, outside it. The final fleet PR
// tightens this to the measured size plus 1 KB. Raised again to 257 the same day (Wasim's OK): the thread (B), steps (C) and
// composer (D) together measured 255.1 KB, and the approval cards (E) add about 1 KB. The final fleet PR measured 256.7 KB,
// so the budget stays at 257 (0.3 KB of room) rather than measured plus 1 KB. Raised to 272 on 2026-11-27 (Wasim's standing
// OK for Stage 1 M3-U, measured plus about 5%): the agent's batch and admins cards render in the chat, which shares the
// entry chunk with Today (the cards' rows, table and words, +2.5 KB; their full list and the demo's sample actions load
// on demand, outside it), measured 259.5 KB. Raised to 279 on 2026-12-05 (Wasim's standing product-owner OK for the night
// of 2026-12-05): the composer's dictation (mic button and hook, +2.1 KB; the recorder and WAV encoder load on the first press)
// and the Today redesign (+3.5 KB net after moving the sample answers out) together measure about 276.8 KB on main's 271.2 KB.
// Raised to 291 on 2026-12-08 (Wasim's OK, "you can increase the limit a little bit"): the app's resizable split
// (react-resizable-panels 4.27.0, via shadcn's Resizable) loads with the shell, so the chat isn't remounted when the side
// panel opens. The first load measured 273.5 KB before the split and 289.8 KB after (+16.3 KB), so 291 is that plus 1.2 KB.
// Raised to 296 on 2026-12-08 (Wasim's OK, for the whole split-view stack): fleet itself grew 2.9 KB that day (271.5 to
// 274.4 KB; most of it the composer's connected tools, which pulled the Tools page's words in, now moved out again), and the
// stack adds the split, then the chat's picture card and file words (the viewers and the picture popup load on demand),
// then the slides card. Measured on fleet with #1101: 291.7 KB with the split, 293.9 KB with the file viewers, 294.6 KB
// with the slides preview, so 296 is that plus 1.4 KB. Raised to 300 on 2026-12-11 (Wasim's standing OK for the UI polish
// milestone): the fleet measured 295.3 KB with the sidebar's search and bell, the palette's tabs and the task wording, and
// the question in the composer adds about 0.9 KB (its question view loads on demand). Raised to 302 the same day (same OK):
// the fleet grew with the tool switches, live updates and connect pop-up, and the demo's saved connections (kept across a
// reload, so read with the first load) put it at 300.4 KB, with two fixes still to land. Tightened to 301.4 by the final
// fleet PR: the whole fleet measured 300.4 KB, plus 1 KB.
// Raised to 304 on 2026-12-11 (Wasim's standing OK for the Smooth UI milestone): its PRs start at 301.3 to 301.6 KB
// (the saved session's member check and sign-out cleanup alone measure 301.6), and the open path still has to start the
// chat read at boot and keep a view memory. The final fleet PR tightens it to the measured size plus 1 KB.
// Raised to 306 on 2026-12-11 (Wasim's standing OK for the Smooth UI milestone): F measures 304.0 KB in CI, and the
// session fix after it, the fleet review's fixes, the milestone review's must-fix and G each add a little. It is the real
// UX code of the Smooth UI items loading with Today. The fleet's final PR tightens it to the measured size plus 1 KB
// before it merges to main.
// Raised to 307 on 2026-12-12 (Wasim's standing OK for the Agent end to end milestone): the multi-question card measures
// 306.1 KB in CI (the composer's question stepper and its answer words load with Today, as the one-question card did).
// The fleet's final PR tightens it to the measured size plus 1 KB.
// Raised to 308 on 2026-12-13 (Wasim's standing OK for the Bug fixes 2 milestone): the fleet's chat polish (the folded
// approval's Show details, the first-frame steps row, the member-change reload) loads with Today, and the fleet review's
// reload fix puts it at 307.0 KB in CI. The fleet's final PR measured the whole fleet, with main merged in, at 307.0 KB,
// so the budget stays at 308: measured plus 1 KB.
// Raised to 310 on 2026-12-13 (UI polish 2, Wasim's OK): the sidebar rows' marks (the Needs you pill, the
// finished-not-read dot and the browser's record of it) load with Today, at 309.0 KB in CI. Measured plus 1 KB.
// Raised to 312 on 2026-12-13 (Wasim's standing OK for the Connectors and tools milestone): tool icons in chat and
// composer plus the connect dialog fallback frame, idle/hover warmConnections, and chat ConnectBody bfcache restore
// add ~1.5 KB to Today's initial load on top of main's 309.0 KB (~310.5 KB in CI). Measured plus ~1.5 KB.
// Raised to 313 on 2026-12-14 (Wasim's standing OK for the Tools, skills and polish milestone): New Task's own
// refresh frame (the shell's fallback draws the page it will show, not the Library's look) and the composer's red
// Stop token load with Today, at 312.2 KB in CI. Measured plus ~1 KB; the fleet's final PR re-measures it.
// Raised to 316 while the same fleet's last wave lands (the bell's read marks, the server's not-read mark and the
// tool pages' notices measure 312.4 to 312.7 KB each on their own). Tightened to 315 by the fleet's final PR: the whole
// fleet measured 313.7 KB in CI, plus 1 KB (rounded up to the whole KB).
// Raised to 327.5 by the Today and New Task redesign fleet (the orchestrator's standing OK from Wasim, a Lane 4 item):
// the composer that opens, the ring's frame, header and dock, and the small wrappers that load the card fan and the
// no-card scenes on demand stay with Today. The whole fleet measured 326.5 KB in CI, plus 1 KB. Raised to 329.5 by the
// fleet's review fixes: the scenes' header words (scene-head.ts) and the scene pick (`sceneOf`, now in today.ts), the
// readable-tools helper (`vendorTools` in derive.ts), Ask Inhouse's short question and its facts, the poll while a check
// runs and the store's send that keeps Today load with Today, at 328.5 KB in CI, plus 1 KB.
// Raised to 335 on 2026-12-15 (Wasim's OK, Proactive routines Wave 4): Today's To do / Handled today switch, multi-step
// undo state, 4-dot header, role-aware skipped-tool rows, multi-logo cards and updated scenes measure 331.8 KB in CI
// (+3.3 KB net, no new library); 335 gives room for Wave 4B/4C shared entry-chunk pieces and tightens to measured + 1 KB
// on the final fleet PR into main.
// Raised to 338 on 2026-12-16 (Wasim's pre-approved OK of up to +3 KB, UI polish 3): the working line's dots
// (WorkDots and its CSS moves) took Today's first load to 335.5 KB in CI, and the composer's rest chip and Today's fit
// hook land with Today in the same fleet. Tightens to measured + 1 KB on the fleet PR into main.
// Raised to 342 the same day (Wasim's standing OK for UI polish 3): the tools menu's Reconnect loads its sign-in lazily,
// which made Rollup split the agent client out of the store chunk and the step words out of chat-codes (+2 KB of
// chunk overhead, 337.2 KB; 339.6 KB once the composer's rest states landed), and the plain step words, the helper
// finding's contract and the helper rows still land. Tightens to measured + 1 KB on the fleet PR into main.
// Set to 344.6 on 2026-12-18 (Wasim's standing OK for "Routines that catch real problems"): the store check's run
// report, its switched-off tools (Today's filter, the setting's rule, the receipt's off rows and each run's own list)
// and the Library delete card's helpers load with Today. The fleet's final fixes measured 343.6 KB in CI, plus 1 KB.
// Set to 346.8 on 2026-12-18 (Wasim's OK of 2026-12-17 for Media and links from connected tools, and his overnight
// standing OK): on top of the above, the chat's video card, the paging between an answer's pictures and videos (the
// lightbox library loads on the first open, outside it) and the clickable tool links load with Today. Main and the
// fleet together measured 345.8 KB in CI, plus 1 KB; its last build measured 345.9 KB, so the budget stays. That is
// 2.2 KB over main's 344.6, inside the 3 KB Wasim approved for this fleet.
// Raised to 348.2 on 2026-12-19 (Wasim's standing OK for the Charts and previews fleet): loading the chart card and
// its drawings on demand made Rollup split the shared `icon` chunk into `icon`, `utils` and `display` (+0.5 KB of chunk
// overhead with no new code on Today), measured 347.2 KB in CI, plus 1 KB. The fleet's final PR re-measures it.
// Raised to 349.3 on 2026-12-20 (Bug fixes 3): a live note before a code mode call drawn in the steps row and the demo's
// chart turn saying one; measured 348.3 KB in CI, plus 1 KB.
// Raised to 351.6 on 2026-12-23 (Wasim's standing OK for the Worth it fleet): the purchase order's words and its table on
// the chat's approval card, with Inhouse in Slack from main beside them; measured 350.6 KB in CI, plus 1 KB.
// Raised to 355 on 2026-12-24 (Wasim's standing OK for the trust audit fleet): its fixes put words a person must read
// before acting into Today's first load (what a bell notice says, a held turn, an approval card's recipients and amount),
// about 0.1 to 0.3 KB each on a fleet that started at 351.3 KB. The fleet's final PR tightens it to the measured size plus 1 KB.
// Raised to 357 on 2026-12-25 (same fleet, second working raise): it measures 354.8 KB, and 355.1 KB with the memory PR,
// with more still to land. The fleet's final PR sets it to the measured size plus 1 KB.
// Set to 356.1 by the fleet's final PR: the whole fleet measured 355.1 KB in CI, plus 1 KB.
// The budget covers Today's first load only: a deep link to a lazy route adds that route's chunk on top. Raise it only on purpose, with the reason.
// DIST overrides the build folder (for trying the script on a fake build).
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = fileURLToPath(new URL('..', import.meta.url))
const budgetKb = Number(process.env.BUDGET_KB ?? 356.1)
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

const html = readFileSync(join(clientDir, 'index.html'), 'utf8')
const fromHtml = [
  ...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g),
  ...html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g),
].map(m => m[1])
if (!fromHtml.length) {
  console.error('check-bundle: index.html names no module script. The build output changed shape.')
  process.exit(1)
}

// `import x from "./a.js"`, `import{a as b}from"./a.js"`, `import"./a.js"`, `export*from"./a.js"`. Not `import("./a.js")`.
const STATIC_IMPORT = /\b(?:import|export)\s*(?:[\w*${},\s]*?\s*from\s*)?["']([^"']+\.js)["']/g

const seen = new Map() // absolute path -> gzip bytes
const queue = fromHtml.map(href => resolve(clientDir, href.replace(/^\//, '')))
while (queue.length) {
  const file = queue.pop()
  if (seen.has(file)) continue
  if (!existsSync(file)) {
    console.error(`check-bundle: ${file} is imported but missing from the build.`)
    process.exit(1)
  }
  const code = readFileSync(file)
  seen.set(file, gzipSync(code, { level: 9 }).length)
  for (const m of code.toString('utf8').matchAll(STATIC_IMPORT)) {
    queue.push(m[1].startsWith('.') ? resolve(dirname(file), m[1]) : resolve(clientDir, m[1].replace(/^\//, '')))
  }
}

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
