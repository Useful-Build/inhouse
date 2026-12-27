// The runners' warm-up before any spec sends a turn (sandbox-test-deploy.yml's pr-code):
// drain, wait until nothing is live, starting or ending, warm up every 5 s until 200, then undrain only if the drain is
// still on. Signed as the test build's release service with pr-code's test-issuer key, through the PR's own helpers:
//   node <main checkout>/app/scripts/sandbox/warm.mjs <the PR's app folder>     (TEST_ISSUER_PRIVATE_JWK_FILE, BASE_URL)
// main's code (pr-code checks this folder out from the dispatched commit beside the PR), so a PR from before a change
// here still gets it. Node builtins only: main's checkout has no node_modules.
//
// A fresh deployment can answer its first requests with a 5xx, or not at all, and the same head goes green on the next
// dispatch. So the first drain is polled until it answers 200, with a deadline, and the
// deadline fails with the last answer as its reason. A 4xx is the call itself being wrong (sign-in, access), never a
// slow start, so it fails at once. Every answer is printed, and each phase's time. While two Worker versions roll out
// after a deploy, the settle, undrain and DELETE calls (askPastEdge) also re-ask on an edge page, no answer, or the
// Worker's own `500 {"error":{"code":"unknown"}}`; any other JSON code is a definite answer and fails at once.
//
// Every phase has a deadline, and each call's own timeout is capped at the time left before it (never under
// `minCallMs`), so a hung call can't carry a phase past its deadline. The deadlines sum to well under the step's
// timeout-minutes (warm.test.mjs holds the worst case): the step always ends with its reason, never killed without one.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const LIMITS = Object.freeze({ firstDrainMs: 90_000, settleMs: 120_000, warmMs: 540_000, undrainMs: 30_000, callMs: 180_000, minCallMs: 1_000, everyMs: 5_000 })

export class WarmError extends Error {}

/**
 * A 5xx whose body isn't JSON: usually the edge's page, a deploy not reachable yet. A crash outside our handler looks
 * the same (Cloudflare's own error page), so it is polled too and fails at the deadline with its last answer.
 */
const isEdgePage = a => {
  if (a.status < 500) return false
  try { JSON.parse(a.body); return false } catch { return true }
}

/** The Worker's own catch around a `BrandAgent` call that threw while two versions roll out for about 40 s after a deploy. */
const isUnknown500 = a => {
  if (a.status !== 500) return false
  try {
    const body = JSON.parse(a.body)
    return body?.error?.code === 'unknown'
  } catch {
    return false
  }
}

/** Whether an answer is rollout noise to ask again for: no answer, an edge page, or exactly the rollout's 500 unknown. */
const isRolloutNoise = a => a.error !== undefined || isEdgePage(a) || isUnknown500(a)

/** What a re-asked answer was, for the deadline's error. */
const noiseOf = a => (a.error !== undefined ? 'no answer' : isUnknown500(a) ? 'the rollout 500 unknown' : 'an edge page')

/** An answer for the log. An error page is shown by its `<title>` (Cloudflare's error code): it sits past any short cut of the body. */
const show = a => {
  if (a.error) return `no answer (${a.error})`
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(a.body)?.[1].replace(/\s+/g, ' ').trim()
  return title ? `${a.status} page titled "${title.slice(0, 200)}"` : `${a.status} ${a.body.slice(0, 200)}`
}

/**
 * `call(method, path, timeoutMs)` answers `{ status, body }` within `timeoutMs` or throws (a network error, the timeout);
 * `wait(ms)` and `now()` are the clock; `log(line)`. Returns each phase's time in ms. Throws WarmError with the reason.
 */
export async function warm({ call, wait, now, log, limits = LIMITS }) {
  const start = now()
  let mark = start
  const times = {}
  const phase = name => {
    const t = now()
    times[name] = t - mark
    log(`phase ${name}: ${((t - mark) / 1000).toFixed(1)} s`)
    mark = t
  }
  // One call, its timeout capped at the time left before the phase's deadline `by`.
  const ask = async (method, path, by) => {
    let a
    try {
      a = await call(method, path, Math.max(limits.minCallMs, Math.min(limits.callMs, by - now())))
    } catch (err) {
      a = { status: 0, body: '', error: err?.message ?? String(err) }
    }
    log(`${method} ${path}: ${show(a)} (${now() - start} ms)`)
    return a
  }
  // `ask`, asked again every `everyMs` while the answer is rollout noise (no answer, an edge HTML 500 for about 40 s after
  // a deploy while two Worker versions roll out, or the Worker's own JSON 500 unknown), until the phase's deadline `by`.
  // Any other answer is returned as it is, for the caller to judge: another JSON code or a 4xx stays fatal at once.
  const askPastEdge = async (method, path, by, what) => {
    for (;;) {
      const a = await ask(method, path, by)
      if (!isRolloutNoise(a)) return a
      if (now() + limits.everyMs > by) throw new WarmError(`${what}: ${noiseOf(a)} until the phase's deadline (the last: ${show(a)})`)
      await wait(limits.everyMs)
    }
  }

  // 1. The first drain, until 200.
  const drainBy = now() + limits.firstDrainMs
  for (let tries = 1; ; tries++) {
    const a = await ask('POST', '/api/ops/drain', drainBy)
    if (a.status === 200) break
    if (a.status >= 400 && a.status < 500) throw new WarmError(`the drain was refused: ${show(a)}`)
    if (now() + limits.everyMs > drainBy) {
      throw new WarmError(`the drain never answered 200 within ${limits.firstDrainMs / 1000} s of its first try (${tries} tries; the last: ${show(a)})`)
    }
    await wait(limits.everyMs)
  }
  phase('first drain')

  // 2. Nothing live, starting or ending.
  const settleBy = now() + limits.settleMs
  for (;;) {
    const a = await askPastEdge('GET', '/api/ops/drain', settleBy, 'the drain state')
    if (a.status !== 200) throw new WarmError(`the drain state was refused: ${show(a)}`)
    const s = JSON.parse(a.body)
    if (s.live === 0 && s.starting === 0 && s.ending === 0) break
    if (now() + limits.everyMs > settleBy) throw new WarmError(`runs still in flight ${limits.settleMs / 1000} s after the drain (${show(a)})`)
    await wait(limits.everyMs)
  }
  phase('settle')

  // 3. Warm-up until 200; 503 means the runners aren't ready yet, and so does an edge page (HTML 500s
  // the Worker never logged, seconds after the deploy). A JSON answer other than 503 is the Worker's own fault.
  const warmBy = now() + limits.warmMs
  for (;;) {
    const a = await ask('POST', '/api/ops/warmup', warmBy)
    if (a.status === 200) break
    if (a.status !== 503 && !isEdgePage(a)) throw new WarmError(`the warm-up answered ${show(a)}, not 200, not the 503 that means the runners aren't ready yet and not an edge page`)
    if (now() + limits.everyMs > warmBy) throw new WarmError(`no warm-up 200 within ${limits.warmMs / 1000} s (the last: ${show(a)})`)
    await wait(limits.everyMs)
  }
  phase('warm-up')

  // 4. Undrain only if the drain is still on.
  const undrainBy = now() + limits.undrainMs
  const after = await askPastEdge('GET', '/api/ops/drain', undrainBy, 'the drain state')
  if (after.status !== 200) throw new WarmError(`the drain state was refused: ${show(after)}`)
  if (JSON.parse(after.body).drainingUntilMs != null) {
    const u = await askPastEdge('DELETE', '/api/ops/drain', undrainBy, 'the undrain')
    if (u.status !== 200) throw new WarmError(`the undrain was refused: ${show(u)}`)
  }
  phase('undrain')
  log(`runners ready ${now() - start} ms after the step started`)
  return times
}

/** The signed `call` against the deployment, from the PR's own issuer helpers in `appDir`. */
async function signedCall(appDir) {
  const { mintService } = await import(pathToFileURL(resolve(appDir, 'server/auth/test-issuer-mint.ts')).href)
  const { appOrigin, testAccessConfig } = await import(pathToFileURL(resolve(appDir, 'e2e/support/test-build/issuer.ts')).href)
  const access = testAccessConfig()
  const aud = access.aud
  const clientId = Object.entries(access.serviceTokens).find(([, name]) => name === 'release')?.[0]
  if (!clientId) throw new WarmError('the test build has no release service token')
  const file = process.env.TEST_ISSUER_PRIVATE_JWK_FILE
  if (!file) throw new WarmError('TEST_ISSUER_PRIVATE_JWK_FILE is not set')
  const key = JSON.parse(readFileSync(file, 'utf8'))
  const origin = appOrigin()
  return async (method, path, timeoutMs) => {
    const headers = { 'Cf-Access-Jwt-Assertion': await mintService({ key, aud, clientId }) }
    if (method !== 'GET') Object.assign(headers, { Origin: origin, 'content-type': 'application/json' })
    const res = await fetch(origin + path, { method, headers, body: method === 'POST' ? '{}' : undefined, signal: AbortSignal.timeout(timeoutMs) })
    return { status: res.status, body: await res.text() }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const appDir = process.argv[2]
  if (!appDir || process.argv.length !== 3) {
    console.log('::error::usage: warm.mjs <the PR app folder>')
    process.exit(2)
  }
  signedCall(appDir)
    .then(call => warm({ call, wait: ms => new Promise(r => setTimeout(r, ms)), now: Date.now, log: line => console.log(line) }))
    .catch(err => {
      console.log(`::error::${err instanceof WarmError ? err.message : `the warm-up failed: ${err?.stack ?? err}`}`)
      process.exitCode = 1
    })
}
