// Our skills' content version (route 79 and 84's `version`, apart from the date shown). Ways it can fail:
//  - two skills share a version, or one changes between reads (a held page would reload or never reload);
//  - the version doesn't follow exactly what route 84 serves, so a reference-only edit or a same-day edit keeps an old page in an open tab.
import { describe, expect, it } from 'vitest'
import { SKILLS } from './list.ts'
import { contentVersion, ourSkillPage, ourSkillVersion } from './pages.ts'

describe('our skills: the content version', () => {
  it('is 16 hex: different per skill, the same between reads', async () => {
    const all = await Promise.all(SKILLS.map(s => ourSkillVersion(s.n)))
    for (const v of all) expect(v).toMatch(/^[0-9a-f]{16}$/)
    expect(new Set(all).size).toBe(SKILLS.length)
    expect(await ourSkillVersion('pdf')).toBe(all[SKILLS.findIndex(s => s.n === 'pdf')])
  })
  it('digests what the page serves, so an edit to the body or to a reference alone changes it', async () => {
    const base = { body: '# A', references: [{ path: 'references/a.md', title: 'A', body: 'one' }] }
    const v = await contentVersion(base)
    expect(await contentVersion({ ...base })).toBe(v)
    expect(await contentVersion({ ...base, body: '# B' })).not.toBe(v)
    expect(await contentVersion({ ...base, references: [{ ...base.references[0]!, body: 'two' }] })).not.toBe(v)
    expect(await contentVersion({ ...base, references: [] })).not.toBe(v)
    for (const s of SKILLS) expect(await ourSkillVersion(s.n), s.n).toBe(await contentVersion(ourSkillPage(s.n)!))
  })
  it('refuses a name that is not ours', async () => {
    await expect(ourSkillVersion('weekly-report')).rejects.toThrow('not one of our skills')
  })
})
