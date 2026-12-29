// The skills the agent has: our own skills (the engine's bundled `dataviz` is
// off). The Skills page reads this list (route 79) with the brand's own skills after it. Each entry is built from
// the skill's own file (built-in.ts), with a title and a line for people beside the file's name and `description`. A test in
// build-support/ fails if the list and the runner's `OUR_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'
import { BUILT_IN_SKILLS } from './built-in.ts'

/** The icon a skill's file can't say. A skill not named here (a new folder in the plugin) takes the default. */
const ICONS: Readonly<Record<string, string>> = {
  pdf: 'picture_as_pdf', word: 'description', spreadsheet: 'grid_view', slides: 'view_quilt', 'skill-creator': 'auto_awesome', 'about-inhouse': 'info', 'skill-scanner': 'shield_lock', 'brand-writing': 'edit_note', 'design-taste': 'tune', 'visual-design': 'monitoring', images: 'image',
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
  'brand-writing': { title: 'Brand writing', line: "Writes emails, posts and product copy in your brand's voice." },
  'design-taste': { title: 'Design polish', line: 'Makes a file you have look better, and fixes what looks generic.' },
  'visual-design': { title: 'Visual design', line: 'Designs pages, decks and reports that look finished.' },
  images: { title: 'Images', line: 'Makes and edits images for your products and posts.' },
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
  'brand-writing': ['Write a product description for our best seller.', 'Draft an email to announce our winter sale.', 'Draft a reply to a customer whose parcel is late.'],
  'design-taste': ['Make this Word report look better.', 'This spreadsheet looks cluttered. Tidy it up.', 'Does this deck look generic? Fix what does.'],
  'visual-design': ["Make a dashboard of last month's sales by channel.", 'Build a pitch deck for our new linen range.', 'Turn this stock file into a designed PDF report.'],
  images: ['Make a lifestyle photo of our best seller on a kitchen table.', 'Put this product on a plain white background.', 'Make three square images for our spring sale post.'],
}

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-29', sha256: '28b71431bac42cb4238caf61c33817fcce3859f23d0b51254332600ba7db52a5' },
  word: { changedOn: '2026-12-29', sha256: '0c8109f3af2bec385884056c8c393a911550a449b225606e156b480106a53c60' },
  spreadsheet: { changedOn: '2026-12-28', sha256: '7e0a07055e648cd4afd2d47a8a7817c1a9376c272da7cbb1811569e0fbb1d507' },
  slides: { changedOn: '2026-12-29', sha256: 'd1d71fdf89cd3e746bd11c0d97db1742651b42fef28ba3cafb639bfc597bde97' },
  'skill-creator': { changedOn: '2026-12-29', sha256: '96d3824bf9c7e026c8934126523c1f4b591a9b0a1e1ebb6f48ae095d9abbf8b4' },
  'about-inhouse': { changedOn: '2026-12-28', sha256: 'd15229f8bea58db45ab6017921c6073a08c63501461c2fa487fa3c62006a2c2f' },
  'skill-scanner': { changedOn: '2026-12-28', sha256: 'c3115e1809fc6b6a51eb13d43594027ae834bbe5c12e522108aa2f858fbfea64' },
  'brand-writing': { changedOn: '2026-12-28', sha256: 'afa3da9bfd9142102d4d6b14ec61fb184a013cd4874ca3f2ca0aec61d221b5b9' },
  'design-taste': { changedOn: '2026-12-29', sha256: '9d9d4f4bb1d4f7d6ab28cad6edae869c96fb933cbb565af4905494cec50d7123' },
  'visual-design': { changedOn: '2026-12-29', sha256: '49124bffcfc04944b40bf889d8d63120ed974189c1f7f364576b62fbca90df6d' },
  images: { changedOn: '2026-12-29', sha256: '1b3c1e9c785be020fff0c7a3254e4e0d8d3f551ddef09db3d1c93d650e68fd15' },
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
