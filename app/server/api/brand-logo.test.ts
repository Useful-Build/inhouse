// Routes 196 to 198 on the real migrations and the test R2. Ways they can fail, written down first:
//  1. bytes that aren't PNG, JPEG or WebP (an SVG above all) are stored because the Content-Type says image/png, or a body
//     over 1 MiB is;
//  2. a Member, or an Admin demoted while the upload was on its way, changes the logo;
//  3. a failed batch loses the logo there was, or leaves the new object behind; a lost race does either; a replaced or
//     removed logo stays in R2;
//  4. a changed logo keeps its URL, so a browser shows the old one; or the settings read doesn't name it;
//  5. the version can be written through a settings route, or is listed as a setting;
//  6. the logo is served with a sniffable or runnable type, or cached publicly;
//  7. the change history misses a change, or holds more than the type and size.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsListSchema, settingSpec } from '../../shared/contract/settings.ts'
import { BRAND_LOGO_SETTING, brandLogoStore } from '../db/brand-logo.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { MAX_PHOTO_BYTES } from '../db/photo-bytes.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { lastLineId, linesSince, person, personPrincipal, reset } from '../db/test-support.ts'
import { PHOTO_RESPONSE_HEADERS } from '../http.ts'
import { deleteBrandLogo, getBrandLogo, putBrandLogo } from './brand-logo.ts'
import { getBrandSettings, putBrandSetting } from './settings.ts'

const db = env.DB
const files = env.FILES
const stores = openStores(env)
let admin: string
let u = 0

const objects = async () => (await files.list({ prefix: 'brand-logo/' })).objects.map(o => o.key)
beforeEach(async () => {
  await reset(db)
  for (const key of await objects()) await files.delete(key)
  admin = await person(stores, { email: `logo-${++u}@example.test`, subject: `logo-${u}`, role: 'admin' })
})

const bytesOf = (head: number[], size = 64) => { const b = new Uint8Array(size); b.set(head); return b }
const PNG = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = bytesOf([0xff, 0xd8, 0xff], 80)
const text = (s: string) => new TextEncoder().encode(s)

const ctx = (method: string, o: { body?: BodyInit; type?: string; stores?: Stores; path?: string; params?: Record<string, string> } = {}): ApiCtx => ({
  request: new Request(`http://brand.localhost:8787${o.path ?? '/api/brand/logo'}`, { method, body: o.body, headers: o.type ? { 'Content-Type': o.type } : {}, ...(o.body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit),
  principal: personPrincipal(admin, 'admin'),
  params: o.params ?? {},
  requestId: `r-${++u}`,
  nowMs: 1_800_000_000_000,
  stores: o.stores ?? stores,
  access: { requireObject: () => {} },
})
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as { logoUrl?: string | null; error?: unknown } })
const put = async (bytes: Uint8Array, type: string, s?: Stores) => answer(await putBrandLogo(ctx('PUT', { body: bytes as Uint8Array<ArrayBuffer>, type, stores: s })))
const remove = async (s?: Stores) => answer(await deleteBrandLogo(ctx('DELETE', { stores: s })))
const listed = async () => SettingsListSchema.parse(await (await getBrandSettings({ ...ctx('GET', { path: '/api/settings/brand' }), env: {} as never })).json())
/** The stores with a step landing between the read of the logo and its batch. */
const racing = (beforeBatch: () => Promise<void>): Stores => ({ ...stores, brandLogo: brandLogoStore({ db, files, beforeBatch }) })

describe('what is taken (failure 1)', () => {
  it.each([
    ['an SVG', text('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
    ['an SVG called a PNG', text('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'],
    ['a PNG called a JPEG', PNG, 'image/jpeg'],
    ['an empty body', new Uint8Array(), 'image/png'],
  ])('%s is refused, and the logo there was stays', async (_what, bytes, type) => {
    const { body: { logoUrl } } = await put(JPEG, 'image/jpeg')
    expect(await put(bytes, type)).toEqual({ status: 400, body: { error: { code: 'invalid', reason: 'bad_type' } } })
    expect((await listed()).logoUrl).toBe(logoUrl)
    expect(await objects()).toHaveLength(1)
  })
  it('a body over 1 MiB is refused, streamed without a length too; exactly 1 MiB is taken', async () => {
    const over = bytesOf([...PNG.subarray(0, 8)], MAX_PHOTO_BYTES + 1)
    const tooLarge = { status: 400, body: { error: { code: 'invalid', reason: 'too_large' } } }
    expect(await put(over, 'image/png')).toEqual(tooLarge)
    let sent = 0
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (sent >= over.length) return c.close(); c.enqueue(over.subarray(sent, sent + 65536)); sent += 65536 } })
    expect(await answer(await putBrandLogo(ctx('PUT', { body, type: 'image/png' })))).toEqual(tooLarge)
    expect(await objects()).toEqual([])
    expect((await put(over.subarray(0, MAX_PHOTO_BYTES), 'image/png')).status).toBe(200)
  })
})

describe('upload, replace, remove (failures 3, 4, 6 and 7)', () => {
  it('each upload has its own URL, the settings read names it, one object is kept, and each change is in the history', async () => {
    const before = await lastLineId(db)
    expect((await listed()).logoUrl).toBeNull()
    expect((await getBrandLogo(ctx('GET'))).status).toBe(404)

    const first = await put(PNG, 'image/png')
    expect(first).toEqual({ status: 200, body: { logoUrl: expect.stringMatching(/^\/api\/brand\/logo\?v=[0-9a-f]{32}$/) } })
    const second = await put(JPEG, 'image/jpeg')
    expect(second.body.logoUrl).not.toBe(first.body.logoUrl)
    expect((await listed()).logoUrl).toBe(second.body.logoUrl)
    expect(await objects()).toEqual([`brand-logo/${second.body.logoUrl!.split('=')[1]}`])

    const got = await getBrandLogo(ctx('GET'))
    expect(got.headers.get('Content-Type')).toBe('image/jpeg')
    for (const [k, v] of Object.entries(PHOTO_RESPONSE_HEADERS)) expect(got.headers.get(k)).toBe(v)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(JPEG)

    // Removing again changes nothing and logs nothing.
    for (let i = 0; i < 2; i++) expect(await remove()).toEqual({ status: 200, body: { logoUrl: null } })
    expect((await listed()).logoUrl).toBeNull()
    expect(await objects()).toEqual([])
    expect((await getBrandLogo(ctx('GET'))).status).toBe(404)
    expect((await linesSince(db, before)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['logo.changed', admin, { type: 'image/png', size: 64 }], ['logo.changed', admin, { type: 'image/jpeg', size: 80 }], ['logo.removed', admin, {}],
    ])
  })

  it('a batch that fails leaves the logo as it was and no new object', async () => {
    const { body: { logoUrl } } = await put(PNG, 'image/png')
    const kept = await objects()
    const down = racing(async () => { throw new Error('D1 down') })
    await expect(put(JPEG, 'image/jpeg', down)).rejects.toThrow('D1 down')
    await expect(remove(down)).rejects.toThrow('D1 down')
    expect(await objects()).toEqual(kept)
    expect((await listed()).logoUrl).toBe(logoUrl)
  })

  it('a batch that committed but whose reply was lost still counts: a new logo or a removal, and the old object goes', async () => {
    const lostReply = new Proxy(db, {
      get(t, prop) {
        if (prop === 'batch') return async (stmts: D1PreparedStatement[]) => { await t.batch(stmts); throw new Error('reply lost') }
        const v = Reflect.get(t, prop, t)
        return typeof v === 'function' ? v.bind(t) : v
      },
    })
    const lost = { ...stores, brandLogo: brandLogoStore({ db: lostReply, files }) }
    await put(JPEG, 'image/jpeg')
    const done = await put(PNG, 'image/png', lost)
    expect(done.status).toBe(200)
    expect((await listed()).logoUrl).toBe(done.body.logoUrl)
    expect(await objects()).toEqual([`brand-logo/${done.body.logoUrl!.split('=')[1]}`])
    expect(await remove(lost)).toEqual({ status: 200, body: { logoUrl: null } })
    expect((await listed()).logoUrl).toBeNull()
    expect(await objects()).toEqual([])
  })

  it('an old object that can\'t be deleted is logged, and the new logo stands', async () => {
    await put(PNG, 'image/png')
    const [old] = await objects()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const stuck = { put: files.put.bind(files), get: files.get.bind(files), delete: async () => { throw new Error('R2 down') } } as unknown as R2Bucket
      expect((await put(JPEG, 'image/jpeg', { ...stores, brandLogo: brandLogoStore({ db, files: stuck }) })).status).toBe(200)
      expect(error.mock.calls).toEqual([[{ event: 'brand_logo_old_delete_failed', key: old, error: 'StoreUnavailableError' }]])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('an upload or a removal that loses a race is 409 with the logo as it is now, keeps nothing and logs nothing', async () => {
    await put(PNG, 'image/png')
    for (const lose of [(s: Stores) => put(PNG, 'image/png', s), remove]) {
      let won: string | null | undefined
      let mark = 0
      const lost = await lose(racing(async () => { won = (await put(JPEG, 'image/jpeg')).body.logoUrl; mark = await lastLineId(db) }))
      expect(lost).toEqual({ status: 409, body: { error: { code: 'conflict', current: { logoUrl: won } } } })
      expect(await objects()).toHaveLength(1)
      expect(await linesSince(db, mark)).toEqual([])
    }
  })
})

describe('who may write it, and by which door (failures 2 and 5)', () => {
  it('an Admin demoted while the write was on its way is refused, and the logo stays', async () => {
    const { body: { logoUrl } } = await put(PNG, 'image/png')
    const demote = racing(async () => { await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(admin).run() })
    const mark = await lastLineId(db)
    expect(await put(JPEG, 'image/jpeg', demote)).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    expect(await remove(demote)).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    expect((await listed()).logoUrl).toBe(logoUrl)
    expect(await objects()).toHaveLength(1)
    expect(await linesSince(db, mark)).toEqual([])
  })
  it('someone who is no longer an active Admin is refused a removal when there is no logo too', async () => {
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(admin).run()
    expect(await remove()).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
  })
  it('its version is no setting: not listed, and a settings write to it is 404', async () => {
    await put(PNG, 'image/png')
    expect(settingSpec(BRAND_LOGO_SETTING)).toBeNull()
    expect((await listed()).items.map(i => i.key)).not.toContain(BRAND_LOGO_SETTING)
    const res = await putBrandSetting(ctx('PUT', { path: `/api/settings/brand/${BRAND_LOGO_SETTING}`, params: { key: BRAND_LOGO_SETTING }, body: JSON.stringify({ value: 'x', ifRev: 1 }), type: 'application/json' }))
    expect(res.status).toBe(404)
  })
})
