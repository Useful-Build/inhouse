// The Skills page over a fake `fetch` (P6a brand skills: routes 79, 84, 85 and Stage 2 A1's 87). Ways it could show a person the wrong
// thing, written down first:
//  - a skill's page never gets its instructions, or reads them again on every visit;
//  - a refresh of the list drops instructions already read for a skill that hasn't changed, or keeps stale ones for one
//    that has;
//  - Delete is sent without the skill's rev, for one of ours, or leaves the skill listed; a refusal leaves it gone;
//  - sharing (route 87) is sent without the rev of the version the page read, or without the visibility asked for; a refusal leaves
//    the skill shown as shared; a stale rev doesn't show the skill as the server has it; the no_owner refusal isn't in plain words;
//  - the Inhouse team cannot read the skills list on start without a grant (route 79 is technical; route 84's text stays grant-gated).
import fc from 'fast-check'
import { describe, expect, test, vi } from 'vitest'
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
const BRAND_ID = 'bs_AAAAAAAAAAAAAAAAAAAAAA'
/** Route 84's answer for the brand skill: the version it read (id, rev) and its sharing. */
const brandPage = (o: Record<string, unknown> = {}) => ({
  body: '# Weekly report\n\nRead the orders.', tools: [], references: [], updatedAt: at(NOW - 60_000), id: BRAND_ID, rev: 2, description: 'Writes the weekly report.', visibility: 'private', ...o,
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
    const page = brandPage()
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

  test('opening a skill of ours (route 79 and route 84 both send its date): a list refresh keeps the instructions and route 84 is read once (U-07)', async () => {
    const date = at(NOW - 3_600_000)
    const page = { body: '# PDF files\n\nMake one.', references: [], tools: [], updatedAt: date }
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [{ ...OURS, updatedAt: date }] }, 'GET /api/skills/pdf': { body: page } })
    await agent.loadSkill('pdf')
    await agent.refresh('skills')
    await agent.refresh('skills')
    await agent.loadSkill('pdf')
    expect(agent.read().skills[0]).toMatchObject({ n: 'pdf', body: page.body, updatedAt: date })
    expect(calls.filter(c => c.path === '/api/skills/pdf')).toHaveLength(1)
  })

  test('a list entry with no date never throws the instructions away; one dated later does', async () => {
    const page = { body: '# PDF files', references: [{ path: 'references/forms.md', title: 'Forms', body: '# Forms' }], tools: [], updatedAt: at(NOW - 1000) }
    let list: unknown[] = [OURS]
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/pdf': { body: page } })
    await agent.loadSkill('pdf')
    await agent.refresh('skills')
    expect(agent.read().skills[0]).toMatchObject({ body: page.body, references: page.references })
    list = [{ ...OURS, updatedAt: at(NOW - 1000) }]
    await agent.refresh('skills')
    expect(agent.read().skills[0]!.body).toBe(page.body)
    list = [{ ...OURS, updatedAt: at(NOW) }]
    await agent.refresh('skills')
    expect(agent.read().skills[0]!.body).toBeUndefined()
    expect(agent.read().skills[0]!.references).toBeUndefined()
  })

  test('two asks for one skill while its read is in flight share it: route 84 is called once, and both settle', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>(r => { release = r })
    const page = { body: '# PDF files', references: [], tools: [], updatedAt: at(NOW) }
    const s = server({ ...reads(), 'GET /api/skills': { body: [OURS] }, 'GET /api/skills/pdf': { body: page } })
    // The page's answer waits for `held`.
    const fetchHeld: typeof fetch = async (input, init) => { if (String(input).endsWith('/api/skills/pdf')) await held; return s.fetch(input, init) }
    const agent = new HttpAgent({ fetch: fetchHeld, now: () => NOW })
    await agent.whenLoaded()
    const a = agent.loadSkill('pdf')
    const b = agent.loadSkill('pdf')
    release()
    await Promise.all([a, b])
    expect(s.calls.filter(c => c.path === '/api/skills/pdf')).toHaveLength(1)
    // Settled, so the next ask for a skill that failed reads again (see below), and one that loaded reads nothing.
    await agent.loadSkill('pdf')
    expect(s.calls.filter(c => c.path === '/api/skills/pdf')).toHaveLength(1)
  })

  test('a failed read is not remembered: the next ask reads again', async () => {
    let n = 0
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': { body: [OURS] },
      'GET /api/skills/pdf': () => (++n === 1 ? { status: 500, body: { error: { code: 'internal' } } } : { body: { body: '# PDF files', references: [], tools: [], updatedAt: at(NOW) } }),
    })
    await expect(agent.loadSkill('pdf')).rejects.toBeDefined()
    await agent.loadSkill('pdf')
    expect(agent.read().skills[0]!.body).toBe('# PDF files')
    expect(calls.filter(c => c.path === '/api/skills/pdf')).toHaveLength(2)
  })

  const PAGE_URL = '/api/skills/pdf'
  /** A client over a list and a page whose dates the test sets (minutes after NOW; `listAt` undefined: the list sends no date). */
  async function dated() {
    const state: { listAt: number | undefined; pageAt: number } = { listAt: undefined, pageAt: 0 }
    const day = (t: number) => at(NOW + t * 60_000)
    const s = await loaded({
      ...reads(),
      'GET /api/skills': () => ({ body: [{ ...OURS, ...(state.listAt === undefined ? {} : { updatedAt: day(state.listAt) }) }] }),
      [`GET ${PAGE_URL}`]: () => ({ body: { body: '# PDF files', references: [], tools: [], updatedAt: day(state.pageAt) } }),
    })
    return { ...s, state, reads: () => s.calls.filter(c => c.path === PAGE_URL).length, body: () => s.agent.read().skills[0]!.body }
  }
  const dates = fc.integer({ min: 0, max: 4 })

  test('property: after any run of list refreshes and page reads the instructions are held exactly until a list dated later arrives, and each read happens only when none are held', async () => {
    const step = fc.record({ k: fc.constantFrom('list' as const, 'page' as const), t: dates })
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async steps => {
      const x = await dated()
      let held: number | null = null // the date of the instructions held; null for none
      for (const s of steps) {
        const before = x.reads()
        if (s.k === 'list') {
          x.state.listAt = s.t
          await x.agent.refresh('skills')
          if (held !== null && s.t > held) held = null
          expect(x.reads()).toBe(before)
        } else {
          x.state.pageAt = s.t
          await x.agent.loadSkill('pdf')
          expect(x.reads() - before, JSON.stringify(steps)).toBe(held === null ? 1 : 0)
          held ??= s.t
        }
        expect(x.body() !== undefined, JSON.stringify(steps)).toBe(held !== null)
      }
    }), { numRuns: 60 })
  })

  test('property: when a list refresh and the page read overlap, in either order, the instructions are never lost to a list that is not dated later', async () => {
    await fc.assert(fc.asyncProperty(fc.option(dates, { nil: undefined }), dates, fc.boolean(), async (listAt, pageAt, listFirst) => {
      const x = await dated()
      x.state.listAt = listAt
      x.state.pageAt = pageAt
      const list = () => x.agent.refresh('skills')
      const page = () => x.agent.loadSkill('pdf')
      await Promise.all(listFirst ? [list(), page()] : [page(), list()])
      expect(x.reads()).toBe(1)
      // The page and the list answer in either order; only a list dated later than the page may take the instructions off, and the page then reads them again.
      if (listAt === undefined || listAt <= pageAt) expect(x.body()).toBe('# PDF files')
      await x.agent.loadSkill('pdf')
      expect(x.body()).toBe('# PDF files')
      expect(x.reads()).toBeLessThanOrEqual(2)
    }), { numRuns: 60 })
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
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] }, 'GET /api/skills/weekly-report': { body: brandPage() }, [`POST ${path}`]: { body: brand({ rev: 3, visibility: 'team' }) } })
    await agent.loadSkill('weekly-report')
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
    const gone = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'team', by: 'a former member' })] }, 'GET /api/skills/weekly-report': { body: brandPage({ visibility: 'team' }) }, [`POST ${path}`]: { status: 403, body: { error: { code: 'forbidden', reason: 'no_owner' } } } })
    await gone.agent.loadSkill('weekly-report')
    await expect(gone.agent.setSkillSharing('weekly-report', 'private')).rejects.toMatchObject({ code: 'forbidden', reason: 'no_owner', message: expect.stringContaining('delete it instead') })
    expect(gone.agent.read().skills.find(s => s.n === 'weekly-report')!.visibility).toBe('team')
    const current = brand({ rev: 4, visibility: 'team' })
    const stale = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: 'private' })] }, 'GET /api/skills/weekly-report': { body: brandPage() }, [`POST ${path}`]: { status: 409, body: { error: { code: 'conflict', current } } } })
    await stale.agent.loadSkill('weekly-report')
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
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ visibility: from, madeByMe })] }, 'GET /api/skills/weekly-report': { body: brandPage({ visibility: from }) }, [`POST ${path}`]: { status: 400, body: { error: { code: 'invalid', reason } } } })
    await agent.loadSkill('weekly-report')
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

  // ----- a wrong version of a skill never reaches the screen or Share (round-1 review) -----
  const ID_B = 'bs_BBBBBBBBBBBBBBBBBBBBBB'
  const mine = (agent: HttpAgent) => agent.read().skills.find(s => s.n === 'weekly-report')
  /** A client whose route 84 answers wait for the test to let them go, one gate per call, in the order the calls come. */
  async function gated(routes: Routes) {
    const gates: { release: () => void }[] = []
    const s = server({ ...reads(), ...routes })
    const fetchGated: typeof fetch = async (input, init) => {
      if (String(input).includes('/api/skills/weekly-report')) {
        const mark = s.calls.filter(c => c.path === '/api/skills/weekly-report').length // calls so far, before this one is recorded
        const gate = new Promise<void>(r => { gates[mark] = { release: r } })
        const res = await s.fetch(input, init) // recorded now: the answer is built when the call is made, the wait is after
        await gate
        return res
      }
      return s.fetch(input, init)
    }
    const agent = new HttpAgent({ fetch: fetchGated, now: () => NOW })
    await agent.whenLoaded()
    return { agent, calls: s.calls, release: (i: number) => gates[i]!.release() }
  }

  test('an edit that leaves the date equal (or earlier) still moves the rev: the old instructions go, and Share is refused until the new ones are read, then sent at their rev', async () => {
    const date = at(NOW - 60_000)
    let list = [OURS, brand({ rev: 2, updatedAt: date })]
    let page = brandPage({ rev: 2, updatedAt: date })
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': () => ({ body: page }),
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { body: brand({ rev: 4, visibility: 'team' }) },
    })
    await agent.loadSkill('weekly-report')
    expect(mine(agent)).toMatchObject({ rev: 2, body: page.body })
    // Same date and an earlier one, both with a newer rev (a clock that went back, or two saves in one second).
    for (const updatedAt of [date, at(NOW - 120_000)]) {
      list = [OURS, brand({ rev: 3, updatedAt })]
      await agent.refresh('skills')
      expect(mine(agent), `updatedAt ${updatedAt.ms}`).toMatchObject({ rev: 3 })
      expect(mine(agent)!.body).toBeUndefined()
      list = [OURS, brand({ rev: 2, updatedAt: date })]
      await agent.refresh('skills')
      await agent.loadSkill('weekly-report')
    }
    list = [OURS, brand({ rev: 3, updatedAt: date })]
    await agent.refresh('skills')
    // The new version's instructions have not been read: Share has no version to share, so it sends nothing.
    await expect(agent.setSkillSharing('weekly-report', 'team')).rejects.toMatchObject({ code: 'conflict' })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    expect(mine(agent)!.visibility).not.toBe('team')
    page = brandPage({ rev: 3, body: '# Edited\n\nNew steps.', updatedAt: date })
    await agent.loadSkill('weekly-report')
    expect(mine(agent)).toMatchObject({ rev: 3, body: '# Edited\n\nNew steps.' })
    await agent.setSkillSharing('weekly-report', 'team')
    expect(body(calls.find(c => c.method === 'POST')!)).toEqual({ visibility: 'team', ifRev: 3 })
  })

  test("a late route 84 answer for a deleted skill never goes onto a new skill made under the same name: it is dropped and the current one is read", async () => {
    let list = [OURS, brand({ id: BRAND_ID, rev: 2 })]
    let call = 0
    const { agent, calls, release } = await gated({
      'GET /api/skills': () => ({ body: list }),
      'GET /api/skills/weekly-report': () => ({ body: ++call === 1 ? brandPage({ body: '# The deleted one\n\nSECRET-A' }) : brandPage({ id: ID_B, rev: 1, body: '# The new one' }) }),
    })
    const first = agent.loadSkill('weekly-report') // the old skill's page is on its way, held
    // Meanwhile the skill was deleted and a new one made under its name (another id, rev 1).
    list = [OURS, brand({ id: ID_B, rev: 1 })]
    await agent.refresh('skills')
    expect(mine(agent)).toMatchObject({ id: ID_B, rev: 1 })
    release(0) // the held answer for the deleted skill arrives
    // It is dropped, and the current skill's page is asked for (the second call, held in its turn).
    await vi.waitFor(() => expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2))
    expect(JSON.stringify(agent.read().skills)).not.toContain('SECRET-A')
    release(1)
    await first
    expect(JSON.stringify(agent.read().skills)).not.toContain('SECRET-A')
    expect(mine(agent)).toMatchObject({ id: ID_B, rev: 1, body: '# The new one' })
    expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2)
  })

  test('a late answer for an older rev is dropped too (the list moved on while it was out), and a second ask while it is out shares the read of the current one', async () => {
    let list = [OURS, brand({ rev: 2 })]
    let call = 0
    const { agent, calls, release } = await gated({
      'GET /api/skills': () => ({ body: list }),
      'GET /api/skills/weekly-report': () => ({ body: ++call === 1 ? brandPage({ rev: 2, body: '# Old steps' }) : brandPage({ rev: 3, body: '# New steps' }) }),
    })
    const first = agent.loadSkill('weekly-report')
    list = [OURS, brand({ rev: 3 })]
    await agent.refresh('skills')
    release(0)
    // The old answer is dropped and the current version is asked for. Asked again for it while it is out: one read, not two.
    await vi.waitFor(() => expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2))
    const a = agent.loadSkill('weekly-report'), b = agent.loadSkill('weekly-report')
    release(1)
    await Promise.all([first, a, b])
    expect(mine(agent)).toMatchObject({ rev: 3, body: '# New steps' })
    expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2)
  })

  test('a skill deleted while its page is out: the answer finds nothing to go onto, and no entry comes back', async () => {
    let list = [OURS, brand()]
    const { agent, release } = await gated({ 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': { body: brandPage() } })
    const read = agent.loadSkill('weekly-report')
    list = [OURS]
    await agent.refresh('skills')
    release(0)
    await read
    expect(agent.read().skills.map(s => s.n)).toEqual(['pdf'])
  })

  test('the list is behind a delete and make-again: the page answers for the new id while the entry is the old one. The answer is not attached; the list is read again and the page asked once more', async () => {
    let list = [OURS, brand({ id: BRAND_ID })]
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': () => ({ body: list }),
      'GET /api/skills/weekly-report': () => ({ body: brandPage({ id: ID_B, rev: 1, body: '# The new one' }) }),
    })
    list = [OURS, brand({ id: ID_B, rev: 1 })] // what the next list read says
    // The client's entry is still the old id: it learns the new one from the re-read, not from the page.
    await agent.loadSkill('weekly-report')
    expect(mine(agent)).toMatchObject({ id: ID_B, rev: 1, body: '# The new one' })
    expect(calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2)
  })

  test('twice the page and the list disagree: a plain failure, and the answer is never shown', async () => {
    const { agent } = await loaded({
      ...reads(), 'GET /api/skills': { body: [OURS, brand({ id: BRAND_ID })] },
      'GET /api/skills/weekly-report': { body: brandPage({ id: ID_B, rev: 1, body: '# Not this skill' }) },
    })
    await expect(agent.loadSkill('weekly-report')).rejects.toMatchObject({ code: 'conflict' })
    expect(mine(agent)!.body).toBeUndefined()
  })

  test('the page asks for the current shape of route 84 (the header an older server ignores and a newer one needs)', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS] }, 'GET /api/skills/pdf': { body: { body: null, references: [], tools: [], updatedAt: at(NOW) } } })
    await agent.loadSkill('pdf')
    const call = calls.find(c => c.path === '/api/skills/pdf')!
    const header = Object.entries(call.headers).find(([k]) => k.toLowerCase() === 'x-inhouse-skill-page')
    expect(header?.[1]).toBe('2')
    // The current parser reads dataviz's `null` body as "none to show".
    expect(agent.read().skills[0]!.body).toBeNull()
  })
})
