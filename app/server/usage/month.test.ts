// S-36: any IANA time zone `Intl.supportedValuesOf('timeZone')` knows is valid for `g:tz` and month/day arithmetic;
// existing stored zones stay valid; bogus values are refused on save and fall back to DEFAULT_TZ in `zoneOf`.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { settingSpec } from '../../shared/contract/settings.ts'
import { TIME_ZONE_IDS } from '../../shared/contract/settings-table.ts'
import { putBrandSetting } from '../api/settings.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { DEFAULT_TZ, dayOf, isSupportedTimeZone, monthOf, supportedTimeZones, zoneOf } from './month.ts'

const stores = openStores(env)

describe('time zone support (S-36)', () => {
  beforeEach(() => reset(env.DB))

  it('accepts Asia/Dubai and computes its month and day across UTC midnight', () => {
    expect(isSupportedTimeZone('Asia/Dubai')).toBe(true)
    expect(supportedTimeZones()).toContain('Asia/Dubai')
    expect(zoneOf('Asia/Dubai')).toBe('Asia/Dubai')
    // Asia/Dubai is UTC+4: 2026-11-30T19:59:59Z is 23:59:59 on Nov 30; 20:00:00Z is 00:00:00 on Dec 1.
    expect(monthOf(Date.UTC(2026, 10, 30, 19, 59, 59), 'Asia/Dubai')).toBe('2026-11')
    expect(dayOf(Date.UTC(2026, 10, 30, 19, 59, 59), 'Asia/Dubai')).toBe(30)
    expect(monthOf(Date.UTC(2026, 10, 30, 20, 0, 0), 'Asia/Dubai')).toBe('2026-12')
    expect(dayOf(Date.UTC(2026, 10, 30, 20, 0, 0), 'Asia/Dubai')).toBe(1)
  })

  it('keeps every previously listed zone valid', () => {
    for (const tz of TIME_ZONE_IDS) {
      expect(isSupportedTimeZone(tz), tz).toBe(true)
      expect(zoneOf(tz), tz).toBe(tz)
      expect(settingSpec('g:tz')!.value.safeParse(tz).success, tz).toBe(true)
    }
  })

  it('refuses bogus zones on validation and falls back to DEFAULT_TZ in zoneOf', () => {
    for (const bad of ['Mars/Olympus', 'Not/A_Zone', '', 'UTC+4', 'Asia/Dubai ', 'america/new_york']) {
      expect(isSupportedTimeZone(bad), bad).toBe(false)
      expect(zoneOf(bad), bad).toBe(DEFAULT_TZ)
    }
    for (const nonString of [null, undefined, 42, true]) {
      expect(zoneOf(nonString), String(nonString)).toBe(DEFAULT_TZ)
      expect(settingSpec('g:tz')!.value.safeParse(nonString).success, String(nonString)).toBe(false)
    }
  })

  it('saves Asia/Dubai through PUT /api/settings/brand/g:tz and refuses a bogus zone', async () => {
    const admin = await person(stores, { email: 'admin@example.test', subject: 'sub-admin-tz', role: 'admin' })
    const ok = ctx(stores, personPrincipal(admin, 'admin'), {
      method: 'PUT', path: '/api/settings/brand/g:tz', params: { key: 'g:tz' },
      body: { value: 'Asia/Dubai', ifRev: 0 },
    })
    expect((await putBrandSetting(ok.c)).status).toBe(200)
    const bad = ctx(stores, personPrincipal(admin, 'admin'), {
      method: 'PUT', path: '/api/settings/brand/g:tz', params: { key: 'g:tz' },
      body: { value: 'Mars/Olympus', ifRev: 1 },
    })
    expect((await putBrandSetting(bad.c)).status).toBe(400)
  })
})
