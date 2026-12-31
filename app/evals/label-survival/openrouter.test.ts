import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { LABEL_CASES, photoOf, PRODUCTS } from './cases.ts'
import { openRouterMaker } from './openrouter.ts'
import { ARMS, askOf, planOf } from './plan.ts'

const item = planOf(ARMS, LABEL_CASES, 1).find(i => i.case.job === 'mask')!
const photo = readFileSync(photoOf(PRODUCTS[0]!))
/** OpenRouter answering `answer`, then its store answering each of `downloads`. */
const service = (answer: () => Response, downloads: (() => Response)[] = []) => {
  const calls: { url: string; init?: RequestInit }[] = []
  const waits: number[] = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init })
    return init?.method === 'POST' ? answer() : downloads.shift()!()
  }
  return { calls, waits, make: openRouterMaker('the-key', fetcher, async ms => { waits.push(ms) }) }
}
const made = (cost?: number) => () => Response.json({ data: [{ url: 'https://store.invalid/1' }], ...(cost === undefined ? {} : { usage: { cost } }) })

it("sends the product's own request once, and books what was billed", async () => {
  const { calls, make } = service(made(0.0123), [() => new Response(null, { status: 503 }), () => new Response(photo)])
  expect(await make(item)).toMatchObject({ bytes: new Uint8Array(photo), ending: 'jpg', micro: 12_300 })
  expect(calls.filter(c => c.init?.method === 'POST')).toHaveLength(1)
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual(JSON.parse(JSON.stringify(item.arm.model.body(askOf(item), 1))))
  // The picture's store never gets the key.
  expect(calls.slice(1).map(c => new Headers(c.init?.headers).has('authorization'))).toEqual([false, false])
})

it('books the most a picture can cost when nobody says what was billed', async () => {
  expect(await service(made(), [() => new Response(photo)]).make(item)).toMatchObject({ ending: 'jpg', micro: item.worstMicro })
  expect(await service(() => { throw new DOMException('late', 'TimeoutError') }).make(item)).toMatchObject({ bytes: null, micro: item.worstMicro, why: 'no answer: TimeoutError' })
  expect(await service(() => Response.json({ error: { message: 'Timed out' } }, { status: 504 })).make(item)).toMatchObject({ bytes: null, micro: item.worstMicro })
  expect(await service(() => new Response('<html>', { status: 200 })).make(item)).toMatchObject({ bytes: null, micro: item.worstMicro })
})

it('books nothing for a refusal, and keeps its sentence without the account it names', async () => {
  const refused = () => Response.json({ error: { message: 'This model is not available in your region', metadata: { raw: 'account-7' } }, user_id: 'user-7' }, { status: 403 })
  const m = await service(refused).make(item)
  expect(m).toMatchObject({ bytes: null, micro: 0, why: '403: This model is not available in your region' })
  expect(JSON.stringify(m)).not.toMatch(/user-7|account-7/)
  // Nobody here will get another answer, so it isn't asked for again.
  expect(m).not.toHaveProperty('again')
})

const tooMany = (headers: Record<string, string> = {}, cost?: number) => () =>
  Response.json({ error: { code: 429, message: 'Rate limited' }, ...(cost === undefined ? {} : { usage: { cost } }) }, { status: 429, headers })

it('waits and asks again when it was one request too many, longer each time and at least as long as it is told', async () => {
  const answers = [tooMany(), tooMany({ 'retry-after': '60' }), made(0.01)]
  const { calls, waits, make } = service(() => answers.shift()!(), [() => new Response(photo)])
  expect(await make(item)).toMatchObject({ ending: 'jpg', micro: 10_000 })
  expect(calls.filter(c => c.init?.method === 'POST')).toHaveLength(3)
  expect(waits[0]).toBeGreaterThanOrEqual(5_000)
  expect(waits[1]).toBeGreaterThanOrEqual(60_000)
})

it('books a turned away try only when it says it was billed', async () => {
  const answers = [tooMany({}, 0.002), tooMany(), made(0.01)]
  expect(await service(() => answers.shift()!(), [() => new Response(photo)]).make(item)).toMatchObject({ micro: 12_000 })
})

it('leaves the picture for later, for nothing, when it is still one too many or the wait is long', async () => {
  const still = service(() => tooMany()())
  expect(await still.make(item)).toMatchObject({ bytes: null, micro: 0, again: true })
  expect(still.calls).toHaveLength(5)
  const long = service(() => tooMany({ 'retry-after': '3600' })())
  expect(await long.make(item)).toMatchObject({ bytes: null, micro: 0, again: true })
  expect(long.calls).toHaveLength(1)
})

it("tells a refused key or spent credits from a refusal of one model, also under a 200", async () => {
  const refusals = [
    () => Response.json({ error: { code: 402, message: 'Insufficient credits' } }, { status: 402 }),
    () => Response.json({ error: { code: 402, message: 'Insufficient credits' } }),
    () => Response.json({ error: { code: 401, message: 'Invalid key' } }, { status: 401 }),
    () => Response.json({ error: { code: 403, message: 'Key limit', metadata: { limit_source: 'openrouter_key_limit' } } }, { status: 403 }),
  ]
  for (const refusal of refusals) {
    const { calls, make } = service(refusal)
    expect(await make(item)).toMatchObject({ bytes: null, micro: 0, account: true, again: true })
    expect(calls).toHaveLength(1)
  }
})
