// Brand skills (P6a, master plan standing decision 6; Stage 2 A1 sharing): routes 79, 84, 85 and 87 and the
// `skill_save` tool. Oracles are the decisions' text, written out here and never read from the server's rows:
//  - a member or an admin makes a skill in a chat; it's theirs alone ("Just me") at once (no approval), listed after
//    ours with its maker's name, and its frontmatter is dropped;
//  - a private skill is seen by its maker and admins only (another member and the Inhouse team get nothing of it, not
//    even a 403); a person's click shares it with the team (route 87, at its rev) or takes it back: its maker or an admin;
//  - only its maker changes it in a chat, and only while it's private; nobody changes a team skill in a chat;
//  - its maker or an admin deletes it (route 85, at its rev); another member can't;
//  - the Inhouse team reads the skills list without a grant (route 79 is technical) and a team skill's full text only
//    under a live grant (route 84), and changes, shares or deletes none; a token for another brand's app is refused;
//  - each write leaves one audit line that holds the skill's id only, never its name or text.
// The chat part needs containers (the per-PR deployment); the rest seeds its rows in the local D1.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, audOf, call, endLiveGrants, expectError, mint } from './kit.ts'
import type { Actor } from './kit.ts'
import { auditMax, expectOneLine, readSql, writeSql } from './db.ts'
import { answerOf, createChat, needsContainer, send, textOf } from './chat-kit.ts'
import { memberIdOf, needsLocalD1 } from './watch-kit.ts'
import { BRAND_SKILL_REFUSED_ANSWER, BRAND_SKILL_SAVED_ANSWER } from '../../test/scripted-model/scenarios.ts'
import { randomBytes } from 'node:crypto'

const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')
const inhouse = actor('inhouse')
test.describe.configure({ mode: 'serial' })

const OURS = ['dataviz', 'pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse']
const SECRET = `E2E-brand-skill-text-${Date.now().toString(36)}`
interface Def { n: string; by: string; mine?: boolean; canChange?: boolean; id?: string; rev?: number; visibility?: 'private' | 'team' }

const list = async (request: APIRequestContext, who: Actor): Promise<Def[]> => {
  const r = await call(request, who, 'GET', '/api/skills')
  expect(r.status, r.text).toBe(200)
  return r.json as Def[]
}
const del = (request: APIRequestContext, who: Actor, id: string, ifRev: number) => call(request, who, 'POST', `/api/skills/brand/${id}/delete`, { json: { ifRev } })
const share = (request: APIRequestContext, who: Actor, id: string, visibility: 'private' | 'team', ifRev: number) =>
  call(request, who, 'POST', `/api/skills/brand/${id}/sharing`, { json: { visibility, ifRev } })
const seed = (name: string, by: string, visibility: 'private' | 'team' = 'team'): string => {
  const id = `bs_${randomBytes(16).toString('base64url')}`
  writeSql(`INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    id, name, `Does ${name}.`, `Read the orders.\n\n${SECRET}`, by, Date.now(), by, Date.now(), visibility)
  return id
}
const clean = () => writeSql("DELETE FROM brand_skills WHERE name LIKE 'e2e-%'")

test.describe('routes (seeded in the local D1)', () => {
  test.beforeAll(async ({ request }) => {
    needsLocalD1()
    await endLiveGrants(request)
    clean()
  })
  test.afterAll(() => clean())

  test("everyone lists ours, then the brand's with its maker's name; only its maker and an admin may change it", async ({ request }) => {
    seed('e2e-list-skill', await memberIdOf(request, dana))
    for (const [who, may] of [[dana, true], [leo, false], [admin, true]] as const) {
      const skills = await list(request, who)
      expect(skills.slice(0, OURS.length).map(s => s.n)).toEqual(OURS)
      for (const s of skills.slice(0, OURS.length)) expect([s.by, s.mine]).toEqual(['Inhouse team', undefined])
      const mine = skills.find(s => s.n === 'e2e-list-skill')
      expect(mine).toMatchObject({ mine: true, canChange: may, rev: 1, visibility: 'team' })
      expect(mine!.by).not.toBe('Inhouse team')
    }
    const page = await call(request, leo, 'GET', '/api/skills/e2e-list-skill')
    expect(page.status, page.text).toBe(200)
    expect(page.json.body).toBe(`Read the orders.\n\n${SECRET}`)
    const ours = await call(request, leo, 'GET', '/api/skills/pdf')
    expect([ours.status, ours.json.body.startsWith('---')]).toEqual([200, false])
    expectError(await call(request, leo, 'GET', '/api/skills/e2e-no-such-skill'), 404, 'not_found')
  })

  test('the Inhouse team reads the list without a grant, reads a skill\'s text only under a live grant, and deletes nothing; another brand\'s token is refused', async ({ request }) => {
    const id = seed('e2e-grant-skill', await memberIdOf(request, dana))
    expect((await list(request, inhouse)).find(s => s.n === 'e2e-grant-skill')).toMatchObject({ canChange: false })
    expectError(await call(request, inhouse, 'GET', '/api/skills/e2e-grant-skill'), 403, 'forbidden', 'grant_required')
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    try {
      const page = await call(request, inhouse, 'GET', '/api/skills/e2e-grant-skill')
      expect(page.status, page.text).toBe(200)
      expectError(await del(request, inhouse, id, 1), 403, 'forbidden')
    } finally {
      await endLiveGrants(request)
    }
    // A token minted for another app's audience (another brand's Access app) never reaches the routes.
    const foreign = await mint(dana, { aud: audOf('inhouse') })
    for (const [method, path] of [['GET', '/api/skills'], ['GET', '/api/skills/e2e-grant-skill'], ['POST', `/api/skills/brand/${id}/delete`]] as const) {
      const r = await call(request, dana, method, path, { token: foreign, ...(method === 'POST' ? { json: { ifRev: 1 } } : {}) })
      expect([401, 403], `${method} ${path}`).toContain(r.status)
    }
    expect(readSql<{ n: number }>("SELECT count(*) AS n FROM brand_skills WHERE name = 'e2e-grant-skill'")[0]!.n).toBe(1)
  })

  test('delete: another member is refused, a stale rev is a conflict, the maker and an admin delete, each with one line holding the id only', async ({ request }) => {
    const danaId = await memberIdOf(request, dana)
    const a = seed('e2e-delete-a', danaId)
    const b = seed('e2e-delete-b', danaId)
    let mark = auditMax()
    expectError(await del(request, leo, a, 1), 403, 'forbidden', 'not_owner')
    expect((await del(request, dana, a, 9)).status).toBe(409)
    expectError(await del(request, dana, 'bs_AAAAAAAAAAAAAAAAAAAAAA', 1), 404, 'not_found')
    expect(readSql<{ n: number }>("SELECT count(*) AS n FROM audit_log WHERE id > ? AND action LIKE 'brand_skill.%'", mark)[0]!.n).toBe(0)
    expect((await del(request, dana, a, 1)).status).toBe(200)
    const line = expectOneLine(mark, 'brand_skill.deleted', danaId, ['e2e-delete-a', SECRET, 'Does'])
    expect(JSON.parse(line.args_json)).toEqual({ skillId: a })
    mark = auditMax()
    expect((await del(request, admin, b, 1)).status).toBe(200)
    expectOneLine(mark, 'brand_skill.deleted', await memberIdOf(request, admin), ['e2e-delete-b', SECRET])
    const names = (await list(request, dana)).map(s => s.n)
    expect(names).not.toContain('e2e-delete-a')
    expect(names).not.toContain('e2e-delete-b')
  })

  test('a private skill is its maker\'s and the admins\' to see; another member and the Inhouse team get nothing of it', async ({ request }) => {
    const id = seed('e2e-private-skill', await memberIdOf(request, dana), 'private')
    for (const who of [dana, admin]) {
      expect((await list(request, who)).find(s => s.n === 'e2e-private-skill')).toMatchObject({ visibility: 'private', canChange: true })
      expect((await call(request, who, 'GET', '/api/skills/e2e-private-skill')).json.body).toBe(`Read the orders.\n\n${SECRET}`)
    }
    expect((await list(request, leo)).map(s => s.n)).not.toContain('e2e-private-skill')
    expectError(await call(request, leo, 'GET', '/api/skills/e2e-private-skill'), 404, 'not_found')
    expectError(await del(request, leo, id, 1), 404, 'not_found')
    expectError(await share(request, leo, id, 'team', 1), 404, 'not_found')
    expect((await list(request, inhouse)).map(s => s.n)).not.toContain('e2e-private-skill')
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    try {
      const r = await call(request, inhouse, 'GET', '/api/skills/e2e-private-skill')
      expectError(r, 404, 'not_found')
      expect(r.text).not.toContain(SECRET)
    } finally {
      await endLiveGrants(request)
    }
  })

  test('sharing (route 87): its maker shares it at the rev they saw, an admin takes it back; each change one line holding the id only; a stale rev is a conflict; the Inhouse team never', async ({ request }) => {
    const danaId = await memberIdOf(request, dana)
    const id = seed('e2e-share-skill', danaId, 'private')
    let mark = auditMax()
    expect((await share(request, dana, id, 'team', 9)).status).toBe(409)
    expectError(await share(request, inhouse, id, 'team', 1), 403, 'forbidden')
    expect(readSql<{ n: number }>("SELECT count(*) AS n FROM audit_log WHERE id > ? AND action LIKE 'brand_skill.%'", mark)[0]!.n).toBe(0)
    const on = await share(request, dana, id, 'team', 1)
    expect(on.status, on.text).toBe(200)
    expect(on.json).toMatchObject({ n: 'e2e-share-skill', visibility: 'team', rev: 2 })
    const line = expectOneLine(mark, 'brand_skill.shared', danaId, ['e2e-share-skill', SECRET, 'Does'])
    expect(JSON.parse(line.args_json)).toEqual({ skillId: id })
    expect((await list(request, leo)).find(s => s.n === 'e2e-share-skill')).toMatchObject({ visibility: 'team', canChange: false })
    expect((await call(request, leo, 'GET', '/api/skills/e2e-share-skill')).json.body).toBe(`Read the orders.\n\n${SECRET}`)
    expectError(await share(request, leo, id, 'private', 2), 403, 'forbidden', 'not_owner')
    mark = auditMax()
    const off = await share(request, admin, id, 'private', 2)
    expect(off.status, off.text).toBe(200)
    expect(off.json).toMatchObject({ visibility: 'private', rev: 3 })
    expectOneLine(mark, 'brand_skill.unshared', await memberIdOf(request, admin), ['e2e-share-skill', SECRET])
    expect((await list(request, leo)).map(s => s.n)).not.toContain('e2e-share-skill')
  })
})

test.describe('skill_save in a chat (containers)', { tag: '@remote' }, () => {
  test.beforeAll(() => {
    needsContainer()
    clean()
  })
  test.afterAll(() => clean())

  const ask = async (request: APIRequestContext, who: Actor, scenario: string): Promise<string> => {
    const chat = await createChat(request, who)
    const sent = await send(request, who, chat, `Save the weekly report skill (scenario:${scenario})`)
    return textOf(await answerOf(request, who, chat, sent.turnId))
  }

  test('a member makes one (frontmatter dropped, Just me at once); only they change it in a chat, and only until it is shared', async ({ request }) => {
    const original = '# Weekly report\n\nRead the wholesale orders.'
    expect(await ask(request, dana, 'skill-save')).toContain(BRAND_SKILL_SAVED_ANSWER)
    const made = (await list(request, dana)).find(s => s.n === 'e2e-weekly-report')
    expect(made).toMatchObject({ mine: true, rev: 1, visibility: 'private' })
    expect((await call(request, dana, 'GET', '/api/skills/e2e-weekly-report')).json.body).toBe(original)
    expect((await list(request, leo)).map(s => s.n)).not.toContain('e2e-weekly-report')

    // Another member and an admin: the agent can't change it (the name is taken).
    for (const who of [leo, admin]) expect(await ask(request, who, 'skill-save-change')).toContain(BRAND_SKILL_REFUSED_ANSWER)
    expect((await call(request, dana, 'GET', '/api/skills/e2e-weekly-report')).json.body).toBe(original)

    expect(await ask(request, dana, 'skill-save-change')).toContain(BRAND_SKILL_SAVED_ANSWER)
    const changed = (await list(request, dana)).find(s => s.n === 'e2e-weekly-report')
    expect(changed).toMatchObject({ rev: 2, visibility: 'private' })
    expect((await call(request, dana, 'GET', '/api/skills/e2e-weekly-report')).json.body).toContain('and the returns')

    // Shared with the team: nobody changes it in a chat, its maker included.
    expect((await share(request, dana, changed!.id!, 'team', 2)).status).toBe(200)
    expect(await ask(request, dana, 'skill-save-change')).toContain(BRAND_SKILL_REFUSED_ANSWER)
    expect((await list(request, leo)).find(s => s.n === 'e2e-weekly-report')).toMatchObject({ rev: 3, visibility: 'team' })
  })
})
