// Our skills' pages on the product (P6a brand skills, master plan standing decision 6; route 84): each one's instructions
// and reference files as its files say them (built-in.ts), and when it last changed (`OUR_SKILL_CHANGES`, list.ts, pinned
// to the file by its hash). `dataviz` ships inside the engine and has no file of ours: its page has no instructions
// (`body: null`), never a summary we wrote.
import { BUILT_IN_SKILLS } from './built-in.ts'
import type { BuiltInSkill } from './built-in.ts'
import { changedAtMs } from './list.ts'

/** One of our skills' page, and when it changed; null for a name that isn't ours. */
export function ourSkillPage(name: string): (Pick<BuiltInSkill, 'body' | 'references'> & { changedAtMs: number }) | null {
  const s = BUILT_IN_SKILLS.find(x => x.name === name)
  return s ? { body: s.body, references: s.references, changedAtMs: changedAtMs(name) } : null
}
