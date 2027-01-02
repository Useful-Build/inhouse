// The egress's side of `make_image`: the call upstream, by the gateway or straight to OpenRouter, and the Admin's switch
// read from its stored row. Ways it can fail, written first:
//  - the gateway keeps the prompt or the pictures in its log, answers from its cache, or sends a request twice;
//  - a deployment with no gateway fails as if the model had, and is booked as spent;
//  - a request for the direct route leaves by the Worker's own `fetch` or by the gateway, where OpenRouter refuses it, or
//    one for the gateway leaves by the direct route and carries the Worker's own key;
//  - a deployment not set up for the direct route sends the request another way, or fails as if the model had;
//  - the switch isn't the brand's setting, a Member can flip it, or a value that isn't a switch's reads as on.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { imagesOn } from '../../shared/contract/settings-table.ts'
import { settingLabel, settingSpec } from '../../shared/contract/settings.ts'
import { putBrandSetting } from '../api/settings.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { imageUpstream, PreSendError } from './gateway.ts'
import { imageChoices, NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { imageSettings } from './index.ts'

const signal = new AbortController().signal

describe('the call to the gateway', () => {
  const AI = { gateway: (id: string) => ({ getUrl: async (provider: string) => `https://gateway.example.test/v1/acct/${id}/${provider}` }) }
  const init = { signal, meta: { turnId: 't_1', requestId: 'req-9' }, route: 'gateway' as const, timeoutMs: 60_000 }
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
    // A slow quality is given longer there too, or the gateway would cut it.
    await up(body, { ...init, timeoutMs: 240_000 })
    expect(calls[1]!.headers.get('cf-aig-request-timeout')).toBe('240000')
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

describe('the call straight to OpenRouter', () => {
  const AI = { gateway: (id: string) => ({ getUrl: async (provider: string) => `https://gateway.example.test/v1/acct/${id}/${provider}` }) }
  const gateway = { AI, AI_GATEWAY_ID: 'gw-test', AI_GATEWAY_TOKEN: 'gw-token-test' }
  const init = { signal, meta: { turnId: 't_1', requestId: 'req-9' }, timeoutMs: 60_000 }
  const body = { model: 'meta/muse-image-2', prompt: 'a mug', n: 1 }
  /** The two ways out, each counting what it's given. */
  const ways = () => {
    const out = { egress: [] as { url: string; init: RequestInit }[], plain: [] as Request[] }
    const PUBLIC_EGRESS = { fetch: async (url: string, i: RequestInit) => (out.egress.push({ url, init: i }), new Response('{}')) }
    const fetcher = (async (r: Request) => (out.plain.push(r), new Response('{}'))) as typeof fetch
    return { out, PUBLIC_EGRESS, fetcher }
  }
  it('leaves once by the public egress binding with the key of its own, and never by the Worker\'s own fetch or the gateway', async () => {
    const { out, PUBLIC_EGRESS, fetcher } = ways()
    // A pasted key's line ending would make the header one no request can carry.
    const stop = new AbortController()
    await imageUpstream({ ...gateway, PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: 'or-key-test\n' }, fetcher)(body, { ...init, signal: stop.signal, route: 'direct' })
    expect(out.plain).toEqual([])
    expect(out.egress).toHaveLength(1)
    const sent = out.egress[0]!
    expect(sent.url).toBe('https://openrouter.ai/api/v1/images')
    // The whole request: nothing of the gateway's, and no id of the turn or the brand.
    const { signal: ends, ...rest } = sent.init
    expect(rest).toEqual({ method: 'POST', headers: { authorization: 'Bearer or-key-test', 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' })
    // The caller's Stop still ends it.
    expect(ends!.aborted).toBe(false)
    stop.abort()
    expect(ends!.aborted).toBe(true)
  })
  it('holds the call\'s own time limit itself, where no gateway does', async () => {
    const { out, PUBLIC_EGRESS, fetcher } = ways()
    await imageUpstream({ ...gateway, PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: 'or-key-test' }, fetcher)(body, { ...init, timeoutMs: 0, route: 'direct' })
    const ends = out.egress[0]!.init.signal!
    if (!ends.aborted) await new Promise(done => ends.addEventListener('abort', done, { once: true }))
    expect((ends.reason as Error).name).toBe('TimeoutError')
    expect(signal.aborted).toBe(false)
  })
  it('a gateway call is given its own time limit there, not the usual 60 seconds, with the direct route set up beside it', async () => {
    const { out, PUBLIC_EGRESS, fetcher } = ways()
    const up = imageUpstream({ ...gateway, PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: 'or-key-test' }, fetcher)
    for (const timeoutMs of [240_000, 120_000, 60_000]) await up({ model: 'openai/gpt-image-2.6-sunburst' }, { ...init, timeoutMs, route: 'gateway' })
    expect(out.plain.map(r => r.headers.get('cf-aig-request-timeout'))).toEqual(['240000', '120000', '60000'])
    expect(out.egress).toEqual([])
  })
  it('a request for the gateway never takes it, and carries no key of the Worker\'s', async () => {
    const { out, PUBLIC_EGRESS, fetcher } = ways()
    await imageUpstream({ ...gateway, PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: 'or-key-test' }, fetcher)({ model: 'black-forest-labs/flux-3-1-image' }, { ...init, route: 'gateway' })
    expect(out.egress).toEqual([])
    expect(out.plain.map(r => [new URL(r.url).host, r.headers.get('authorization')])).toEqual([['gateway.example.test', null]])
  })
  it('with no binding or no key it fails before anything is sent, by either way', async () => {
    const { out, PUBLIC_EGRESS, fetcher } = ways()
    for (const e of [{}, { PUBLIC_EGRESS }, { OPENROUTER_MUSE_KEY: 'or-key-test' }, { PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: '' }, { PUBLIC_EGRESS, OPENROUTER_MUSE_KEY: ' \n' }]) {
      await expect(imageUpstream({ ...gateway, ...e }, fetcher)(body, { ...init, route: 'direct' })).rejects.toBeInstanceOf(PreSendError)
    }
    expect([out.egress, out.plain]).toEqual([[], []])
  })
})

describe("the Admin's switch", () => {
  const db = env.DB
  const stores = openStores(env)
  let n = 0
  beforeEach(() => reset(db))
  const sets = async (role: 'admin' | 'member', value: unknown, key = 't:images') => {
    const id = await person(stores, { email: `img-${++n}@example.test`, subject: `simg-${n}`, role })
    const ifRev = (await db.prepare("SELECT rev FROM settings WHERE owner = 'brand' AND key = ?").bind(key).first<number>('rev')) ?? 0
    return putBrandSetting(ctx(stores, personPrincipal(id, role), { method: 'PUT', path: `/api/settings/brand/${key}`, params: { key }, body: { value, ifRev } }).c)
  }
  it('is on until an Admin turns it off, and on again after a reset', async () => {
    expect(await imageSettings(db)).toEqual(NO_IMAGE_CHOICES)
    for (const [value, on] of [[false, false], [true, true], [false, false], [null, true]] as const) {
      expect((await sets('admin', value)).status).toBe(200)
      expect(await imageSettings(db), String(value)).toEqual(on ? NO_IMAGE_CHOICES : null)
    }
  })
  it('what an Admin chooses reaches the next call as it is stored; a Member changes none of it, and only what a key can hold is taken', async () => {
    const chosen = { 'im:default': 'nano', 'im:flux:on': 'off', 'im:gpt:quality': 'high', 'im:sunburst:quality': 'max', 'im:sunburst25:quality': 'xhigh', 'im:nano:quality': '4K', 'im:day': '1,000' }
    for (const [key, value] of Object.entries(chosen)) {
      expect((await sets('member', value, key)).status, key).toBe(403)
      expect((await sets('admin', 'something else', key)).status, key).toBe(400)
    }
    expect(await imageSettings(db)).toEqual(NO_IMAGE_CHOICES)
    for (const [key, value] of Object.entries(chosen)) expect((await sets('admin', value, key)).status, key).toBe(200)
    expect(await imageSettings(db)).toEqual({ on: ['gpt', 'sunburst', 'sunburst25', 'nano', 'muse'], default: 'nano', quality: { gpt: 'high', sunburst: 'max', sunburst25: 'xhigh' }, resolution: '4K', perDay: 1000 })
    // The default turned off, by someone else at the same moment: the first that's on makes the pictures.
    expect((await sets('admin', 'off', 'im:nano:on')).status).toBe(200)
    expect(await imageSettings(db)).toMatchObject({ on: ['gpt', 'sunburst', 'sunburst25', 'muse'], default: 'gpt' })
    for (const key of Object.keys(chosen)) expect((await sets('admin', null, key)).status, key).toBe(200)
    expect((await sets('admin', null, 'im:nano:on')).status).toBe(200)
    expect(await imageSettings(db)).toEqual(NO_IMAGE_CHOICES)
  })
  it('a default that is off with no replacement saved falls to FLUX, never to Muse first', () => {
    for (const k of ['gpt', 'sunburst', 'sunburst25', 'nano', 'muse']) expect(imageChoices({ 'im:default': k, [`im:${k}:on`]: 'off' }).default, k).toBe('flux')
    expect(imageChoices({ 'im:flux:on': 'off' }).default).toBe('gpt')
  })
  it('Recraft Vector is off until an Admin turns it on, and off again after a reset; saved as the default while it is off, it makes nothing', async () => {
    expect(NO_IMAGE_CHOICES.on).toEqual(['flux', 'gpt', 'sunburst', 'sunburst25', 'nano', 'muse'])
    expect(imageChoices({ 'im:default': 'vector' })).toEqual(NO_IMAGE_CHOICES)
    for (const [value, on] of [['on', true], ['off', false], ['on', true], [null, false]] as const) {
      expect((await sets('admin', value, 'im:vector:on')).status).toBe(200)
      expect((await imageSettings(db))!.on.includes('vector'), String(value)).toBe(on)
    }
  })
  it("a quality saved before there were more still reads the same, and is that model's alone", () => {
    for (const saved of ['low', 'medium', 'high'] as const) expect(imageChoices({ 'im:gpt:quality': saved }).quality).toEqual({ gpt: saved, sunburst: 'low', sunburst25: 'low' })
  })
  it('the images a day: 200, 500 or 1,000 as saved, 500 for a brand that set none, and any other value is refused on the way in', async () => {
    for (const [saved, perDay] of [['200', 200], ['500', 500], ['1,000', 1000]] as const) {
      expect((await sets('admin', saved, 'im:day')).status, saved).toBe(200)
      expect((await imageSettings(db))!.perDay, saved).toBe(perDay)
    }
    for (const bad of ['50', '100', '1000', '5,000', 500]) expect((await sets('admin', bad, 'im:day')).status, String(bad)).toBe(400)
    expect((await imageSettings(db))!.perDay, 'a refused value changes nothing').toBe(1000)
    expect((await sets('admin', null, 'im:day')).status).toBe(200)
    expect((await imageSettings(db))!.perDay, 'after a reset').toBe(500)
    for (const gone of ['50', '100', undefined]) expect(imageChoices({ 'im:day': gone }).perDay, `${gone}, from before`).toBe(500)
  })
  it('a stored value this version does not know counts as none', () => {
    expect(imageChoices({ 'im:default': 'gone', 'im:gpt:quality': 'ultra', 'im:nano:quality': 4, 'im:day': '999', 'im:muse:on': true })).toEqual(NO_IMAGE_CHOICES)
  })
  it('is a brand setting: an Admin\'s to flip, by its own name in the audit log, and only true or false', async () => {
    expect(settingSpec('t:images')!.scope).toBe('brand')
    expect(settingLabel('t:images')).toBe('Make images')
    expect((await sets('admin', 'yes')).status).toBe(400)
    for (const v of ['true', 1, 'on', {}]) expect(imagesOn(v), String(v)).toBe(false)
  })
})
