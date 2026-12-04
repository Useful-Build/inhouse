// The skills the agent has (P6a W3, and Skill Creator from P6a's brand skills): `dataviz`, the one bundled skill we keep,
// and our own. The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts): its name, and the file's `description` as the line under it. A test in
// build-support/ fails if the list and the runner's `ALLOWED_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  dataviz: 'monitoring', pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome',
}
const DEFAULT_ICON = 'auto_awesome'

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships (dataviz
 * has no file of ours: null). build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string | null }>> = {
  dataviz: { changedOn: '2026-11-23', sha256: null },
  pdf: { changedOn: '2026-12-04', sha256: 'faaeb4208aafa39ae6ff53759a3fd4f6af3bb51104161b2b5a2dcb83d400c314' },
  word: { changedOn: '2026-12-04', sha256: 'cbf9f33300b43862bcd514df103b540bff1ad507a9ddf301b2de4f8fdadf419e' },
  spreadsheet: { changedOn: '2026-12-04', sha256: '22e38bc5307b06a09eb9ff48bb20444bc2102edfb10e5b910bc6b860f6bd3e0e' },
  slides: { changedOn: '2026-12-04', sha256: '710ef51afb0402bb6c53d8f709164e995ad4d3ac2fe928e9f1713377f62cc1c2' },
  'skill-creator': { changedOn: '2026-12-04', sha256: '974165d73ec4d0d0b7994a7fb0ae5e0f8b114e52d25bed23f6e76461ab534d4d' },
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
