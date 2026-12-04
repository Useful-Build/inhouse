// Route 79, `GET /api/skills` (P6a W3, and Skill Creator from P6a's brand skills). Ways it can fail, written first: the
// list isn't the five literals below with no brand skill saved (an extra, a missing one, a stage tag on any); a query
// string is accepted. The brand's own skills after ours: server/brand-skills/store.test.ts.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { listSkills, readSkill } from './skills.ts'

const stores = openStores(env)
const get = async (path: string) => {
  const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path })
  const res = await listSkills(c as never)
  return { status: res.status, body: await res.json() }
}

describe('route 79', () => {
  it('lists dataviz and our five, none with a stage tag', async () => {
    const { status, body } = await get('/api/skills')
    expect(status).toBe(200)
    expect((body as { n: string; need: number; by: string }[]).map(s => [s.n, s.need, s.by])).toEqual([
      ['dataviz', 0, 'Inhouse team'], ['pdf', 0, 'Inhouse team'], ['word', 0, 'Inhouse team'], ['spreadsheet', 0, 'Inhouse team'],
      ['slides', 0, 'Inhouse team'], ['skill-creator', 0, 'Inhouse team'],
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
    expect((body as { n: string; d: string }[]).find(s => s.n === 'pdf')!.d).toBe('Create, read, and inspect PDF files for the team using Python, reportlab, and pypdf.')
    expect((await page('dataviz')).body).toBeNull()
  })
  it('refuses a query string', async () => {
    expect((await get('/api/skills?x=1')).status).toBe(400)
  })
})
