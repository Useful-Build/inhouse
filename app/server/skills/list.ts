// The skills the agent has: our own skills (the engine's bundled `dataviz` is
// off). The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts): its name, and the file's `description` as the line under it. A test in
// build-support/ fails if the list and the runner's `OUR_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info', 'skill-scanner': 'shield_lock', 'brand-writing': 'edit_note',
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
  'brand-writing': ['Write a product description for our best seller.', 'Draft an email to announce our winter sale.', 'Draft a reply to a customer whose parcel is late.'],
}

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-14', sha256: '1d33057024b425c7882e43ce2c79eafaca0a954a4cb6450800063dfa1daf3e16' },
  word: { changedOn: '2026-12-28', sha256: '3ca8f203ae3361c26106b9297693283f18621ad09423960b8871c0e8fde40417' },
  spreadsheet: { changedOn: '2026-12-28', sha256: '7e0a07055e648cd4afd2d47a8a7817c1a9376c272da7cbb1811569e0fbb1d507' },
  slides: { changedOn: '2026-12-28', sha256: 'b4368435ecdba70c9badb98bb872ac5dae09168d252ee1d2076d93cda408b97a' },
  'skill-creator': { changedOn: '2026-12-28', sha256: '17463341c676f21bc11cde0be53e1397aca29bc4c4a9ddea5b3a6612d1123210' },
  'about-inhouse': { changedOn: '2026-12-28', sha256: 'd15229f8bea58db45ab6017921c6073a08c63501461c2fa487fa3c62006a2c2f' },
  'skill-scanner': { changedOn: '2026-12-28', sha256: 'c3115e1809fc6b6a51eb13d43594027ae834bbe5c12e522108aa2f858fbfea64' },
  'brand-writing': { changedOn: '2026-12-28', sha256: 'afa3da9bfd9142102d4d6b14ec61fb184a013cd4874ca3f2ca0aec61d221b5b9' },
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
