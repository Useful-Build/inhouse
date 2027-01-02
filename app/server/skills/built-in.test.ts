// Our skills from their files (U-08, U-09). Ways the Skills page could show a person text that isn't the skill's own, or
// lose some of it, written first:
//  1. a skill's frontmatter, or the licence comment after it, reaches the page, or any word of its body is lost;
//  2. the list's line under a name is not the file's `description` (a hand-written line crept back);
//  3. a new folder in the plugin needs a code change to show up, or a file's name and its folder's can differ unseen;
//  4. a reference file comes out of order, keeps its frontmatter, or a licence or notice file shows as one;
//  5. dataviz (the engine's, turned off) is not listed.
// The files on disk against the real list, byte for byte: build-support/skills.test.ts (it reads the files, which a Worker can't).
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { BUILT_IN_SKILLS, builtInSkills, parseSkillFile } from './built-in.ts'
import { OUR_SKILL_CHANGES, SKILLS, changedAtMs, skillDefOf } from './list.ts'
import { ourSkillPage } from './pages.ts'

const file = (name: string, description: string, body: string, comment = '') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${comment ? `<!-- ${comment} -->\n\n` : ''}${body}\n`

describe('a SKILL.md as the page shows it', () => {
  it('drops the frontmatter and the licence comment, keeps the rest as written', () => {
    const p = parseSkillFile(file('pdf', 'Makes a PDF.', '# PDF files\n\nUse it for `reports`.\n\n---\n\n## Steps\n\n1. Read.', 'Adapted from somewhere'))
    expect(p).toEqual({ name: 'pdf', description: 'Makes a PDF.', body: '# PDF files\n\nUse it for `reports`.\n\n---\n\n## Steps\n\n1. Read.' })
  })
  it('property: nothing outside the body reaches the page, nothing inside it is lost', () => {
    const word = fc.stringMatching(/^[A-Za-z0-9]{1,10}$/)
    const line = fc.array(word, { minLength: 1, maxLength: 6 }).map(w => w.join(' '))
    // A body starts with a heading or a plain line, and may hold rules, lists and blank lines, never a leading comment or `---` frontmatter.
    const body = fc.array(fc.oneof(line, line.map(l => `## ${l}`), line.map(l => `- ${l}`), fc.constant('---')), { minLength: 1, maxLength: 12 })
      .map(ls => ['# Title', ...ls].join('\n\n'))
    // The markers are outside the words' alphabet, so a body can never hold one by chance.
    fc.assert(fc.property(word, line, body, fc.option(line, { nil: undefined }), (name, description, b, comment) => {
      const p = parseSkillFile(file(name, `§desc ${description}`, b, comment === undefined ? '' : `§note ${comment}`))
      expect(p.name).toBe(name)
      expect(p.description).toBe(`§desc ${description}`)
      expect(p.body).toBe(b)
      expect(p.body).not.toMatch(/§|^name:|^description:/m)
    }))
  })
})

describe('the PDF and Slide decks cards, now new decks and number reports go to Visual design', () => {
  const card = (name: string) => SKILLS.find(s => s.n === name)!
  const asks = (name: string) => card(name).examples!

  it('PDF reports offers plain documents, never a report with numbers', () => {
    expect(card('pdf').line).toBe('Makes letters, forms, invoices and price lists. Reads attached PDFs.')
    for (const ask of asks('pdf')) expect(ask).not.toMatch(/sales|report|one-pager|one-page|best-selling/i)
  })
  it('Slide decks only asks about a deck that is attached', () => {
    expect(card('slides').line).toBe('Reads and edits the decks you attach. Visual design makes new ones.')
    for (const ask of asks('slides')) expect(ask).toContain('deck I attach')
  })
  it('says which example requests need a file, so their cards wait for one', () => {
    expect(card('slides').needsFile).toEqual(asks('slides'))
    // Words about a file the person has at hand, in any skill: "the deck I attach", "this product", "this Word report".
    for (const s of SKILLS) expect(s.needsFile ?? [], s.n).toEqual(s.examples!.filter(e => /\bI attach\b|\bthis (?:\w+ )?(?:report|spreadsheet|deck|file|product)\b/i.test(e)))
  })
})

describe('the built-in list', () => {
  it('has our seven skills in the order the page has always listed them, each from its file, and not the engine\'s dataviz', () => {
    expect(BUILT_IN_SKILLS.map(s => s.name)).toEqual(['pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse', 'skill-scanner', 'brand-writing', 'design-taste', 'visual-design', 'images'])
    expect(SKILLS.map(s => s.n)).toEqual(BUILT_IN_SKILLS.map(s => s.name))
    for (const s of SKILLS) expect(s.d, s.n).toBe(BUILT_IN_SKILLS.find(x => x.name === s.n)!.description)
  })
  it('gives each a short example request for its page', () => {
    for (const s of SKILLS) {
      expect(s.examples, s.n).toHaveLength(3)
      expect(new Set(s.examples).size, s.n).toBe(3)
      // A tab loaded before the list reads this one.
      expect(s.example, s.n).toBe(s.examples![0])
      for (const e of s.examples!) {
        expect(e.trim(), s.n).toBe(e)
        expect(e.length, s.n).toBeGreaterThan(10)
        expect(e.length, s.n).toBeLessThanOrEqual(80)
      }
    }
  })
  it('gives each a title and one plain line for its page, beside the id and the description the agent reads', () => {
    for (const s of SKILLS) {
      expect(s.title, `${s.n} has no title: add it to WORDS in server/skills/list.ts`).toMatch(/^[A-Z][A-Za-z ]{2,29}$/)
      expect(s.line, `${s.n} has no line: add it to WORDS in server/skills/list.ts`).toMatch(/^[A-Z].{10,69}\.$/)
      // Written for people: no tool, file ending or library name, and no dash.
      expect(s.line, s.n).not.toMatch(/_|—|–|\(|python|openpyxl|\bload\b/i)
      expect(s.title, s.n).not.toBe(s.n)
    }
    expect(new Set(SKILLS.map(s => s.title)).size).toBe(SKILLS.length)
  })
  it('sends a date for each, the one the page reads again, so a list refresh never looks like a change', () => {
    for (const s of SKILLS) expect(s.updatedAt?.ms, s.n).toBe(ourSkillPage(s.n)!.changedAtMs)
  })
  it('a folder added to the plugin shows up with no code change: listed, with its description and a page', () => {
    const files = {
      'pdf/SKILL.md': file('pdf', 'Makes a PDF.', '# PDF'),
      'weekly-stock/SKILL.md': file('weekly-stock', 'Counts the stock each week.', '# Weekly stock\n\nCount it.'),
    }
    const skills = builtInSkills(files)
    expect(skills.map(s => s.name)).toEqual(['pdf', 'weekly-stock'])
    const added = skills.find(s => s.name === 'weekly-stock')!
    expect(added).toEqual({ name: 'weekly-stock', description: 'Counts the stock each week.', body: '# Weekly stock\n\nCount it.', references: [] })
    const changes = { ...OUR_SKILL_CHANGES, 'weekly-stock': { changedOn: '2026-12-05', sha256: 'x' } }
    expect(skillDefOf(added, changes)).toMatchObject({ n: 'weekly-stock', d: 'Counts the stock each week.', need: 0, by: 'Inhouse', icon: 'auto_awesome' })
    expect(skillDefOf(added, changes)).not.toHaveProperty('mine')
  })
  it('fails loud for a file with no description, a name that is not its folder, a folder with no SKILL.md, or a skill with no date', () => {
    expect(() => builtInSkills({ 'a/SKILL.md': '---\nname: a\n---\n\nBody' })).toThrow(/no description/)
    expect(() => builtInSkills({ 'a/SKILL.md': file('b', 'Does b.', 'Body') })).toThrow(/its folder's/)
    expect(() => builtInSkills({ 'a/references/x.md': '# x' })).toThrow(/no SKILL.md/)
    expect(() => changedAtMs('no-such-skill')).toThrow(/OUR_SKILL_CHANGES/)
  })
})

describe('reference files', () => {
  const files = {
    'forms/SKILL.md': file('forms', 'Fills in forms.', '# Forms'),
    'forms/references/zeta.md': '# Zeta\n\nLast.',
    'forms/references/api/fields.md': '---\ntitle: ignored\n---\n\n## Field types\n\nText and number.',
    'forms/references/alpha.md': 'No heading here.',
    'forms/references/LICENSE.md': '# Licence\n\nApache.',
    'forms/references/NOTICE.md': 'Notice.',
    'forms/references/license.txt': 'Apache',
    'forms/references/diagram.png': 'binary',
    'other/SKILL.md': file('other', 'Another.', '# Other'),
    'other/references/only.md': '# Only',
  }
  const refs = builtInSkills(files).find(s => s.name === 'forms')!.references

  it('come in path order, with the frontmatter stripped and the licence and notice files left out', () => {
    expect(refs.map(r => r.path)).toEqual(['references/alpha.md', 'references/api/fields.md', 'references/zeta.md'])
    expect(refs[1]!.body).toBe('## Field types\n\nText and number.')
    expect(refs[2]!.body).toBe('# Zeta\n\nLast.')
  })
  it('are titled by their first heading, or by their path when they have none', () => {
    expect(refs.map(r => r.title)).toEqual(['references/alpha.md', 'Field types', 'Zeta'])
  })
  it('have a title in plain words: a heading\'s inline markdown is dropped, and what only looks like it stays', () => {
    const titled = (heading: string) => builtInSkills({ 'a/SKILL.md': file('a', 'Does a.', '# A'), 'a/references/x.md': `# ${heading}\n\nText.` })[0]!.references[0]!.title
    expect(titled('FLUX 3.1 (`black-forest-labs/flux-3.1-image`)')).toBe('FLUX 3.1 (black-forest-labs/flux-3.1-image)')
    expect(titled('**Bold** and *soft* in [the guide](https://example.test/a)')).toBe('Bold and soft in the guide')
    for (const plain of ['5 * 3 * 2', '[Title]', 'keep_the_name']) expect(titled(plain)).toBe(plain)
    for (const s of BUILT_IN_SKILLS) for (const r of s.references) expect(r.title, `${s.name}/${r.path}`).not.toMatch(/`|\*\*|\]\(/)
  })
  it("belong to their own skill's page only", () => {
    expect(builtInSkills(files).find(s => s.name === 'other')!.references.map(r => r.path)).toEqual(['references/only.md'])
  })
  it("a built-in's page carries its own, whatever they are (an empty list when it has none)", () => {
    for (const s of BUILT_IN_SKILLS) expect(ourSkillPage(s.name)!.references, s.name).toEqual(s.references)
  })
})
