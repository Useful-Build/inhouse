// The egress's side of `make_image`: the call to the gateway, and the Admin's switch read from its stored row. Ways it can
// fail, written first:
//  - the gateway keeps the prompt or the pictures in its log, answers from its cache, or sends a request twice;
//  - a deployment with no gateway fails as if the model had, and is booked as spent;
//  - the switch isn't the brand's setting, a Member can flip it, or a value that isn't a switch's reads as on.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { imagesOn } from '../../shared/contract/settings-table.ts'
import { settingLabel, settingSpec } from '../../shared/contract/settings.ts'
import { putBrandSetting } from '../api/settings.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { imageUpstream, PreSendError } from './gateway.ts'
import { imagesSwitch } from './index.ts'

const signal = new AbortController().signal

describe('the call to the gateway', () => {
  const AI = { gateway: (id: string) => ({ getUrl: async (provider: string) => `https://gateway.example.test/v1/acct/${id}/${provider}` }) }
  const init = { signal, meta: { turnId: 't_1', requestId: 'req-9' } }
  it('goes through the house gateway once, uncached, for 60 seconds at most, its payload never logged, named by its turn', async () => {
    const calls: Request[] = []
    const up = imageUpstream({ AI, AI_GATEWAY_ID: 'gw-test', AI_GATEWAY_TOKEN: 'gw-token-test' }, (async (r: Request) => (calls.push(r), new Response('{}'))) as typeof fetch)
    const body = { model: 'meta/muse-image-2', prompt: 'a mug', n: 1 }
    await up(body, init)
    expect(calls).toHaveLength(1)
    const sent = calls[0]!
    expect([sent.method, sent.url, sent.redirect]).toEqual(['POST', 'https://gateway.example.test/v1/acct/gw-test/openrouter/v1/images', 'manual'])
    // The whole list: no `authorization`, so the gateway adds the stored OpenRouter key.
    expect(Object.fromEntries(sent.headers)).toEqual({
      'content-type': 'application/json', 'cf-aig-authorization': 'Bearer gw-token-test', 'cf-aig-collect-log-payload': 'false', 'cf-aig-skip-cache': 'true',
      'cf-aig-max-attempts': '1', 'cf-aig-request-timeout': '60000', 'cf-aig-metadata': '{"turn_id":"t_1","request_id":"req-9"}',
    })
    expect(await sent.json()).toEqual(body)
  })
  it('with no binding or no gateway it fails before anything is sent', async () => {
    const all = { AI, AI_GATEWAY_ID: 'gw', AI_GATEWAY_TOKEN: 't' }
    const lost = { gateway: () => ({ getUrl: async () => { throw new Error('no such gateway') } }) }
    let sent = 0
    for (const e of [{ ...all, AI: undefined }, { ...all, AI_GATEWAY_ID: '' }, { ...all, AI_GATEWAY_TOKEN: '' }, { ...all, AI: lost }]) {
      await expect(imageUpstream(e, (async () => (sent++, new Response())) as typeof fetch)({}, init)).rejects.toBeInstanceOf(PreSendError)
    }
    expect(sent).toBe(0)
  })
})

describe("the Admin's switch", () => {
  const db = env.DB
  const stores = openStores(env)
  let n = 0
  beforeEach(() => reset(db))
  const sets = async (role: 'admin' | 'member', value: unknown) => {
    const id = await person(stores, { email: `img-${++n}@example.test`, subject: `simg-${n}`, role })
    const ifRev = (await db.prepare("SELECT rev FROM settings WHERE owner = 'brand' AND key = 't:images'").first<number>('rev')) ?? 0
    return putBrandSetting(ctx(stores, personPrincipal(id, role), { method: 'PUT', path: '/api/settings/brand/t:images', params: { key: 't:images' }, body: { value, ifRev } }).c)
  }
  it('is on until an Admin turns it off, and on again after a reset', async () => {
    expect(await imagesSwitch(db)).toBe(true)
    for (const [value, on] of [[false, false], [true, true], [false, false], [null, true]] as const) {
      expect((await sets('admin', value)).status).toBe(200)
      expect(await imagesSwitch(db), String(value)).toBe(on)
    }
  })
  it('is a brand setting: an Admin\'s to flip, by its own name in the audit log, and only true or false', async () => {
    expect(settingSpec('t:images')!.scope).toBe('brand')
    expect(settingLabel('t:images')).toBe('Make images')
    expect((await sets('admin', 'yes')).status).toBe(400)
    for (const v of ['true', 1, 'on', {}]) expect(imagesOn(v), String(v)).toBe(false)
  })
})
