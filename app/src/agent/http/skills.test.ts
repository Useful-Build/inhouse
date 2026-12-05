// The Skills page over a fake `fetch` (P6a brand skills: routes 79, 84, 85 and Stage 2 A1's 87). Ways it could show a person the wrong
// thing, written down first:
//  - a skill's page never gets its instructions, or reads them again on every visit;
//  - a refresh of the list drops instructions already read for a skill that hasn't changed, or keeps stale ones for one
//    that has;
//  - Delete is sent without the skill's rev, for one of ours, or leaves the skill listed; a refusal leaves it gone;
//  - sharing (route 87) is sent without the rev of the version the page read, or without the visibility asked for; a refusal leaves
//    the skill shown as shared; a stale rev doesn't show the skill as the server has it; the no_owner refusal isn't in plain words;
//  - a delayed refusal (or an older 409) puts back visibility, or the skill, over a newer rev a read has since shown;
//  - a built-in changed the same day keeps its old instructions in an open tab (the date doesn't move, the version does);
//  - the Inhouse team cannot read the skills list on start without a grant (route 79 is technical; route 84's text stays grant-gated).
import { describe, expect, test } from 'vitest'
import { HttpAgent } from './client'
import { me, reads, server } from './testing/fake-server'
import { MAKER_PRIVATE_SKILLS_FULL_TEXT, PRIVATE_SKILLS_FULL_TEXT, SHARE_RUN_FULL_TEXT, SHARE_TOO_LARGE_TEXT, TEAM_SKILLS_FULL_TEXT } from '../../../shared/protocol/skill-caps'
import type { Req, Routes } from './testing/fake-server'

const NOW = Date.UTC(2026, 5, 1, 12)
const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const OURS = { n: 'pdf', d: 'Makes a PDF.', icon: 'picture_as_pdf', need: 0, by: 'Inhouse team', used: '' }
const brand = (o: Record<string, unknown> = {}) => ({
  n: 'weekly-report', d: 'Writes the weekly report.', icon: 'menu_book', need: 0, by: 'Dana Example', used: '', mine: true,
  updatedAt: at(NOW - 60_000), id: 'bs_AAAAAAAAAAAAAAAAAAAAAA', rev: 2, canChange: true, ...o,
})
const body = (r: Req) => JSON.parse(r.body ?? 'null') as Record<string, unknown>

async function loaded(routes: Routes) {
  const s = server(routes)
  const agent = new HttpAgent({ fetch: s.fetch, now: () => NOW })
  await agent.whenLoaded()
  return { agent, ...s }
}

describe('the client: skills', () => {
  test("loadSkill reads a skill's instructions once (route 84), and a refresh keeps them while the skill hasn't changed", async () => {
    const page = { body: '# Weekly report\n\nRead the orders.', tools: [], updatedAt: at(NOW - 60_000) }
    let list = [OURS, brand()]
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': { body: page } })
    await agent.loadSkill('weekly-report')
    await agent.loadSkill('weekly-report')
    expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(1)
    const shown = () => agent.read().skills.find(s => s.n === 'weekly-report')!
    expect(shown().body).toBe(page.body)
    await agent.refresh('skills')
    expect(shown().body).toBe(page.body)
    // Changed since (a chat saved it again): the old instructions go, so the page reads the new ones.
    list = [OURS, brand({ rev: 3, updatedAt: at(NOW) })]
    await agent.refresh('skills')
    expect(shown().body).toBeUndefined()
    expect(shown().rev).toBe(3)
  })

  test('deleteSkill posts route 85 with the rev and takes it off the list; ours is refused without a call', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand()] }, 'POST /api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete': { body: brand() } })
    await expect(agent.deleteSkill('pdf')).rejects.toMatchObject({ code: 'forbidden' })
    await agent.deleteSkill('weekly-report')
    const post = calls.find(c => c.method === 'POST')!
    expect(post.path).toBe('/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete')
    expect(body(post)).toEqual({ ifRev: 2 })
    expect(agent.read().skills.map(s => s.n)).toEqual(['pdf'])
  })

  test("a refused delete puts the skill back: another member's (403) as it was, a stale one (409) as the server has it", async () => {
    const forbidden = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand()] }, 'POST /api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete': { status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } } })
    await expect(forbidden.agent.deleteSkill('weekly-report')).rejects.toMatchObject({ code: 'forbidden' })
    expect(forbidden.agent.read().skills.map(s => s.n)).toEqual(['pdf', 'weekly-report'])
    const current = brand({ rev: 3, d: 'Writes the weekly report, with returns.' })
    const stale = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand()] }, 'POST /api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete': { status: 409, body: { error: { code: 'conflict', current } } } })
    await expect(stale.agent.deleteSkill('weekly-report')).rejects.toMatchObject({ code: 'conflict' })
    expect(stale.agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ rev: 3, d: current.d })
  })

  test.each([null, { id: 'bs_AAAAAAAAAAAAAAAAAAAAAA', rev: 3 }])('handles a gone or invalid conflict record (%j)', async current => {
    const { agent } = await loaded({
      ...reads(), 'GET /api/skills': { body: [OURS, brand()] },
      'POST /api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete': { status: 409, body: { error: { code: 'conflict', current } } },
    })
    await expect(agent.deleteSkill('weekly-report')).rejects.toMatchObject({ code: 'conflict', current })
    expect(agent.read().skills).toEqual(current === null ? [OURS] : [OURS, brand()])
  })

  test('rolling back a failed delete restores only that skill after a refresh', async () => {
    const added = brand({ n: 'returns-report', id: 'bs_BBBBBBBBBBBBBBBBBBBBBB' })
    let list = [OURS, brand()]
    const deletePath = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/delete'
    const s = server({
      ...reads(), 'GET /api/skills': () => ({ body: list }),
      [`POST ${deletePath}`]: { status: 503, body: { error: { code: 'unavailable' } } },
    })
    const agent = new HttpAgent({ fetch: async (input, init) => {
      if (String(input).endsWith(deletePath)) {
        list = [{ ...OURS, d: 'Updated instructions.' }, added]
        await agent.refresh('skills')
      }
      return s.fetch(input, init)
    }, now: () => NOW })
    await agent.whenLoaded()
    await expect(agent.deleteSkill('weekly-report')).rejects.toMatchObject({ code: 'unavailable' })
    expect(agent.read().skills).toEqual([list[0], brand(), added])
  })

  test('the Inhouse team reads GET /api/skills on start without a grant, and does not read /api/skills/:name until asked', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/me': { body: me({ role: 'inhouse' }) }, 'GET /api/skills': { body: [OURS, brand({ canChange: false })] } })
    expect(calls.map(c => c.path)).toContain('/api/skills')
    expect(calls.some(c => c.path.startsWith('/api/skills/'))).toBe(false)
    expect(agent.read().skills.map(s => [s.n, s.by, s.canChange])).toEqual([
      ['pdf', 'Inhouse team', undefined],
      ['weekly-report', 'Dana Example', false],
    ])
  })

  test("loadSkill takes the rev and sharing of the version the page read (route 84), so the sharing click sends that rev", async () => {
    const page = { body: '# Weekly report', tools: [], updatedAt: at(NOW - 60_000), id: 'bs_AAAAAAAAAAAAAAAAAAAAAA', rev: 5, description: 'Writes the weekly report.', visibility: 'private' }
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] }, 'GET /api/skills/weekly-report': { body: page } })
    await agent.loadSkill('weekly-report')
    expect(agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ rev: 5, visibility: 'private', body: page.body })
  })

  test('setSkillSharing posts route 87 with the visibility and the rev, shows it at once and keeps the server answer', async () => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] }, [`POST ${path}`]: { body: brand({ rev: 3, visibility: 'team' }) } })
    const done = agent.setSkillSharing('weekly-report', 'team')
    expect(agent.read().skills.find(s => s.n === 'weekly-report')!.visibility).toBe('team')
    await done
    const post = calls.find(c => c.method === 'POST')!
    expect(post.path).toBe(path)
    expect(body(post)).toEqual({ visibility: 'team', ifRev: 2 })
    expect(agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ visibility: 'team', rev: 3 })
  })

  test("one of ours has no sharing: refused without a call", async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand()] } })
    await expect(agent.setSkillSharing('pdf', 'team')).rejects.toMatchObject({ code: 'forbidden' })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })

  test("a refused sharing puts it back: no_owner says to delete the skill, a stale rev (409) shows the skill as the server has it", async () => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    const gone = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'team', by: 'a former member' })] }, [`POST ${path}`]: { status: 403, body: { error: { code: 'forbidden', reason: 'no_owner' } } } })
    await expect(gone.agent.setSkillSharing('weekly-report', 'private')).rejects.toMatchObject({ code: 'forbidden', reason: 'no_owner', message: expect.stringContaining('delete it instead') })
    expect(gone.agent.read().skills.find(s => s.n === 'weekly-report')!.visibility).toBe('team')
    const current = brand({ rev: 4, visibility: 'team' })
    const stale = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] }, [`POST ${path}`]: { status: 409, body: { error: { code: 'conflict', current } } } })
    await expect(stale.agent.setSkillSharing('weekly-report', 'team')).rejects.toMatchObject({ code: 'conflict' })
    expect(stale.agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ rev: 4, visibility: 'team' })
  })

  test.each([
    ['team_skill_limit', 'team', true, TEAM_SKILLS_FULL_TEXT],
    ['skills_run_limit', 'team', true, SHARE_RUN_FULL_TEXT],
    ['skills_too_large', 'team', true, SHARE_TOO_LARGE_TEXT],
    // Taking back is refused when the maker is at 10: the person's own words for their own skill, the maker's for an admin's.
    ['private_skill_limit', 'private', true, PRIVATE_SKILLS_FULL_TEXT],
    ['private_skill_limit', 'private', false, MAKER_PRIVATE_SKILLS_FULL_TEXT],
  ] as const)('a sharing refused at a skill cap (%s, to %s, made by me: %s) says which cap, the number and what to do, and puts the skill back', async (reason, to, madeByMe, words) => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    const from = to === 'team' ? 'private' : 'team'
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: from, madeByMe })] }, [`POST ${path}`]: { status: 400, body: { error: { code: 'invalid', reason } } } })
    await expect(agent.setSkillSharing('weekly-report', to)).rejects.toMatchObject({ code: 'invalid', reason, message: words })
    expect(agent.read().skills.find(s => s.n === 'weekly-report')!.visibility).toBe(from)
  })

  test('the take-back words differ by who made the skill, and never tell an admin about their own count', () => {
    expect(MAKER_PRIVATE_SKILLS_FULL_TEXT).not.toBe(PRIVATE_SKILLS_FULL_TEXT)
    expect(MAKER_PRIVATE_SKILLS_FULL_TEXT).toContain('The person who made this skill')
    expect(PRIVATE_SKILLS_FULL_TEXT).toMatch(/^You already have 10 private skills/)
  })

  test("a stale rev drops the instructions read at the old rev, so the page reads them again and the next Share sends the rev of the version shown", async () => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    const old = { body: '# Old', tools: [], updatedAt: at(NOW - 60_000), id: 'bs_AAAAAAAAAAAAAAAAAAAAAA', rev: 2, description: 'Writes the weekly report.', visibility: 'private' }
    let page: typeof old = old
    let post = 0
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] },
      'GET /api/skills/weekly-report': () => ({ body: page }),
      [`POST ${path}`]: () => (++post === 1 ? { status: 409, body: { error: { code: 'conflict', current: brand({ rev: 4, visibility: 'private' }) } } } : { body: brand({ rev: 5, visibility: 'team' }) }),
    })
    await agent.loadSkill('weekly-report')
    expect(agent.read().skills.find(s => s.n === 'weekly-report')!.body).toBe('# Old')
    await expect(agent.setSkillSharing('weekly-report', 'team')).rejects.toMatchObject({ code: 'conflict' })
    // The old body is gone (the page's effect asks route 84 again), never shown beside the newer rev.
    expect(agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ rev: 4 })
    expect(agent.read().skills.find(s => s.n === 'weekly-report')!.body).toBeUndefined()
    page = { ...old, body: '# New', rev: 4 }
    await agent.loadSkill('weekly-report')
    expect(agent.read().skills.find(s => s.n === 'weekly-report')).toMatchObject({ rev: 4, body: '# New' })
    await agent.setSkillSharing('weekly-report', 'team')
    expect(body(calls.filter(c => c.method === 'POST').at(-1)!)).toEqual({ visibility: 'team', ifRev: 4 })
  })

  test('a delayed refusal leaves a newer rev (a read landed while the write was on its way) as it is', async () => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    let list = [OURS, brand({ visibility: 'private' })]
    const s = server({ ...reads(), 'GET /api/skills': () => ({ body: list }), [`POST ${path}`]: { status: 400, body: { error: { code: 'invalid', reason: 'team_skill_limit' } } } })
    let release = () => {}
    const gate = new Promise<void>(r => { release = r })
    const slow: typeof fetch = async (i, init) => { if (init?.method === 'POST') await gate; return s.fetch(i, init) }
    const agent = new HttpAgent({ fetch: slow, now: () => NOW })
    await agent.whenLoaded()
    const write = agent.setSkillSharing('weekly-report', 'team')
    const refused = expect(write).rejects.toMatchObject({ code: 'invalid' })
    // Someone else changed it meanwhile: the read shows rev 4, shared.
    list = [OURS, brand({ rev: 4, visibility: 'team' })]
    await agent.refresh('skills')
    release()
    await refused
    expect(agent.read().skills.find(x => x.n === 'weekly-report')).toMatchObject({ rev: 4, visibility: 'team' })
  })

  test('a delayed 409 older than the rev on screen does not overwrite it', async () => {
    const path = '/api/skills/brand/bs_AAAAAAAAAAAAAAAAAAAAAA/sharing'
    let list = [OURS, brand({ visibility: 'private' })]
    const s = server({ ...reads(), 'GET /api/skills': () => ({ body: list }), [`POST ${path}`]: { status: 409, body: { error: { code: 'conflict', current: brand({ rev: 3, visibility: 'private' }) } } } })
    let release = () => {}
    const gate = new Promise<void>(r => { release = r })
    const slow: typeof fetch = async (i, init) => { if (init?.method === 'POST') await gate; return s.fetch(i, init) }
    const agent = new HttpAgent({ fetch: slow, now: () => NOW })
    await agent.whenLoaded()
    const refused = expect(agent.setSkillSharing('weekly-report', 'team')).rejects.toMatchObject({ code: 'conflict' })
    list = [OURS, brand({ rev: 5, visibility: 'team' })]
    await agent.refresh('skills')
    release()
    await refused
    expect(agent.read().skills.find(x => x.n === 'weekly-report')).toMatchObject({ rev: 5, visibility: 'team' })
  })

  test("a built-in edited the same day (same date, new version) drops the held instructions on a refresh", async () => {
    const day = at(Date.UTC(2026, 11, 4))
    let list = [{ ...OURS, updatedAt: day, version: 'aaaa' }]
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/pdf': { body: { body: '# PDF', tools: [], updatedAt: day, version: 'aaaa' } } })
    await agent.loadSkill('pdf')
    await agent.refresh('skills')
    expect(agent.read().skills.find(x => x.n === 'pdf')).toMatchObject({ body: '# PDF', version: 'aaaa' })
    list = [{ ...OURS, updatedAt: day, version: 'bbbb' }]
    await agent.refresh('skills')
    expect(agent.read().skills.find(x => x.n === 'pdf')!.body).toBeUndefined()
  })
})
