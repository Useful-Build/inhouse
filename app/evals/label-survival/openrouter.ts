// Asks OpenRouter for one picture, with the request body the product itself would send (server/model/image-models.ts). Both
// routes the product has end at this address; from a laptop they are one. A request is sent once: a retry could be billed twice.
import { sniffType } from '../../shared/files/sniff.ts'
import { billedMicro, picturesOf } from '../../server/model/image-models.ts'
import { askOf, type Item } from './plan.ts'

const IMAGES = 'https://openrouter.ai/api/v1/images'
/** Past the slowest model's own limit in the product (Sunburst, 4 minutes): an answer cut short is paid for and lost. */
const ANSWER_MS = 300_000
const DOWNLOAD_TRIES = 3

/** `micro`: what it cost, in micro-USD. No `bytes`: no picture came, and `why` says so. */
export interface Made { bytes: Uint8Array | null; ending: 'jpg' | 'png' | 'webp' | null; micro: number; ms: number; why?: string }
export type Maker = (item: Item) => Promise<Made>

const ENDINGS: Readonly<Record<string, Made['ending']>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** OpenRouter's own sentence and nothing else: the rest of an error names the account. */
function sentenceOf(answer: unknown): string {
  const message = (answer as { error?: { message?: unknown } } | null)?.error?.message
  return typeof message === 'string' ? message.slice(0, 200) : 'no message'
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

export const openRouterMaker = (key: string, fetcher: typeof fetch = fetch): Maker => async item => {
  const started = performance.now()
  const none = (micro: number, why: string): Made => ({ bytes: null, ending: null, micro, ms: Math.round(performance.now() - started), why })
  let status: number
  let text: string
  try {
    const r = await fetcher(IMAGES, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(item.arm.model.body(askOf(item), 1)), signal: AbortSignal.timeout(ANSWER_MS), redirect: 'manual',
    })
    status = r.status
    text = await r.text()
  } catch (e) {
    // It went out and nothing came back, so it may have been billed.
    return none(item.worstMicro, `no answer: ${e instanceof Error ? e.name : 'unknown'}`)
  }
  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    return none(item.worstMicro, `${status}: the answer isn't JSON`)
  }
  const urls = picturesOf(answer)
  const billed = billedMicro(answer)
  // A refusal is free; a timeout on the way (408, 504, 524) may have been billed.
  if (urls === null) return none(billed ?? ([408, 504, 524].includes(status) || status === 200 && !(answer as { error?: unknown } | null)?.error ? item.worstMicro : 0), `${status}: ${sentenceOf(answer)}`)
  const micro = billed ?? item.worstMicro
  if (urls[0] === undefined) return none(micro, `${status}: the answer holds no picture`)
  const ms = Math.round(performance.now() - started)
  try {
    const bytes = await download(urls[0], fetcher)
    const ending = ENDINGS[sniffType(bytes, 'picture')]
    return ending ? { bytes, ending, micro, ms } : none(micro, 'the download is no JPEG, PNG or WebP')
  } catch (e) {
    return none(micro, e instanceof Error ? e.message : 'the download failed')
  }
}
