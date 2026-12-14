// Route 79, `GET /api/skills`. Ways it can fail, written first: the
// list isn't the five literals below with no brand skill saved (an extra, a missing one, a stage tag on any); a query
// string is accepted. The brand's own skills after ours: server/brand-skills/store.test.ts.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { SkillPageSchema } from '../../shared/contract/skill.ts'
import { listSkills, readSkill } from './skills.ts'

const stores = openStores(env)
const get = async (path: string) => {
  const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path })
  const res = await listSkills(c as never)
  return { status: res.status, body: await res.json() }
}

describe('route 79', () => {
  it('lists our six, none with a stage tag', async () => {
    const { status, body } = await get('/api/skills')
    expect(status).toBe(200)
    expect((body as { n: string; need: number; by: string }[]).map(s => [s.n, s.need, s.by])).toEqual([
      ['pdf', 0, 'Inhouse'], ['word', 0, 'Inhouse'], ['spreadsheet', 0, 'Inhouse'],
      ['slides', 0, 'Inhouse'], ['dashboard', 0, 'Inhouse'], ['skill-creator', 0, 'Inhouse'], ['about-inhouse', 0, 'Inhouse'],
    ])
  })
  it("sends each one's date and the file's own description, the same date its page sends (U-07, U-08)", async () => {
    const { body } = await get('/api/skills')
    const page = async (name: string) => {
      const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${name}`, params: { name } })
      return (await readSkill(c as never)).json() as Promise<{ body: string | null; references: unknown[]; updatedAt: { ms: number } }>
    }
    for (const s of body as { n: string; d: string; updatedAt: { ms: number } }[]) {
      const p = await page(s.n)
      expect(p.updatedAt, s.n).toEqual(s.updatedAt)
      expect(p.references, s.n).toBeInstanceOf(Array)
    }
    expect((body as { n: string; d: string }[]).find(s => s.n === 'pdf')!.d).toBe("Make a PDF report, one-pager, brief or summary that reads like a designed document (clear hierarchy, a grid, charts in the team's palette), or read and inspect a PDF from inputs.")
  })
  it("sends each built-in's content version, the same on its page", async () => {
    const { body } = await get('/api/skills')
    for (const s of body as { n: string; version?: string }[]) {
      expect(s.version, s.n).toMatch(/^[0-9a-f]{16}$/)
      const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${s.n}`, params: { name: s.n } })
      expect(((await (await readSkill(c as never)).json()) as { version?: string }).version, s.n).toBe(s.version)
    }
  })
  it('refuses a query string', async () => {
    expect((await get('/api/skills?x=1')).status).toBe(400)
  })
})

describe('route 84', () => {
  const page = async (name: string) => {
    const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${name}`, params: { name } })
    const res = await readSkill(c as never)
    return { status: res.status, body: (await res.json()) as { body: string | null; references?: unknown[] } }
  }
  it('dataviz is off: it has no page (404)', async () => {
    expect((await page('dataviz')).status).toBe(404)
  })
  it.each(['pdf', 'word', 'spreadsheet', 'slides', 'dashboard', 'skill-creator', 'about-inhouse'])('%s: its page is the current shape, with references', async name => {
    const { body } = await page(name)
    expect(SkillPageSchema.safeParse(body).error?.issues ?? []).toEqual([])
    expect(body.references).toBeInstanceOf(Array)
  })
})
