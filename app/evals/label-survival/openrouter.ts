// Asks OpenRouter for one picture, with the request body the product itself would send (server/model/image-models.ts). Both
// routes the product has end at this address; from a laptop they are one. Only a request turned away for being one too many is
// sent again: any other could be billed twice.
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { sniffType } from '../../shared/files/sniff.ts'
import { billedMicro, picturesOf } from '../../server/model/image-models.ts'
import { askOf, type Item } from './plan.ts'

const IMAGES = 'https://openrouter.ai/api/v1/images'
/** Past the slowest model's own limit in the product (Sunburst, 4 minutes): an answer cut short is paid for and lost. */
const ANSWER_MS = 300_000
const DOWNLOAD_TRIES = 3

/** How long to wait before each new try of a request turned away for being one too many, unless the answer asks for longer. */
const WAITS_MS = [5_000, 15_000, 45_000, 90_000]
/** A longer wait than this isn't sat out: the picture is left for the next start of the run. */
const LONGEST_WAIT_MS = 120_000

/**
 * `micro`: what it cost, in micro-USD. No `bytes`: no picture came, and `why` says so. `again`: it cost nothing and the reason can
 * pass, so it's worth asking for later. `account`: the key or its credits are refused, so every other picture would be too.
 */
export interface Made { bytes: Uint8Array | null; ending: 'jpg' | 'png' | 'webp' | null; micro: number; ms: number; why?: string; again?: true; account?: true }
export type Maker = (item: Item) => Promise<Made>

const ENDINGS: Readonly<Record<string, Made['ending']>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

// https://openrouter.ai/docs/api_reference/errors-and-debugging (read 2026-12-31). One can come under a 200, with its own code.
const ErrorSchema = z.object({ error: z.object({ code: z.unknown().optional(), message: z.unknown().optional(), metadata: z.object({ limit_source: z.unknown().optional() }).nullish().catch(null) }) })

/** What an answer with no picture means. `why` is OpenRouter's own sentence and nothing else: the rest of an error names the account. */
function refusalOf(status: number, answer: unknown) {
  const error = ErrorSchema.safeParse(answer).data?.error
  const code = status === 200 && typeof error?.code === 'number' ? error.code : status
  const limit = error?.metadata?.limit_source ?? undefined
  // Too much out at once for the balance: free again when those are paid for.
  const tooMany = code === 429 || code === 529 || limit === 'openrouter_in_flight_budget'
  const account = !tooMany && (code === 401 || code === 402 || limit !== undefined)
  return {
    why: `${code}: ${typeof error?.message === 'string' ? error.message.slice(0, 200) : 'no message'}`,
    tooMany,
    account,
    /** Timed out on the way, or not an answer we know: it may have been billed. */
    maybeBilled: !tooMany && !account && ([408, 504, 524].includes(code) || error === undefined),
    passes: tooMany || code >= 500,
  }
}

/** Its address is good for a day and costs nothing to ask again. */
async function download(url: string, fetcher: typeof fetch): Promise<Uint8Array> {
  if (!/^(?:https:\/\/|data:image\/)/.test(url)) throw new Error('the picture has no https address')
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetcher(url, { signal: AbortSignal.timeout(60_000) })
      if (!r.ok) throw new Error(`the picture's download answered ${r.status}`)
      return new Uint8Array(await r.arrayBuffer())
    } catch (e) {
      if (tries === DOWNLOAD_TRIES) throw e
    }
  }
}

export const openRouterMaker = (key: string, fetcher: typeof fetch = fetch, wait: (ms: number) => Promise<unknown> = sleep): Maker => async item => {
  /** What the tries before this one were billed: nothing, unless an answer says so. */
  let before = 0
  for (const next of [...WAITS_MS, null]) {
    const { made, retryAfterMs } = await once(item, key, fetcher)
    const micro = before + made.micro
    if (retryAfterMs === null || next === null || retryAfterMs > LONGEST_WAIT_MS) return { ...made, micro }
    before = micro
    // Some way apart, so the lanes don't all come back at the same moment.
    await wait(Math.round(Math.max(next, retryAfterMs) * (1 + Math.random() / 4)))
  }
  throw new Error('unreachable: the last try always returns')
}

/** One request. `retryAfterMs`: how long OpenRouter asks to wait (0 when it doesn't say), or null when another try is no use. */
async function once(item: Item, key: string, fetcher: typeof fetch): Promise<{ made: Made; retryAfterMs: number | null }> {
  const started = performance.now()
  const none = (micro: number, why: string, o: Pick<Made, 'again' | 'account'> = {}, retryAfterMs: number | null = null) =>
    ({ made: { bytes: null, ending: null, micro, ms: Math.round(performance.now() - started), why, ...o }, retryAfterMs })
  let headers: Headers
  let status: number
  let text: string
  try {
    const r = await fetcher(IMAGES, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(item.arm.model.body(askOf(item), 1)), signal: AbortSignal.timeout(ANSWER_MS), redirect: 'manual',
    })
    status = r.status
    headers = r.headers
    text = await r.text()
  } catch (e) {
    // It went out and nothing came back, so it may have been billed.
    return none(item.worstMicro, `no answer: ${e instanceof Error ? e.name : 'unknown'}`)
  }
  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    answer = null
  }
  const urls = picturesOf(answer)
  const billed = billedMicro(answer)
  if (urls === null) {
    const r = refusalOf(status, answer)
    const micro = billed ?? (r.maybeBilled ? item.worstMicro : 0)
    const after = Number(headers.get('retry-after') ?? 0) * 1000
    return none(micro, r.why, { ...(micro === 0 && (r.passes || r.account) ? { again: true } : {}), ...(r.account ? { account: true } : {}) },
      r.tooMany && headers.get('x-should-retry') !== 'false' ? (Number.isFinite(after) ? after : 0) : null)
  }
  const micro = billed ?? item.worstMicro
  if (urls[0] === undefined) return none(micro, `${status}: the answer holds no picture`)
  const ms = Math.round(performance.now() - started)
  try {
    const bytes = await download(urls[0], fetcher)
    const ending = ENDINGS[sniffType(bytes, 'picture')]
    return ending ? { made: { bytes, ending, micro, ms }, retryAfterMs: null } : none(micro, 'the download is no JPEG, PNG or WebP')
  } catch (e) {
    return none(micro, e instanceof Error ? e.message : 'the download failed')
  }
}
