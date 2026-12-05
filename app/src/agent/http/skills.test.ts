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

  // ----- round 2 -----
  /** A fetch that holds a call until the test lets it go: `hold(match)` returns a release for the next call whose path matches. */
  function holding(inner: typeof fetch) {
    const waiting: { match: (path: string, method: string) => boolean; gate: Promise<void> }[] = []
    const fetchHeld: typeof fetch = async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname, method = init?.method ?? 'GET'
      const i = waiting.findIndex(w => w.match(path, method))
      const gate = i < 0 ? null : waiting.splice(i, 1)[0]!.gate
      const res = await inner(input, init) // the answer is decided when the call is made; only its arrival waits
      if (gate) await gate
      return res
    }
    const hold = (match: (path: string, method: string) => boolean) => {
      let release: () => void = () => undefined
      waiting.push({ match, gate: new Promise<void>(r => { release = r }) })
      return release
    }
    return { fetch: fetchHeld, hold }
  }

  test('Share sends the version the question was opened on: a refresh behind the dialog (a newer rev, and its page read) means no request, and the person is told', async () => {
    let list = [OURS, brand({ rev: 2 })]
    let page = brandPage({ rev: 2 })
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': () => ({ body: page }),
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { body: brand({ rev: 4, visibility: 'team' }) },
    })
    await agent.loadSkill('weekly-report')
    const reviewed = { id: BRAND_ID, rev: mine(agent)!.rev! } // what the dialog captured when it opened
    expect(reviewed.rev).toBe(2)
    // Behind the dialog: a refresh names rev 3, and its page has been read, so the screen is complete again, on rev 3.
    list = [OURS, brand({ rev: 3 })]
    page = brandPage({ rev: 3, body: '# Rewritten behind the dialog' })
    await agent.refresh('skills')
    await agent.loadSkill('weekly-report')
    expect(mine(agent)).toMatchObject({ rev: 3, body: '# Rewritten behind the dialog' })
    await expect(agent.setSkillSharing('weekly-report', 'team', reviewed)).rejects.toMatchObject({ code: 'conflict' })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    // Confirming on the version now on screen sends it.
    await agent.setSkillSharing('weekly-report', 'team', { id: BRAND_ID, rev: 3 })
    expect(body(calls.find(c => c.method === 'POST')!)).toEqual({ visibility: 'team', ifRev: 3 })
  })

  test('Share refuses a version of another skill too (the id the dialog captured is not the listed one), with no request', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/skills': { body: [OURS, brand({ rev: 2 })] }, 'GET /api/skills/weekly-report': { body: brandPage() } })
    await agent.loadSkill('weekly-report')
    await expect(agent.setSkillSharing('weekly-report', 'team', { id: 'bs_BBBBBBBBBBBBBBBBBBBBBB', rev: 2 })).rejects.toMatchObject({ code: 'conflict' })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })

  test('taking sharing back needs no page read: with the newer version unread, Unshare is sent at the listed rev, and Share is still refused', async () => {
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/skills': { body: [OURS, brand({ rev: 3, visibility: 'team' })] },
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { body: brand({ rev: 4, visibility: 'private' }) },
    })
    expect(mine(agent)!.body).toBeUndefined()
    await agent.setSkillSharing('weekly-report', 'private')
    expect(body(calls.find(c => c.method === 'POST')!)).toEqual({ visibility: 'private', ifRev: 3 })
    await expect(agent.setSkillSharing('weekly-report', 'team')).rejects.toMatchObject({ code: 'conflict' })
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1)
  })

  test("a read whose retry sees the list restored by a slower response ends: the page is read again, never waits on itself", async () => {
    // The server's skill is B (id B, rev 1); the list says A, then B, and a slower earlier list read says A again.
    const ID_B2 = 'bs_BBBBBBBBBBBBBBBBBBBBBB'
    let listCalls = 0
    const answers: unknown[][] = [[OURS, brand({ id: BRAND_ID })], [OURS, brand({ id: BRAND_ID })], [OURS, brand({ id: ID_B2, rev: 1 })]]
    const inner = server({
      ...reads(),
      'GET /api/skills': () => ({ body: answers[Math.min(listCalls++, answers.length - 1)] }),
      'GET /api/skills/weekly-report': () => ({ body: brandPage({ id: ID_B2, rev: 1, body: '# B' }) }),
    })
    const { fetch, hold } = holding(inner.fetch)
    const agent = new HttpAgent({ fetch, now: () => NOW })
    await agent.whenLoaded() // list call 1: A
    const releaseSlowList = hold(p => p === '/api/skills') // list call 2 (a refresh): answers A, but arrives last
    const slow = agent.refresh('skills')
    // Both page reads are held (the first for A's entry, the retry): the holds are taken in the order the calls come.
    const releasePage = hold(p => p === '/api/skills/weekly-report')
    const releaseRetryPage = hold(p => p === '/api/skills/weekly-report')
    const read = agent.loadSkill('weekly-report')
    releasePage()
    // The read saw B's answer for A's entry, so it re-reads the list (call 3: B) and asks again; that page read is held.
    await vi.waitFor(() => expect(inner.calls.filter(c => c.path === '/api/skills')).toHaveLength(3))
    await vi.waitFor(() => expect(inner.calls.filter(c => c.path === '/api/skills/weekly-report')).toHaveLength(2))
    // The slower list read (call 2) lands now and puts A back, while the retry's page read is out.
    releaseSlowList()
    await slow
    expect(mine(agent)).toMatchObject({ id: BRAND_ID })
    releaseRetryPage()
    // It must end, with the skill's page for the id the list names at the end, or a plain failure: never hang.
    const settled = await Promise.race([read.then(() => 'done', () => 'failed'), new Promise<string>(r => setTimeout(() => r('hung'), 3000))])
    expect(settled).not.toBe('hung')
    expect(JSON.stringify(agent.read().skills)).not.toContain('"# B","id":"' + BRAND_ID)
    const m = mine(agent)!
    expect(m.body === undefined || m.id === ID_B2).toBe(true)
  }, 15_000)

  test('a write answer that arrives late does not label a newer version: rev 3 comes after rev 4 and its instructions were read', async () => {
    let list: unknown[] = [OURS, brand({ rev: 2, visibility: 'team' })]
    let page = brandPage({ rev: 2, visibility: 'team', body: '# v2' })
    const inner = server({
      ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': () => ({ body: page }),
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { body: brand({ rev: 3, visibility: 'private' }) },
    })
    const { fetch, hold } = holding(inner.fetch)
    const agent = new HttpAgent({ fetch, now: () => NOW })
    await agent.whenLoaded()
    await agent.loadSkill('weekly-report')
    const release = hold((p, m) => m === 'POST' && p.endsWith('/sharing'))
    const write = agent.setSkillSharing('weekly-report', 'private')
    // Before the answer: someone else's edit made rev 4, and the page read it.
    list = [OURS, brand({ rev: 4, visibility: 'team' })]
    page = brandPage({ rev: 4, visibility: 'team', body: '# v4' })
    await agent.refresh('skills')
    await agent.loadSkill('weekly-report')
    expect(mine(agent)).toMatchObject({ rev: 4, body: '# v4' })
    release()
    await write
    expect(mine(agent)).toMatchObject({ rev: 4, body: '# v4', visibility: 'team' })
  })

  test('a refusal that arrives late does not put back visibility over a newer rev a read has shown', async () => {
    let list: unknown[] = [OURS, brand({ rev: 2, visibility: 'team' })]
    const inner = server({
      ...reads(), 'GET /api/skills': () => ({ body: list }),
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { status: 400, body: { error: { code: 'invalid', reason: 'private_skill_limit' } } },
    })
    const { fetch, hold } = holding(inner.fetch)
    const agent = new HttpAgent({ fetch, now: () => NOW })
    await agent.whenLoaded()
    const release = hold((p, m) => m === 'POST' && p.endsWith('/sharing'))
    const write = agent.setSkillSharing('weekly-report', 'private')
    const refused = expect(write).rejects.toMatchObject({ code: 'invalid' })
    // Before the refusal: someone else's change made rev 4 (private), and a refresh showed it.
    list = [OURS, brand({ rev: 4, visibility: 'private' })]
    await agent.refresh('skills')
    release()
    await refused
    expect(mine(agent)).toMatchObject({ rev: 4, visibility: 'private' })
  })

  test('a 409 that arrives late and is older than the rev on screen does not overwrite it', async () => {
    let list: unknown[] = [OURS, brand({ rev: 2, visibility: 'team' })]
    const inner = server({
      ...reads(), 'GET /api/skills': () => ({ body: list }),
      [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { status: 409, body: { error: { code: 'conflict', current: brand({ rev: 3, visibility: 'team' }) } } },
    })
    const { fetch, hold } = holding(inner.fetch)
    const agent = new HttpAgent({ fetch, now: () => NOW })
    await agent.whenLoaded()
    const release = hold((p, m) => m === 'POST' && p.endsWith('/sharing'))
    const refused = expect(agent.setSkillSharing('weekly-report', 'private')).rejects.toMatchObject({ code: 'conflict' })
    list = [OURS, brand({ rev: 5, visibility: 'private' })]
    await agent.refresh('skills')
    release()
    await refused
    expect(mine(agent)).toMatchObject({ rev: 5, visibility: 'private' })
  })

  test("one of ours edited the same day (same date, new version) drops the held instructions on a refresh; the same version keeps them", async () => {
    const day = at(Date.UTC(2026, 11, 4))
    let list: unknown[] = [{ ...OURS, updatedAt: day, version: 'aaaaaaaaaaaaaaaa' }]
    const { agent } = await loaded({ ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/pdf': { body: { body: '# PDF', tools: [], references: [], updatedAt: day, version: 'aaaaaaaaaaaaaaaa' } } })
    await agent.loadSkill('pdf')
    await agent.refresh('skills')
    expect(agent.read().skills.find(x => x.n === 'pdf')).toMatchObject({ body: '# PDF', version: 'aaaaaaaaaaaaaaaa' })
    list = [{ ...OURS, updatedAt: day, version: 'bbbbbbbbbbbbbbbb' }]
    await agent.refresh('skills')
    expect(agent.read().skills.find(x => x.n === 'pdf')!.body).toBeUndefined()
  })

  test('the answer of a write keeps the instructions only for its own version: the one it was sent at keeps them, an in-between one loses them', async () => {
    const ran = async (between: number | null, answerRev: number) => {
      let list: unknown[] = [OURS, brand({ rev: 2 })]
      let page = brandPage({ rev: 2, body: '# v2' })
      const inner = server({
        ...reads(), 'GET /api/skills': () => ({ body: list }), 'GET /api/skills/weekly-report': () => ({ body: page }),
        [`POST /api/skills/brand/${BRAND_ID}/sharing`]: { body: brand({ rev: answerRev, visibility: 'team' }) },
      })
      const { fetch, hold } = holding(inner.fetch)
      const agent = new HttpAgent({ fetch, now: () => NOW })
      await agent.whenLoaded()
      await agent.loadSkill('weekly-report')
      const release = hold((p, m) => m === 'POST' && p.endsWith('/sharing'))
      const write = agent.setSkillSharing('weekly-report', 'team')
      if (between !== null) {
        list = [OURS, brand({ rev: between })]
        page = brandPage({ rev: between, body: `# v${between}` })
        await agent.refresh('skills')
        await agent.loadSkill('weekly-report')
      }
      release()
      await write
      return mine(agent)!
    }
    // Nothing between: rev 2's instructions go with the new rev 3.
    expect(await ran(null, 3)).toMatchObject({ rev: 3, body: '# v2', visibility: 'team' })
    // Rev 3 was read behind it and the answer is rev 4: rev 3's instructions are not rev 4's, so they go and the page reads again.
    const mid = await ran(3, 4)
    expect(mid).toMatchObject({ rev: 4, visibility: 'team' })
    expect(mid.body).toBeUndefined()
  })
})
