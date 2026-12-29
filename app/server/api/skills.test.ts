// Route 79, `GET /api/skills`. Ways it can fail, written first: the
// list isn't the literals below with no brand skill saved (an extra, a missing one, a stage tag on any); a query
// string is accepted. The brand's own skills after ours: server/brand-skills/store.test.ts.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { SkillPageSchema } from '../../shared/contract/skill.ts'
import { SKILL_CATEGORIES } from '../../shared/skill-category.ts'
import { listSkills, readSkill } from './skills.ts'

const stores = openStores(env)
const get = async (path: string) => {
  const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path })
  const res = await listSkills(c as never)
  return { status: res.status, body: await res.json() }
}
const page = async (name: string) => {
  const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${name}`, params: { name } })
  const res = await readSkill(c as never)
  return { status: res.status, body: (await res.json()) as { body?: string; references?: unknown[]; updatedAt: { ms: number }; version?: string } }
}

describe('route 79', () => {
  it('lists ours, none with a stage tag', async () => {
    const { status, body } = await get('/api/skills')
    expect(status).toBe(200)
    expect((body as { n: string; need: number; by: string }[]).map(s => [s.n, s.need, s.by])).toEqual([
      ['pdf', 0, 'Inhouse'], ['word', 0, 'Inhouse'], ['spreadsheet', 0, 'Inhouse'],
      ['slides', 0, 'Inhouse'], ['skill-creator', 0, 'Inhouse'], ['about-inhouse', 0, 'Inhouse'], ['skill-scanner', 0, 'Inhouse'],
      ['brand-writing', 0, 'Inhouse'],
      ['design-taste', 0, 'Inhouse'],
      ['visual-design', 0, 'Inhouse'],
      ['images', 0, 'Inhouse'],
    ])
  })
  it('files every built-in under a category of the Skills page', async () => {
    const { body } = await get('/api/skills')
    for (const s of body as { n: string; category?: string }[]) expect(SKILL_CATEGORIES, s.n).toContain(s.category)
  })
  it("sends each one's date, the same date its page sends (U-07, U-08)", async () => {
    const { body } = await get('/api/skills')
    for (const s of body as { n: string; updatedAt: { ms: number } }[]) {
      expect((await page(s.n)).body.updatedAt, s.n).toEqual(s.updatedAt)
    }
  })
  it("sends each built-in's content version, the same on its page", async () => {
    const { body } = await get('/api/skills')
    for (const s of body as { n: string; version?: string }[]) {
      expect(s.version, s.n).toMatch(/^[0-9a-f]{16}$/)
      const p = await page(s.n)
      expect(p.body.version, s.n).toBe(s.version)
      const bytes = new TextEncoder().encode(JSON.stringify({ body: p.body.body, references: p.body.references }))
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const hex = [...new Uint8Array(digest)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
      expect(hex, s.n).toBe(s.version)
    }
  })
  it('refuses a query string', async () => {
    expect((await get('/api/skills?x=1')).status).toBe(400)
  })
})

describe('route 84', () => {
  it('pdf: its page is the current shape, with references', async () => {
    const { body } = await page('pdf')
    expect(SkillPageSchema.safeParse(body).error?.issues ?? []).toEqual([])
    expect(body.references).toBeInstanceOf(Array)
  })
})
