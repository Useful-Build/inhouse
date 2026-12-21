// The skills the agent has: our own skills (the engine's bundled `dataviz` is
// off). The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts): its name, and the file's `description` as the line under it. A test in
// build-support/ fails if the list and the runner's `ALLOWED_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info', 'skill-scanner': 'shield_lock',
}
const DEFAULT_ICON = 'auto_awesome'

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-14', sha256: '1d33057024b425c7882e43ce2c79eafaca0a954a4cb6450800063dfa1daf3e16' },
  word: { changedOn: '2026-12-04', sha256: 'db6e3860e23aa432bb6514a50c1176204948d0c845b2bdfc2ef7edf1e18771f2' },
  spreadsheet: { changedOn: '2026-12-04', sha256: '9890f2ca8c82c24c5849f032af5e06c797e1d606b1806b95e3d7197d922530d9' },
  slides: { changedOn: '2026-12-11', sha256: 'b6f601ce68666241d8a4786b6cfd1fda239d4666975ea17d53e74a0bf28202b4' },
  'skill-creator': { changedOn: '2026-12-14', sha256: 'bd644778f1651a954eaf207d7646a3da4fb4b638d8897b18cb46f16a68d8e31a' },
  'about-inhouse': { changedOn: '2026-12-21', sha256: '59c3fa1852cf3227845ba746f9757411158439ffd249cde741846b2c11b8e330' },
  'skill-scanner': { changedOn: '2026-12-14', sha256: '1a634072372d2b2d15d33722b751ee72a7e70a326a27c92353437a38bd6d735b' },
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
  return { n: s.name, d: s.description, icon: Object.hasOwn(ICONS, s.name) ? ICONS[s.name]! : DEFAULT_ICON, need: 0, by: 'Inhouse', used: '', updatedAt: { iso: new Date(ms).toISOString(), ms } }
}

export const SKILLS: readonly SkillDef[] = BUILT_IN_SKILLS.map(s => skillDefOf(s))
