// Skills (P6a acceptance 7, route 79). Every role sees the seven built-in skills, each with no stage tag at Watch.
// The built-ins precede any brand skills, whose access and metadata are covered in brand-skills.spec.ts.
// This spec uses the API and runs on deployed test builds too.
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { actor, call, expectError } from './kit.ts'
import type { Who } from './kit.ts'

/** What the page's own client sends on route 84 to read the current shape (see shared/protocol/skill-page.ts). */
const CURRENT = { 'X-Inhouse-Skill-Page': '2' }
const BUILT_INS = ['dataviz', 'pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse']

for (const who of ['admin', 'memberA', 'memberB', 'inhouse'] as Who[]) {
  test(`${who} gets all seven built-in skills first, none with a stage`, async ({ request }) => {
    const r = await call(request, actor(who), 'GET', '/api/skills')
    expect(r.status, r.text).toBe(200)
    const skills = r.json as { n: string; d: string; icon: string; need: number; by: string; mine?: boolean }[]
    const builtIns = skills.filter(s => s.mine !== true)
    expect(builtIns.map(s => s.n)).toEqual(BUILT_INS)
    expect(skills.slice(0, BUILT_INS.length)).toEqual(builtIns)
    for (const s of builtIns) {
      expect(s.need, `${s.n} shows no stage tag at Watch`).toBe(0)
      expect(s.by).toBe('Inhouse team')
      expect(s).not.toHaveProperty('mine')
      expect(s.d.length, `${s.n} has a description`).toBeGreaterThan(0)
      expect(s.icon.length, `${s.n} has an icon`).toBeGreaterThan(0)
    }
  })
}

const file = (name: string) => readFileSync(new URL(`../../runner/image/plugin/skills/${name}/SKILL.md`, import.meta.url), 'utf8')

test("each built-in is listed with the file's own description and the date its page carries; its page is the file's own text; dataviz has none (U-07, U-08)", async ({ request }) => {
  const list = (await call(request, actor('admin'), 'GET', '/api/skills')).json as { n: string; d: string; updatedAt?: { ms: number } }[]
  for (const name of ['pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse']) {
    const entry = list.find(s => s.n === name)!
    expect(entry.d, name).toBe(/^description: (.*)$/m.exec(file(name))![1])
    const r = await call(request, actor('admin'), 'GET', `/api/skills/${name}`, { headers: CURRENT })
    expect(r.status, r.text).toBe(200)
    const page = r.json as { body: string; references: unknown[]; tools: string[]; updatedAt: { ms: number } }
    // The file minus its frontmatter (and Skill Creator's licence comment), as written.
    const text = file(name).replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^\n+/, '').replace(/^<!--[\s\S]*?-->\n+/, '').trimEnd()
    expect(page.body, name).toBe(text)
    expect(page.references, name).toBeInstanceOf(Array)
    expect(page.updatedAt, name).toEqual(entry.updatedAt)
  }
  const dataviz = await call(request, actor('admin'), 'GET', '/api/skills/dataviz', { headers: CURRENT })
  expect(dataviz.status, dataviz.text).toBe(200)
  expect(dataviz.json).toMatchObject({ body: null, references: [], tools: [] })
})

test('a tab opened before reference files came in (no shape header) still gets the page it can parse: a string body, no references', async ({ request }) => {
  for (const name of BUILT_INS) {
    const r = await call(request, actor('admin'), 'GET', `/api/skills/${name}`)
    expect(r.status, r.text).toBe(200)
    const page = r.json as Record<string, unknown>
    expect(typeof page.body, name).toBe('string')
    expect(page, name).not.toHaveProperty('references')
    expect(Object.keys(page).sort(), name).toEqual(['body', 'tools', 'updatedAt'])
  }
})

test('the list takes no query, and no token is a 401', async ({ request }) => {
  expectError(await call(request, actor('admin'), 'GET', '/api/skills?x=1'), 400, 'invalid')
  expectError(await call(request, actor('admin'), 'GET', '/api/skills', { token: null }), 401, 'unauthorized')
})

test('the service tokens are refused', async ({ request }) => {
  for (const who of ['smoke', 'monitor', 'release'] as Who[]) {
    const r = await call(request, actor(who), 'GET', '/api/skills')
    expect([r.status, r.json?.error?.code], who).toEqual([403, 'forbidden'])
  }
})
