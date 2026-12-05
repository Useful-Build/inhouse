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

const versions = new Map<string, Promise<string>>()
/**
 * One of our skills' content version: 16 hex of a SHA-256 over exactly what route 84 serves, `JSON.stringify({ body,
 * references })`, so an edit to a reference file changes it too. Apart from the date people read (`changedOn`, a day).
 */
export async function contentVersion(page: Pick<BuiltInSkill, 'body' | 'references'>): Promise<string> {
  const served = JSON.stringify({ body: page.body, references: page.references })
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(served))
  return [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** One of ours' content version, read once per name; fails loud for a name that isn't ours. */
export function ourSkillVersion(name: string): Promise<string> {
  const page = ourSkillPage(name)
  if (!page) return Promise.reject(new Error(`${name} is not one of our skills`))
  let v = versions.get(name)
  if (!v) { v = contentVersion(page); versions.set(name, v) }
  return v
}
