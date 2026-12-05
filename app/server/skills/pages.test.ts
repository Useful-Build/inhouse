// Our skills' content version (route 79 and 84's `version`, apart from the date shown). Ways it can fail:
//  - two skills share a version, or one changes between reads (a held page would reload or never reload);
//  - the version doesn't follow the served text (a same-day or reference-only edit would keep an old page in an open tab).
import { describe, expect, it } from 'vitest'
import { SKILLS } from './list.ts'
import { ourSkillPage, ourSkillVersion } from './pages.ts'

describe('our skills: the content version', () => {
  it('is 16 hex of a hash of the served text: different per skill, the same between reads', async () => {
    const all = await Promise.all(SKILLS.map(s => ourSkillVersion(s.n)))
    for (const v of all) expect(v).toMatch(/^[0-9a-f]{16}$/)
    expect(new Set(all).size).toBe(SKILLS.length)
    expect(await ourSkillVersion('pdf')).toBe(all[SKILLS.findIndex(s => s.n === 'pdf')])
  })
  it('follows the served text, not the date', async () => {
    const digest = async (t: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
    for (const s of SKILLS) expect(await ourSkillVersion(s.n), s.n).toBe(await digest(ourSkillPage(s.n)!.body))
  })
  it('refuses a name that is not ours', async () => {
    await expect(ourSkillVersion('weekly-report')).rejects.toThrow('not one of our skills')
  })
})
