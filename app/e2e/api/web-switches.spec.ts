// M1-F (N7 and Wasim's added scope, 2026-11-26) on the test build: the brand's web switches and the two spend fields.
// It would fail if a Member could flip a web switch or change a spend field, an Admin couldn't, an Admin could list a
// WebFetch host (only the Inhouse team widens what the agent may read), the job budget took a value over the $100
// ceiling or under the $0.25 start hold, or a web search value stored while it was a technical setting were lost or
// read differently once it became a brand setting. Each test puts back what it changed.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, call, expectError, putSetting, settingRev } from './kit.ts'
import { readSql, writeSql } from './db.ts'

const admin = actor('admin')
const dana = actor('memberA')
const inhouse = actor('inhouse')

/** A brand setting as an Admin reads it (route 9), or undefined when it was never set. */
const brandValue = async (request: APIRequestContext, key: string): Promise<{ value: unknown; rev: number } | undefined> =>
  (await call(request, admin, 'GET', '/api/settings/brand')).json.items.find((i: { key: string }) => i.key === key)

test('an Admin flips web search and reading web pages; a Member gets 403 and changes nothing', async ({ request }) => {
  // What each switch held before (the seed stores search on): put back as found, so a spec run after this one on the same
  // database reads the seeded brand, not one with the rows removed.
  const prior = { 't:websearch': await brandValue(request, 't:websearch'), 't:webfetch_on': await brandValue(request, 't:webfetch_on') }
  try {
    for (const key of ['t:websearch', 't:webfetch_on']) {
      for (const value of [true, false, true]) {
        const r = await putSetting(request, admin, 'brand', key, value)
        expect(r.status, r.text).toBe(200)
        expect(r.json).toMatchObject({ key, value })
      }
      const before = await brandValue(request, key)
      expectError(await call(request, dana, 'PUT', `/api/settings/brand/${encodeURIComponent(key)}`, { json: { value: false, ifRev: before!.rev } }), 403, 'forbidden')
      expect(await brandValue(request, key)).toEqual(before)
      // Neither is a technical setting any more: route 12 doesn't take them, from anyone.
      expectError(await call(request, inhouse, 'PUT', `/api/settings/technical/${encodeURIComponent(key)}`, { json: { value: true, ifRev: 0 } }), 404, 'not_found', 'wrong_scope')
      // The Inhouse team flips them too (it can do what an Admin can).
      expect((await putSetting(request, inhouse, 'brand', key, false)).status).toBe(200)
    }
  } finally {
    for (const key of ['t:websearch', 't:webfetch_on'] as const) expect((await putSetting(request, admin, 'brand', key, prior[key]?.value ?? null)).status).toBe(200)
  }
})

test('an Admin lists WebFetch hosts as a brand setting and saves the mode that opens every host as a technical one', async ({ request }) => {
  const prior = await brandValue(request, 't:webfetch')
  const modeRev = await settingRev(request, admin, 'technical', 't:webfetch_mode')
  try {
    const r = await call(request, admin, 'PUT', '/api/settings/brand/t%3Awebfetch', { json: { value: 'docs.example.com', ifRev: prior?.rev ?? 0 } })
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ key: 't:webfetch', value: 'docs.example.com' })
    // The list is no longer a technical key, and the mode is no brand key.
    expectError(await call(request, admin, 'PUT', '/api/settings/technical/t%3Awebfetch', { json: { value: 'docs.example.com', ifRev: 0 } }), 404, 'not_found', 'wrong_scope')
    expectError(await call(request, admin, 'PUT', '/api/settings/brand/t%3Awebfetch_mode', { json: { value: 'open', ifRev: 0 } }), 404, 'not_found', 'wrong_scope')
    const open = await call(request, admin, 'PUT', '/api/settings/technical/t%3Awebfetch_mode', { json: { value: 'open', ifRev: modeRev } })
    expect(open.status, open.text).toBe(200)
    expect(open.json).toMatchObject({ key: 't:webfetch_mode', value: 'open', rev: modeRev + 1 })
  } finally {
    // Back to the list (a reset), so no other spec sees every host open.
    const rev = await settingRev(request, admin, 'technical', 't:webfetch_mode')
    if (rev !== modeRev) expect((await call(request, admin, 'PUT', '/api/settings/technical/t%3Awebfetch_mode', { json: { value: null, ifRev: rev } })).status).toBe(200)
    expect((await putSetting(request, admin, 'brand', 't:webfetch', typeof prior?.value === 'string' ? prior.value : null)).status).toBe(200)
  }
})

test('a web search value stored while it was a technical setting survives the move: same value and rev, now a brand setting an Admin writes', async ({ request }) => {
  // As the Inhouse team's technical write stored it before M1-F (rows are keyed by owner and key, never by scope).
  const prior = readSql<{ value_json: string; rev: number }>("SELECT value_json, rev FROM settings WHERE owner = 'brand' AND key = 't:websearch'")
  writeSql("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:websearch', 'true', 7, 1, 'm_inhouse_before', 'r-before') ON CONFLICT (owner, key) DO UPDATE SET value_json = 'true', rev = 7")
  try {
    expect(await brandValue(request, 't:websearch')).toMatchObject({ key: 't:websearch', value: true, rev: 7 })
    const tech = (await call(request, admin, 'GET', '/api/settings/technical')).json.items.map((i: { key: string }) => i.key)
    expect(tech).not.toContain('t:websearch')
    const r = await call(request, admin, 'PUT', '/api/settings/brand/t%3Awebsearch', { json: { value: false, ifRev: 7 } })
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ value: false, rev: 8 })
  } finally {
    if (prior.length === 0) expect((await putSetting(request, admin, 'brand', 't:websearch', null)).status).toBe(200)
    else writeSql("UPDATE settings SET value_json = ?, rev = rev + 1 WHERE owner = 'brand' AND key = 't:websearch'", prior[0].value_json)
  }
})

test('a host list stored while it was a technical setting survives the move: same value and rev, now a brand setting an Admin writes', async ({ request }) => {
  const prior = readSql<{ value_json: string; rev: number }>("SELECT value_json, rev FROM settings WHERE owner = 'brand' AND key = 't:webfetch'")
  writeSql("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch', '\"docs.example.com\"', 9, 1, 'm_inhouse_before', 'r-before') ON CONFLICT (owner, key) DO UPDATE SET value_json = '\"docs.example.com\"', rev = 9")
  try {
    expect(await brandValue(request, 't:webfetch')).toMatchObject({ key: 't:webfetch', value: 'docs.example.com', rev: 9 })
    const tech = (await call(request, admin, 'GET', '/api/settings/technical')).json.items.map((i: { key: string }) => i.key)
    expect(tech).not.toContain('t:webfetch')
    const r = await call(request, admin, 'PUT', '/api/settings/brand/t%3Awebfetch', { json: { value: 'docs.example.com\nshop.example.com', ifRev: 9 } })
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ value: 'docs.example.com\nshop.example.com', rev: 10 })
    // A name the runner would refuse is not saved: it would fail every chat turn.
    const bad = await call(request, admin, 'PUT', '/api/settings/brand/t%3Awebfetch', { json: { value: 'erp.local', ifRev: 10 } })
    expect(bad.status, bad.text).toBe(400)
  } finally {
    if (prior.length === 0) expect((await putSetting(request, admin, 'brand', 't:webfetch', null)).status).toBe(200)
    else writeSql("UPDATE settings SET value_json = ?, rev = rev + 1 WHERE owner = 'brand' AND key = 't:webfetch'", prior[0].value_json)
  }
})

test('the monthly cap and the job budget: an Admin sets both, the job budget stays between $0.25 and $100, a Member gets 403', async ({ request }) => {
  const cap = await brandValue(request, 's:cap')
  try {
    for (const [value, status] of [['$100', 200], ['$0.25', 200], ['$40.50', 200], ['$100.01', 400], ['$101', 400], ['$0.24', 400], ['$0', 400], ['100', 400]] as const) {
      const r = await putSetting(request, admin, 'brand', 's:job_cap', value)
      expect(r.status, `${value} ${r.text}`).toBe(status)
      if (status === 400) expect(r.json).toEqual({ error: { code: 'invalid' } })
    }
    expect(await brandValue(request, 's:job_cap')).toMatchObject({ value: '$40.50' })
    expect((await putSetting(request, admin, 'brand', 's:cap', '$450')).status).toBe(200)
    expect(await brandValue(request, 's:cap')).toMatchObject({ value: '$450' })
    for (const [key, value] of [['s:job_cap', '$90'], ['s:cap', '$999']] as const) {
      const before = await brandValue(request, key)
      expectError(await call(request, dana, 'PUT', `/api/settings/brand/${encodeURIComponent(key)}`, { json: { value, ifRev: before!.rev } }), 403, 'forbidden')
      expect(await brandValue(request, key)).toEqual(before)
    }
  } finally {
    expect((await putSetting(request, admin, 'brand', 's:job_cap', null)).status).toBe(200)
    expect((await putSetting(request, admin, 'brand', 's:cap', cap?.value ?? null)).status).toBe(200)
  }
})
