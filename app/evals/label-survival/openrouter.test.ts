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
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init })
    return init?.method === 'POST' ? answer() : downloads.shift()!()
  }
  return { calls, make: openRouterMaker('the-key', fetcher) }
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
})
