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
  pdf: { title: 'PDF reports', line: 'Makes letters, forms, invoices and price lists. Reads attached PDFs.' },
  word: { title: 'Word documents', line: 'Writes and edits Word documents, and reads the ones you attach.' },
  spreadsheet: { title: 'Spreadsheets', line: 'Makes Excel and CSV files, and reads the ones you attach.' },
  slides: { title: 'Slide decks', line: 'Reads and edits decks. Visual design makes new ones.' },
  'skill-creator': { title: 'Skill creator', line: 'Turns a job you do often into a skill, or improves one you made.' },
  'about-inhouse': { title: 'About Inhouse', line: 'Answers questions about what Inhouse can do and how to set it up.' },
  'skill-scanner': { title: 'Skill scanner', line: 'Checks a skill for anything unsafe before you save or share it.' },
  'brand-writing': { title: 'Brand writing', line: "Writes emails, posts and product copy in your brand's voice." },
  'design-taste': { title: 'Design polish', line: 'Makes a file you have look better, and fixes what looks generic.' },
  'visual-design': { title: 'Visual design', line: 'Designs pages, decks and reports that look finished.' },
  images: { title: 'Images', line: 'Makes and edits images for your products and posts.' },
}

/** An example request. `file`: its words are about a file the person has to attach, so its card waits for one instead of sending. */
type Example = string | { file: string }
const askOf = (e: Example): string => (typeof e === 'string' ? e : e.file)

/** Three short example requests for each of our skills, the "Try asking" cards on its page. A skill folder added without them still lists; a test fails until they're added here. */
const EXAMPLES: Readonly<Record<string, readonly [Example, Example, Example]>> = {
  pdf: ['Make a printable price list of our products as a PDF.', 'Make a PDF invoice for a wholesale order.', 'Write a letter to a supplier as a PDF.'],
  word: ['Write a one-page returns policy as a Word document.', 'Draft a letter asking a supplier for a new delivery date.', 'Draft a wholesale welcome letter as a Word document.'],
  spreadsheet: ["Put last month's orders in a spreadsheet and total them by product.", 'List products with under two weeks of stock in a spreadsheet.', "Export this week's unshipped orders as a CSV file."],
  slides: [{ file: 'Sum up the deck I attach in five bullet points.' }, { file: 'Fix the typos in the deck I attach.' }, { file: "Add a slide with this month's sales to the deck I attach." }],
  'skill-creator': ["Create a skill that sums up each week's wholesale orders.", 'Create a skill that finds orders not shipped after 3 days.', 'Turn how we answer return requests into a skill.'],
  'about-inhouse': ['How do I connect a helpdesk to Inhouse?', 'What can you change without asking me first?', 'How often do you check the store?'],
  'skill-scanner': ["What can a skill do once it's shared with the team?", 'What makes a skill unsafe to use?', 'What do you check before a skill is shared with the team?'],
  'brand-writing': ['Write a product description for our best seller.', 'Draft an email to announce our winter sale.', 'Draft a reply to a customer whose parcel is late.'],
  'design-taste': [{ file: 'Make this Word report look better.' }, { file: 'This spreadsheet looks cluttered. Tidy it up.' }, { file: 'Does this deck look generic? Fix what does.' }],
  'visual-design': ["Make a dashboard of last month's sales by channel.", 'Build a pitch deck for our new linen range.', { file: 'Turn this stock file into a designed PDF report.' }],
  images: ['Make a lifestyle photo of our best seller on a kitchen table.', { file: 'Put this product on a plain white background.' }, 'Make three square images for our spring sale post.'],
}

/**
 * When each of our skills last changed (`updatedAt` on routes 79 and 84), and the SHA-256 of the SKILL.md it ships. build-support/skills.test.ts fails when a SKILL.md changes without both here, or a skill
 * has no entry.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string }>> = {
  pdf: { changedOn: '2026-12-29', sha256: '6c21adddb5af4f9087147d2c6341695f27651e157c331f7ea5a03f0cbe8ed09d' },
  word: { changedOn: '2026-12-29', sha256: '0c8109f3af2bec385884056c8c393a911550a449b225606e156b480106a53c60' },
  spreadsheet: { changedOn: '2026-12-29', sha256: '86058fbd60b8c79097497a0eb02875b16ff3487452038cb60a827f1a1ee3ed05' },
  slides: { changedOn: '2026-12-29', sha256: 'd1d71fdf89cd3e746bd11c0d97db1742651b42fef28ba3cafb639bfc597bde97' },
  'skill-creator': { changedOn: '2026-12-29', sha256: '96d3824bf9c7e026c8934126523c1f4b591a9b0a1e1ebb6f48ae095d9abbf8b4' },
  'about-inhouse': { changedOn: '2026-12-30', sha256: '5a63446a04fd5423fa975f3aa30228527f039369de797b95aee230f03c33eb5d' },
  'skill-scanner': { changedOn: '2026-12-28', sha256: 'c3115e1809fc6b6a51eb13d43594027ae834bbe5c12e522108aa2f858fbfea64' },
  'brand-writing': { changedOn: '2026-12-28', sha256: 'afa3da9bfd9142102d4d6b14ec61fb184a013cd4874ca3f2ca0aec61d221b5b9' },
  'design-taste': { changedOn: '2026-12-29', sha256: '9d9d4f4bb1d4f7d6ab28cad6edae869c96fb933cbb565af4905494cec50d7123' },
  'visual-design': { changedOn: '2026-12-29', sha256: '141d50effc1a09ead9156b692943173808b5d1206d251f1a7edbc7c4d5bfe1e5' },
  images: { changedOn: '2026-12-30', sha256: '4b1cfb1bb1476bd79b6004c9f284bfec044cbe6eb6a5a7148d10f6ca26414cd1' },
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
  const examples = Object.hasOwn(EXAMPLES, s.name) ? EXAMPLES[s.name]! : []
  const needsFile = examples.filter(e => typeof e !== 'string').map(askOf)
  return {
    n: s.name, d: s.description, ...(Object.hasOwn(WORDS, s.name) ? WORDS[s.name] : {}), icon: Object.hasOwn(ICONS, s.name) ? ICONS[s.name]! : DEFAULT_ICON, need: 0, by: 'Inhouse', used: '',
    ...(examples.length > 0 ? { example: askOf(examples[0]!), examples: examples.map(askOf) } : {}), ...(needsFile.length > 0 ? { needsFile } : {}),
    updatedAt: { iso: new Date(ms).toISOString(), ms },
  }
}

export const SKILLS: readonly SkillDef[] = BUILT_IN_SKILLS.map(s => skillDefOf(s))
