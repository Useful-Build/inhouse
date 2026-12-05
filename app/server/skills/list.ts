// The skills the agent has (P6a W3, and Skill Creator from P6a's brand skills): `dataviz`, the one bundled skill we keep,
// and our own. The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts): its name, and the file's `description` as the line under it. A test in
// build-support/ fails if the list and the runner's `ALLOWED_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  dataviz: 'monitoring', pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info',
}
const DEFAULT_ICON = 'auto_awesome'

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships (dataviz
 * has no file of ours: null). build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string | null }>> = {
  dataviz: { changedOn: '2026-11-23', sha256: null },
  pdf: { changedOn: '2026-12-04', sha256: '25b00ee28af6dcd9a2de257b07cdd1a11e4ef991c7ad177c3e915c4ee062fc34' },
  word: { changedOn: '2026-12-04', sha256: 'db6e3860e23aa432bb6514a50c1176204948d0c845b2bdfc2ef7edf1e18771f2' },
  spreadsheet: { changedOn: '2026-12-04', sha256: '9890f2ca8c82c24c5849f032af5e06c797e1d606b1806b95e3d7197d922530d9' },
  slides: { changedOn: '2026-12-04', sha256: '63fe18be0779dc1ec938f4d628e737f78a0e9827a38e959ab5e67f5aeaa73655' },
  'skill-creator': { changedOn: '2026-12-04', sha256: '3709814b0bce723b98becce7ddc1b98fc841b2b7ec559c2eb1e8f3ad0a7bf609' },
  'about-inhouse': { changedOn: '2026-12-05', sha256: '4d09c5c927e34e2ad337926df56f3629f35cef0328d0f4da4d758057fa583fac' },
}

/** When a skill last changed, in ms; fails loud for a skill with no entry in `OUR_SKILL_CHANGES`. */
export function changedAtMs(name: string, changes: Readonly<Record<string, { changedOn: string }>> = OUR_SKILL_CHANGES): number {
  const c = Object.hasOwn(changes, name) ? changes[name] : undefined
  if (!c) throw new Error(`The skill "${name}" has no entry in OUR_SKILL_CHANGES (server/skills/list.ts): add its date and the hash of its SKILL.md.`)
  return Date.parse(`${c.changedOn}T00:00:00Z`)
}

/** One of our skills in the page's list shape, from what its file says. */
export const skillDefOf = (s: { name: string; description: string }, changes?: Readonly<Record<string, { changedOn: string }>>): SkillDef => {
  const ms = changedAtMs(s.name, changes)
  return { n: s.name, d: s.description, icon: Object.hasOwn(ICONS, s.name) ? ICONS[s.name]! : DEFAULT_ICON, need: 0, by: 'Inhouse team', used: '', updatedAt: { iso: new Date(ms).toISOString(), ms } }
}

export const SKILLS: readonly SkillDef[] = BUILT_IN_SKILLS.map(s => skillDefOf(s))
