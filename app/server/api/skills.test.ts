// Route 79, `GET /api/skills` (P6a W3, and Skill Creator from P6a's brand skills). Ways it can fail, written first: the
// list isn't the five literals below with no brand skill saved (an extra, a missing one, a stage tag on any); a query
// string is accepted. The brand's own skills after ours: server/brand-skills/store.test.ts.
import { env } from 'cloudflare:workers'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { SkillPageSchema } from '../../shared/contract/skill.ts'
import { ENGINE_SKILL_LINE, SKILL_PAGE_HEADER, SKILL_PAGE_SHAPE } from '../../shared/protocol/skill-page.ts'
import { listSkills, readSkill } from './skills.ts'

const stores = openStores(env)
const get = async (path: string) => {
  const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path })
  const res = await listSkills(c as never)
  return { status: res.status, body: await res.json() }
}

describe('route 79', () => {
  it('lists dataviz and our six, none with a stage tag', async () => {
    const { status, body } = await get('/api/skills')
    expect(status).toBe(200)
    expect((body as { n: string; need: number; by: string }[]).map(s => [s.n, s.need, s.by])).toEqual([
      ['dataviz', 0, 'Inhouse team'], ['pdf', 0, 'Inhouse team'], ['word', 0, 'Inhouse team'], ['spreadsheet', 0, 'Inhouse team'],
      ['slides', 0, 'Inhouse team'], ['skill-creator', 0, 'Inhouse team'], ['about-inhouse', 0, 'Inhouse team'],
    ])
  })
  it("sends each one's date and the file's own description, the same date its page sends (U-07, U-08)", async () => {
    const { body } = await get('/api/skills')
    const page = async (name: string) => {
      const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${name}`, params: { name }, headers: { [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE } })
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
  it("sends each built-in's content version, the same on its page, and the first shape of the page has none", async () => {
    const { body } = await get('/api/skills')
    for (const s of body as { n: string; version?: string }[]) {
      expect(s.version, s.n).toMatch(/^[0-9a-f]{16}$/)
      const read = async (headers: Record<string, string>) => {
        const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${s.n}`, params: { name: s.n }, headers })
        return (await readSkill(c as never)).json() as Promise<{ version?: string }>
      }
      expect((await read({ [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE })).version, s.n).toBe(s.version)
      expect(await read({}), s.n).not.toHaveProperty('version')
    }
  })
  it('refuses a query string', async () => {
    expect((await get('/api/skills?x=1')).status).toBe(400)
  })
})

// Route 84 across a deploy (a tab opened before reference files came in). Its parser is strict: a string `body`, no `references`
// (even empty). Ways the new answer could break that tab: a `references` key, a `null` body (dataviz) on any skill's page.
// This is a copy of that parser as it was, not the server's own export, so changing the server's can't change the test.
const PREVIOUS_PARSER = z.strictObject({
  body: z.string(), tools: z.array(z.string()), updatedAt: z.strictObject({ iso: z.string(), ms: z.number() }),
  id: z.string().optional(), rev: z.number().int().min(1).optional(), description: z.string().optional(), visibility: z.enum(['private', 'team']).optional(),
})
describe('route 84 across a deploy', () => {
  const page = async (name: string, modern: boolean) => {
    const { c } = ctx(stores, personPrincipal('m_skills', 'member'), { method: 'GET', path: `/api/skills/${name}`, params: { name }, headers: modern ? { [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE } : {} })
    const res = await readSkill(c as never)
    return { status: res.status, body: (await res.json()) as { body: string | null; references?: unknown[] } }
  }
  const ours = ['dataviz', 'pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse']
  it.each(ours)('%s: a client that sends no shape header gets the first shape, which the previous parser accepts', async name => {
    const { status, body } = await page(name, false)
    expect(status).toBe(200)
    expect(PREVIOUS_PARSER.safeParse(body).error?.issues ?? []).toEqual([])
    expect(body).not.toHaveProperty('references')
  })
  it('dataviz reads the one engine line to such a client (never null, never a summary of ours), and null to the current one', async () => {
    expect((await page('dataviz', false)).body.body).toBe(ENGINE_SKILL_LINE)
    expect((await page('dataviz', true)).body.body).toBeNull()
  })
  it.each(ours)('%s: the current client gets the current shape, with references', async name => {
    const { body } = await page(name, true)
    expect(SkillPageSchema.safeParse(body).error?.issues ?? []).toEqual([])
    expect(body.references).toBeInstanceOf(Array)
  })
  it('the first shape carries the same instructions the current one does, where there are any', async () => {
    for (const name of ours.slice(1)) expect((await page(name, false)).body.body, name).toBe((await page(name, true)).body.body)
  })
  it('the previous parser itself refuses what the current shape sends (the reason for the header)', async () => {
    expect(PREVIOUS_PARSER.safeParse((await page('pdf', true)).body).success).toBe(false)
    expect(PREVIOUS_PARSER.safeParse((await page('dataviz', true)).body).success).toBe(false)
  })
})
