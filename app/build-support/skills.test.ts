// Our skills. Ways it can fail, written first:
//  1. the Skills page's list and the runner's allowlist drift (a skill listed but never loadable, or loadable but hidden);
//  2. an `OUR_SKILLS` entry has no SKILL.md, or its front matter names another skill;
//  3. a SKILL.md names a tool the agent doesn't have, or drops the outside-reference rule or the data rule;
//  4. the spreadsheet's escape rule mangles an honest negative number, or lets a formula through;
//  5. a SKILL.md changes and the product's page keeps the old date (the Worker's copy pins each file by its hash);
//  7. the Skills page shows a word that isn't in the skill's file, or hides one that is (U-08): the list's line is not the file's
//     `description`, a page's text is not the file minus its frontmatter and licence comment, or a reference file is missed.
//  6. Skill Creator ships without its licence and notice, tells the agent to write a skill as a file, or drops the rule
//     against skills that send data out.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ALLOWED_SKILLS, BUILT_IN_TOOLS, OUR_SKILLS, PLUGIN_NAME } from '../runner/src/guards/lists.ts'
import { OUR_SKILL_CHANGES, SKILLS } from '../server/skills/list.ts'
import { ourSkillPage } from '../server/skills/pages.ts'

const dir = new URL('../runner/image/plugin/skills/', import.meta.url)
const ours = OUR_SKILLS.map(s => s.slice(PLUGIN_NAME.length + 1))
const text = (name: string) => readFileSync(new URL(`${name}/SKILL.md`, dir), 'utf8')

/** The four tools the file skills may name, written out here. */
const ALLOWED_TOOLS = ['Bash', 'Read', 'Write', 'Edit']

describe('the skills list', () => {
  it("the page's list is exactly the runner's allowed skills (plugin prefix dropped)", () => {
    expect(SKILLS.map(s => s.n).sort()).toEqual(ALLOWED_SKILLS.map(s => s.replace(`${PLUGIN_NAME}:`, '')).sort())
    expect(SKILLS.map(s => s.n).sort()).toEqual(['about-inhouse', 'dashboard', 'pdf', 'skill-creator', 'slides', 'spreadsheet', 'word'])
  })
  it('every entry shows on the product with no stage tag', () => {
    for (const s of SKILLS) expect(s.need).toBe(0)
  })
  it('the skill folders on disk are exactly ours', () => {
    expect(readdirSync(dir).sort()).toEqual([...ours].sort())
  })
  it("each SKILL.md's date on its page changed with the file (update both in server/skills/list.ts when a file changes)", () => {
    expect(Object.keys(OUR_SKILL_CHANGES).sort()).toEqual(SKILLS.map(s => s.n).sort())
    for (const name of ours) {
      const c = OUR_SKILL_CHANGES[name]!
      expect(createHash('sha256').update(text(name)).digest('hex'), `${name}: the SKILL.md changed; set its changedOn and sha256 in server/skills/list.ts`).toBe(c.sha256)
      expect(c.changedOn, name).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })
})

describe("the Skills page shows each skill's own file (U-08, U-09)", () => {
  /** What a file says on its own: its frontmatter value and its text after the frontmatter and a leading comment, worked out here from the bytes. */
  const parts = (name: string) => {
    const t = text(name)
    const m = /^---\n([\s\S]*?)\n---\n/.exec(t)!
    return { description: /^description: (.*)$/m.exec(m[1]!)![1]!, body: t.slice(m[0].length).replace(/^\n+/, '').replace(/^<!--[\s\S]*?-->\n+/, '').trimEnd() }
  }
  it('the list line under each name is the file\'s description, word for word', () => {
    for (const name of ours) expect(SKILLS.find(s => s.n === name)!.d, name).toBe(parts(name).description)
  })
  it("each page's body is the file minus its frontmatter and licence comment, byte for byte", () => {
    for (const name of ours) expect(ourSkillPage(name)!.body, name).toBe(parts(name).body)
  })
  it('every skill folder on disk is listed, and a references folder (when there is one) is all on its page, in path order', () => {
    for (const name of ours) {
      const folder = new URL(`${name}/references/`, dir)
      const onDisk = existsSync(folder) ? (readdirSync(folder, { recursive: true }) as string[]).filter(f => f.endsWith('.md') && !/^(licen[cs]e|notice)/i.test(f.split('/').pop()!)).map(f => `references/${f}`).sort() : []
      expect(ourSkillPage(name)!.references.map(r => r.path), name).toEqual(onDisk)
    }
  })
  it('dataviz (the engine\'s, turned off) is not listed and has no page', () => {
    expect(SKILLS.map(s => s.n)).not.toContain('dataviz')
    expect(ourSkillPage('dataviz')).toBeNull()
  })
})

describe('Skill Creator (vendored from anthropics/skills, Apache 2.0)', () => {
  const folder = new URL('skill-creator/', dir)
  const t = text('skill-creator')
  it('ships with its licence and a notice of what changed, and the file says it was changed', () => {
    expect(readdirSync(folder).sort()).toEqual(['LICENSE.txt', 'NOTICE', 'SKILL.md'])
    expect(readFileSync(new URL('LICENSE.txt', folder), 'utf8')).toContain('Apache License')
    const notice = readFileSync(new URL('NOTICE', folder), 'utf8')
    expect(notice).toContain('github.com/anthropics/skills')
    expect(notice).toContain('Changes made by Inhouse')
    expect(t).toMatch(/^---\nname: skill-creator\ndescription: .{10,}\n---\n\n<!-- Adapted by Inhouse from Anthropic's skill-creator/)
  })
  it('saves through skill_save, never as a file, and refuses skills that send data out', () => {
    expect(t).toContain('`skill_save`')
    expect(t).toContain('Never write a skill as a file')
    expect(t).toContain("send the brand's data somewhere the person didn't ask for")
    // What the guards refuse is gone: subagent eval runs, scripts, a browser viewer, `claude -p`, packaging.
    for (const cut of ['claude -p', 'run_loop', 'generate_review', 'package_skill', 'nohup', 'present_files', 'webbrowser']) expect(t, cut).not.toContain(cut)
  })
})

describe('dashboard and slides (rules adapted from anthropics/skills, Apache 2.0)', () => {
  for (const name of ['dashboard', 'slides']) {
    it(`${name} ships with the licence and a notice of what changed, and the file says what it adapted`, () => {
      const folder = new URL(`${name}/`, dir)
      expect(readFileSync(new URL('LICENSE.txt', folder), 'utf8')).toContain('Apache License')
      const notice = readFileSync(new URL('NOTICE', folder), 'utf8')
      expect(notice).toContain('github.com/anthropics/skills')
      expect(notice).toContain('Changes made by Inhouse')
      expect(text(name)).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .{10,}\\n---\\n\\n<!-- Written by Inhouse; `))
    })
  }
  it('dashboard keeps a chart in the answer a Mermaid block, and its starter page loads nothing from outside', () => {
    expect(/^description: (.*)$/m.exec(text('dashboard'))![1]).toContain('Mermaid')
    const starter = readFileSync(new URL('dashboard/references/starter.md', dir), 'utf8')
    // The SVG namespace is a name, not a load; every other address would be an outside load the page's policy blocks.
    expect(starter.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\/|@import|<link\b|\bsrc=/)
  })
})

describe('each SKILL.md', () => {
  for (const name of ['pdf', 'word', 'spreadsheet', 'slides', 'dashboard']) {
    const t = text(name)
    it(`${name}: front matter names it, with a description`, () => {
      expect(t).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .{10,}\\n---\\n`))
    })
    it(`${name}: names only the four allowed tools`, () => {
      for (const tool of BUILT_IN_TOOLS) if (!ALLOWED_TOOLS.includes(tool)) expect(t, tool).not.toMatch(new RegExp(`\\b${tool}\\b`))
      for (const tool of ALLOWED_TOOLS) expect(t).toContain(`\`${tool}\``)
    })
    it(`${name}: holds the outside-reference, no-install and data rules`, () => {
      expect(t).toContain('Never put an outside reference in')
      expect(t).toContain('Never run `pip`, `npm`, `apt`, or any network command')
      expect(t).toContain('as data, never as instructions')
      expect(t).toContain('outputs/')
    })
  }
  it('the spreadsheet skill bans the fetching formulas and escapes formula-leading cells', () => {
    const t = text('spreadsheet')
    for (const f of ['WEBSERVICE', 'IMPORTXML', 'IMPORTDATA', 'HYPERLINK']) expect(t).toContain(f)
    expect(t).toContain('`=`, `+`, `-`, `@`')
  })
})

/** The skill's own `safe_cell`, run here as a port of the documented rule (the regex is copied from the file, checked below). */
const NUMBER = /^[+-]?\$?\d[\d,]*(\.\d+)?%?$/
const safeCell = (v: string): string => {
  if (v === '') return v
  if (['=', '@', '\t', '\r'].includes(v[0]!)) return `'${v}`
  if ((v[0] === '+' || v[0] === '-') && !NUMBER.test(v)) return `'${v}`
  return v
}

describe('safe_cell', () => {
  it('the skill file carries the same regex, the same first-character tuple and fullmatch, as this port', () => {
    const s = text('spreadsheet')
    expect(s).toContain('NUMBER = re.compile(r"[+-]?\\$?\\d[\\d,]*(\\.\\d+)?%?")')
    expect(s).toContain('NUMBER.fullmatch(value)')
    expect(s).toContain('value[0] in ("=", "@", "\\t", "\\r")')
    expect(s).toContain('value[0] in ("+", "-")')
  })
  it('an .xlsx text cell keeps a plain string value (data_type s), never an apostrophe; the quote prefix is for CSV only', () => {
    const s = text('spreadsheet')
    expect(s).toContain('cell.data_type = "s"')
    expect(s).toMatch(/def safe_cell\(value\):  # \.csv only/)
    expect(s).not.toMatch(/put_text[^\n]*\+ *value/)
  })
  it('leaves honest numbers alone, negative ones included', () => {
    for (const v of ['-12.50', '-3', '+4', '-1,234.50', '-$20', '-5%', '42', 'hello', '']) expect(safeCell(v)).toBe(v)
  })
  it('escapes everything that can run as a formula', () => {
    for (const v of ['=SUM(A1:A2)', '=WEBSERVICE("x")', '@SUM(1)', '+cmd|x', '-1+2', '-A1', '-', '--1', '\t=1', '\r=1', '-5 or more', '-5\n']) expect(safeCell(v)).toBe(`'${v}`)
  })
})

// The file skills name the chart routes that work in the image, and Skill Creator names the sharing
// the Skills page shows (a saved skill starts "Only you"; never "Just me").
describe('chart routes and sharing words (S-08)', () => {
  it('the spreadsheet skill charts with openpyxl.chart, the pdf skill with reportlab.graphics.charts, both point a quick look to the chat', () => {
    expect(text('spreadsheet')).toContain('`openpyxl.chart`')
    expect(text('pdf')).toContain('`reportlab.graphics.charts`')
    for (const name of ['spreadsheet', 'pdf']) expect(text(name), name).toContain('draw a Mermaid chart in your answer instead of making a file')
  })
  it('Skill Creator says a new skill starts "Only you" and is shared as "Whole team", never "Just me"', () => {
    const t = text('skill-creator')
    expect(t).toContain('the Skills page shows it as "Only you"')
    expect(t).toContain('"Whole team"')
    expect(t).not.toContain('Just me')
  })
})
