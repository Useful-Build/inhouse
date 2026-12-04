// Our skills, read from the files they ship as (U-08, U-09): the Skills page shows each one's own words and nothing we
// wrote about it. The Worker bundle carries every `runner/image/plugin/skills/<name>/SKILL.md` and every
// `references/**/*.md` beside it (a Vite glob), so a new folder in the plugin shows up on the page with no code change here.
// `dataviz` ships inside the engine, so there is no file of ours to show: it has no instructions on the page (`body: null`).
/// <reference types="vite/client" />
// (build-support/skills.test.ts, in the node project, imports this file: that project has no Vite types of its own.)
import { RESERVED_SKILL_NAMES, stripFrontmatter } from '../../shared/protocol/brand-skills.ts'

/** One reference file of a skill: its path under the skill's folder, a title and its text (no frontmatter). */
export type BuiltInReference = { path: string; title: string; body: string }
/** One of our skills as its files say it. `body` is null for a skill with no file of ours (the engine's). */
export type BuiltInSkill = { name: string; description: string; body: string | null; references: BuiltInReference[] }

const FRONT = /^\uFEFF?[ \t]*---[ \t]*\r?\n((?:[^\n]*\n)*?)[ \t]*---[ \t]*(?:\r?\n|$)/
/** The one line we show for the engine's own skill: it has no file here to read a description from. */
const ENGINE_SKILLS: readonly BuiltInSkill[] = [{ name: 'dataviz', description: 'Turns numbers into clear charts and tables.', body: null, references: [] }]

/** A frontmatter value on one line: `key: value`, without quotes around it. */
function frontValue(front: string, key: string): string | null {
  const m = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(front)
  if (!m) return null
  const v = m[1]!.replace(/^(["'])(.*)\1$/, '$2')
  return v === '' ? null : v
}

/**
 * A SKILL.md as the page shows it: its name and description from the frontmatter, and the rest as the instructions. A
 * leading HTML comment (Skill Creator's licence note) is for the file, not the page, so it goes too.
 */
export function parseSkillFile(text: string): { name: string | null; description: string | null; body: string } {
  const front = FRONT.exec(text)?.[1] ?? ''
  return { name: frontValue(front, 'name'), description: frontValue(front, 'description'), body: stripFrontmatter(text).replace(/^<!--[\s\S]*?-->\s*/, '') }
}

/** A reference file's title: its first heading (any level), or its path when it has none. */
function referenceTitle(path: string, body: string): string {
  const heading = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(body)
  return heading?.[1] ?? path
}

/** Licence and notice files stay in the folder, out of the page (a `references/LICENSE.md` is the same file as `LICENSE.txt`). */
const LICENCE = /^(?:licen[cs]e|notice|copying)(?:\.[a-z]+)?$/i

/**
 * Our skills from the files' text, keyed by path from the plugin's `skills/` folder (`pdf/SKILL.md`,
 * `pdf/references/forms.md`): the files, then the engine's. In the order of `RESERVED_SKILL_NAMES` (the names the page
 * has always listed them in), then any other by name. Fails loud when a file is missing its name or description, or its
 * folder and its name differ: the agent loads a skill by that name.
 */
export function builtInSkills(files: Readonly<Record<string, string>>): BuiltInSkill[] {
  const folders = new Set<string>()
  for (const path of Object.keys(files)) folders.add(path.split('/')[0]!)
  const skills: BuiltInSkill[] = []
  for (const folder of [...folders].sort()) {
    const text = files[`${folder}/SKILL.md`]
    if (text === undefined) throw new Error(`The skill folder "${folder}" has no SKILL.md.`)
    const { name, description, body } = parseSkillFile(text)
    if (name !== folder) throw new Error(`${folder}/SKILL.md names the skill "${name}": its name must be its folder's.`)
    if (description === null) throw new Error(`${folder}/SKILL.md has no description.`)
    const references = Object.keys(files)
      .filter(p => p.startsWith(`${folder}/references/`) && p.endsWith('.md') && !LICENCE.test(p.slice(p.lastIndexOf('/') + 1)))
      .sort()
      .map(p => {
        const path = p.slice(folder.length + 1)
        const ref = stripFrontmatter(files[p]!)
        return { path, title: referenceTitle(path, ref), body: ref }
      })
    skills.push({ name, description, body, references })
  }
  const rank = (n: string) => { const i = RESERVED_SKILL_NAMES.indexOf(n); return i < 0 ? RESERVED_SKILL_NAMES.length : i }
  return [...ENGINE_SKILLS, ...skills].sort((a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

const GLOB = import.meta.glob(['../../runner/image/plugin/skills/*/SKILL.md', '../../runner/image/plugin/skills/*/references/**/*.md'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const ROOT = '../../runner/image/plugin/skills/'

/** Every one of our skills, from the plugin's files. */
export const BUILT_IN_SKILLS: readonly BuiltInSkill[] = builtInSkills(Object.fromEntries(Object.entries(GLOB).map(([p, text]) => [p.slice(ROOT.length), text])))
