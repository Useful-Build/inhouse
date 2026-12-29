// The skills the agent has: our own skills (the engine's bundled `dataviz` is
// off). The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts), with a title and a line for people beside the file's name and `description`. A test in
// build-support/ fails if the list and the runner's `OUR_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info', 'skill-scanner': 'shield_lock',
}
const DEFAULT_ICON = 'auto_awesome'

/**
 * What each of our skills is called on the page, and one plain line on what it does. The file's own name and `description`
 * are written for the agent, which reads them as they are. A skill folder added without words here still lists by its
 * file's; a test fails until they're added.
 */
const WORDS: Readonly<Record<string, { title: string; line: string }>> = {
  pdf: { title: 'PDF reports', line: 'Makes PDF reports and one-pagers, and reads the PDFs you attach.' },
  word: { title: 'Word documents', line: 'Writes and edits Word documents, and reads the ones you attach.' },
  spreadsheet: { title: 'Spreadsheets', line: 'Makes Excel and CSV files, and reads the ones you attach.' },
  slides: { title: 'Slide decks', line: 'Turns your numbers and notes into a PowerPoint deck.' },
  'skill-creator': { title: 'Skill creator', line: 'Turns a job you do often into a skill, or improves one you made.' },
  'about-inhouse': { title: 'About Inhouse', line: 'Answers questions about what Inhouse can do and how to set it up.' },
  'skill-scanner': { title: 'Skill scanner', line: 'Checks a skill for anything unsafe before you save or share it.' },
}

/** Three short example requests for each of our skills, the "Try asking" cards on its page. A skill folder added without them still lists; a test fails until they're added here. */
const EXAMPLES: Readonly<Record<string, readonly [string, string, string]>> = {
  pdf: ["Turn last week's sales into a one-page PDF.", 'Make a printable price list of our products as a PDF.', "Make a one-page PDF of this month's best-selling products."],
  word: ['Write a one-page returns policy as a Word document.', 'Draft a letter asking a supplier for a new delivery date.', 'Draft a wholesale welcome letter as a Word document.'],
  spreadsheet: ["Put last month's orders in a spreadsheet and total them by product.", 'List products with under two weeks of stock in a spreadsheet.', "Export this week's unshipped orders as a CSV file."],
  slides: ["Turn this week's sales into a five-slide deck.", "Make a deck on last month's returns and their reasons.", "Make a deck on this month's best sellers for the team meeting."],
  'skill-creator': ["Create a skill that sums up each week's wholesale orders.", 'Create a skill that finds orders not shipped after 3 days.', 'Turn how we answer return requests into a skill.'],
  'about-inhouse': ['How do I connect a helpdesk to Inhouse?', 'What can you change without asking me first?', 'How often do you check the store?'],
  'skill-scanner': ["What can a skill do once it's shared with the team?", 'What makes a skill unsafe to use?', 'What do you check before a skill is shared with the team?'],
}

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-14', sha256: '1d33057024b425c7882e43ce2c79eafaca0a954a4cb6450800063dfa1daf3e16' },
  word: { changedOn: '2026-12-04', sha256: 'db6e3860e23aa432bb6514a50c1176204948d0c845b2bdfc2ef7edf1e18771f2' },
  spreadsheet: { changedOn: '2026-12-24', sha256: 'f140838ec2a3db804c4d6685dbd09c1b760bdf8e2f56efcffb162d6cf55ea807' },
  slides: { changedOn: '2026-12-11', sha256: 'b6f601ce68666241d8a4786b6cfd1fda239d4666975ea17d53e74a0bf28202b4' },
  'skill-creator': { changedOn: '2026-12-24', sha256: '96fb7b0631c1668608986784b268f01fbc2b105aef5c940c642e3aa9d78b4605' },
  'about-inhouse': { changedOn: '2026-12-28', sha256: '6ae732c106a0bbbe7b5ae4f0c392766aa272d0412b803ca33ee35e4559cf56dc' },
  'skill-scanner': { changedOn: '2026-12-28', sha256: '5ae07c4559adfb03813c9eefbe56e0fe265196833eb9298c6b14a6748559ec8e' },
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
  return {
    n: s.name, d: s.description, ...(Object.hasOwn(WORDS, s.name) ? WORDS[s.name] : {}), icon: Object.hasOwn(ICONS, s.name) ? ICONS[s.name]! : DEFAULT_ICON, need: 0, by: 'Inhouse', used: '',
    ...(Object.hasOwn(EXAMPLES, s.name) ? { example: EXAMPLES[s.name]![0], examples: [...EXAMPLES[s.name]!] } : {}),
    updatedAt: { iso: new Date(ms).toISOString(), ms },
  }
}

export const SKILLS: readonly SkillDef[] = BUILT_IN_SKILLS.map(s => skillDefOf(s))
