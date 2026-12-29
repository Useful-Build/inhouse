// The skills the agent has: our own skills (the engine's bundled `dataviz` is
// off). The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts): its name, and the file's `description` as the line under it. A test in
// build-support/ fails if the list and the runner's `OUR_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info', 'skill-scanner': 'shield_lock', images: 'image',
}
const DEFAULT_ICON = 'auto_awesome'

/** Three short example requests for each of our skills, the "Try asking" cards on its page. A skill folder added without them still lists; a test fails until they're added here. */
const EXAMPLES: Readonly<Record<string, readonly [string, string, string]>> = {
  pdf: ["Turn last week's sales into a one-page PDF.", 'Make a printable price list of our products as a PDF.', "Make a one-page PDF of this month's best-selling products."],
  word: ['Write a one-page returns policy as a Word document.', 'Draft a letter asking a supplier for a new delivery date.', 'Draft a wholesale welcome letter as a Word document.'],
  spreadsheet: ["Put last month's orders in a spreadsheet and total them by product.", 'List products with under two weeks of stock in a spreadsheet.', "Export this week's unshipped orders as a CSV file."],
  slides: ["Turn this week's sales into a five-slide deck.", "Make a deck on last month's returns and their reasons.", "Make a deck on this month's best sellers for the team meeting."],
  'skill-creator': ["Create a skill that sums up each week's wholesale orders.", 'Create a skill that finds orders not shipped after 3 days.', 'Turn how we answer return requests into a skill.'],
  'about-inhouse': ['How do I connect a helpdesk to Inhouse?', 'What can you change without asking me first?', 'How often do you check the store?'],
  'skill-scanner': ["What can a skill do once it's shared with the team?", 'What makes a skill unsafe to use?', 'What do you check before a skill is shared with the team?'],
  images: ['Make a lifestyle photo of our best seller on a kitchen table.', 'Put this product on a plain white background.', 'Make three square images for our spring sale post.'],
}

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-29', sha256: '56f117f1576f4768eca33b7ed192664818afeb0659872fce454a060fd12dce26' },
  word: { changedOn: '2026-12-29', sha256: 'ba2d7450b9f1f29a5ddc50fb13852a3879a709c4f1934f212d2acaacf871be83' },
  spreadsheet: { changedOn: '2026-12-24', sha256: 'f140838ec2a3db804c4d6685dbd09c1b760bdf8e2f56efcffb162d6cf55ea807' },
  slides: { changedOn: '2026-12-29', sha256: 'e43b18a11a2b16d4e0ca1ddccfc3f3f7e4c2edbd91b8888071697bb23e10331b' },
  'skill-creator': { changedOn: '2026-12-29', sha256: '04245349e0cdb2096399e42d59793ddee16dd844886c2b0ba8f36fbeea207fdf' },
  'about-inhouse': { changedOn: '2026-12-28', sha256: '6ae732c106a0bbbe7b5ae4f0c392766aa272d0412b803ca33ee35e4559cf56dc' },
  'skill-scanner': { changedOn: '2026-12-28', sha256: '5ae07c4559adfb03813c9eefbe56e0fe265196833eb9298c6b14a6748559ec8e' },
  images: { changedOn: '2026-12-29', sha256: '24eb69f51b03c1f80e3a45cb0484e7842cc9c384407eeaed619f16fc258c780d' },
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
    n: s.name, d: s.description, icon: Object.hasOwn(ICONS, s.name) ? ICONS[s.name]! : DEFAULT_ICON, need: 0, by: 'Inhouse', used: '',
    ...(Object.hasOwn(EXAMPLES, s.name) ? { example: EXAMPLES[s.name]![0], examples: [...EXAMPLES[s.name]!] } : {}),
    updatedAt: { iso: new Date(ms).toISOString(), ms },
  }
}

export const SKILLS: readonly SkillDef[] = BUILT_IN_SKILLS.map(s => skillDefOf(s))
