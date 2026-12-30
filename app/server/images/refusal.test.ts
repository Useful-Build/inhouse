// The kept refusal over the migrated test D1, read back through the settings routes. Ways it can fail, written first: it isn't
// shown, or stays after a picture worked; it turns up among the settings, or a settings write can set it; open tabs aren't
// told of a change, or are told on every picture.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { SettingsListSchema, settingSpec } from '../../shared/contract/settings.ts'
import { getBrandSettings, putBrandSetting } from '../api/settings.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { FakeEgressRpc } from '../egress/testing/harness.ts'
import { IMAGE_REFUSAL_KEY, imageRefusal, noteImageRefusal } from './refusal.ts'

const db = env.DB
const stores = openStores(env)
const NOW = Date.UTC(2026, 11, 30, 12)
beforeEach(() => reset(db))

let n = 0
const adminId = () => person(stores, { email: `refusal-${++n}@example.test`, subject: `srefusal-${n}`, role: 'admin' })
async function brandList() {
  const { c } = ctx(stores, personPrincipal(await adminId(), 'admin'), { path: '/api/settings/brand' })
  return SettingsListSchema.parse(await (await getBrandSettings({ ...c, env: {} })).json())
}

it('a refusal is served beside the settings, replaced by a newer one, and gone once a picture works', async () => {
  const d = { db, rpc: new FakeEgressRpc(), nowMs: NOW }
  expect(await brandList()).not.toHaveProperty('imageRefusal')
  for (const kind of ['credits', 'login', 'access'] as const) {
    await noteImageRefusal(kind, d)
    expect(await brandList()).toMatchObject({ items: [], imageRefusal: kind })
  }
  await noteImageRefusal(null, d)
  expect(await brandList()).not.toHaveProperty('imageRefusal')
  await noteImageRefusal('credits', d)
  expect(await imageRefusal(db)).toBe('credits')
})

it('open tabs are told when it changes, and only then', async () => {
  const rpc = new FakeEgressRpc()
  const d = { db, rpc, nowMs: NOW }
  const told = () => rpc.callsOf('listsChanged').map(c => c.args)
  await noteImageRefusal(null, d)
  expect(told()).toEqual([])
  await noteImageRefusal('credits', d)
  await noteImageRefusal('credits', d)
  expect(told()).toEqual([[['meta'], null]])
  await noteImageRefusal(null, d)
  await noteImageRefusal(null, d)
  expect(told()).toEqual([[['meta'], null], [['meta'], null]])
})

it('is no setting: no scope lists it and an Admin can\'t write it', async () => {
  await noteImageRefusal('login', { db, rpc: new FakeEgressRpc(), nowMs: NOW })
  expect(settingSpec(IMAGE_REFUSAL_KEY)).toBeNull()
  for (const scope of ['personal', 'brand', 'technical'] as const) expect(await stores.settings.list('brand', scope)).toEqual([])
  const { c } = ctx(stores, personPrincipal(await adminId(), 'admin'), { method: 'PUT', path: `/api/settings/brand/${IMAGE_REFUSAL_KEY}`, params: { key: IMAGE_REFUSAL_KEY }, body: { value: null, ifRev: 1 } })
  expect((await putBrandSetting(c)).status).toBe(404)
  expect(await imageRefusal(db)).toBe('login')
})
