// The delete probe, with a fake fetch (it never calls Langfuse here). Ways it can go wrong: it sends other calls than
// the three the runbook names, sends a malformed id, needs no key, or returns more than a status.
import { describe, expect, test } from 'vitest'
import { oldIdOf, probe, probeCalls } from './langfuse-delete-probe.mjs'

const OLD = 'a'.repeat(32)
const NEVER = 'b'.repeat(32)

describe('the Langfuse delete probe', () => {
  test('sends the three calls in order, the key as Basic, and returns only labels and statuses', async () => {
    const seen = []
    const answers = [200, 404, 200]
    const out = await probe({
      key: ' a2V5 \n', oldId: OLD, neverId: NEVER,
      fetchImpl: async (url, init) => {
        seen.push({ url, method: init.method, auth: init.headers.authorization, body: JSON.parse(init.body) })
        return new Response('{"message":"x"}', { status: answers[seen.length - 1] })
      },
    })
    expect(seen.map(s => s.url)).toEqual(Array(3).fill('https://us.cloud.langfuse.com/api/public/traces'))
    expect(seen.every(s => s.method === 'DELETE' && s.auth === 'Basic a2V5')).toBe(true)
    expect(seen.map(s => s.body.traceIds)).toEqual([[OLD], [NEVER], [OLD, OLD]])
    expect(out).toEqual([
      { label: '(a) an old stored id', status: 200 },
      { label: '(b) a never-stored id', status: 404 },
      { label: '(c) the old id again, twice', status: 200 },
    ])
  })

  test('a call that throws is its error class, and the rest still go', async () => {
    let n = 0
    const out = await probe({ key: 'k', oldId: OLD, neverId: NEVER, fetchImpl: async () => { if (n++ === 0) throw new TypeError('reset'); return new Response(null, { status: 200 }) } })
    expect(out.map(o => o.status)).toEqual(['TypeError', 200, 200])
  })

  test('no key, or an id that is not a trace id, sends nothing', async () => {
    const f = async () => { throw new Error('sent') }
    await expect(probe({ key: '  ', oldId: OLD, fetchImpl: f })).rejects.toThrow('LANGFUSE_KEY is not set')
    expect(() => probeCalls('t_123', NEVER)).toThrow()
    expect(() => probeCalls(OLD, 'B'.repeat(32))).toThrow()
  })

  test('takes a trace id as given, or derives it from a turn id the exporter\'s way', async () => {
    expect(await oldIdOf([OLD])).toBe(OLD)
    // SHA-256("abc"), first 32 hex: the exporter's recipe.
    expect(await oldIdOf(['--turn', 'abc'])).toBe('ba7816bf8f01cfea414140de5dae2223')
    for (const bad of [[], ['t_123'], ['--turn'], ['--turn', ' '], [OLD, OLD]]) expect(await oldIdOf(bad), JSON.stringify(bad)).toBeNull()
  })
})
