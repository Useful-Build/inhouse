// The decided lists, pinned. Ways they could go wrong, written first:
// - a tool is added to or dropped from the list by a code change rather than a decision (AskUserQuestion was taken out
//   of the decided 20: nothing answers it, and the product asks through question_ask);
// - a tool that can't work here comes back (the MCP resource tools with no resource server, WaitForMcpServers with
//   tool search on, TaskStop with background tasks off);
// - a list holds a duplicate, so the count looks right with one missing;
// - dataviz (turned off 2026-12-05) or another bundled skill becomes allowed, or one of ours is turned off;
// - a skill outside ours becomes allowed.
import { describe, expect, it } from 'vitest'
import { BUILT_IN_PLUGINS_OFF, BUILT_IN_TOOLS, BUNDLED_SKILLS_OFF, OUR_SKILLS, PLUGIN_NAME } from '../../src/guards/lists.ts'

/** The decision log's 20 ("Engine built-in tools") less AskUserQuestion, written out here, not imported. */
const DECIDED_19 = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep',
  'Bash',
  'WebSearch', 'WebFetch',
  'Agent', 'Skill', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskStop',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'WaitForMcpServers',
]
const CANNOT_WORK_HERE = ['ListMcpResourcesTool', 'ReadMcpResourceTool', 'WaitForMcpServers', 'TaskStop']

describe('the decided lists', () => {
  it('the built-in tools are exactly the decided 19, without the ask tool nothing answers', () => {
    expect([...BUILT_IN_TOOLS].sort()).toEqual(DECIDED_19.filter((t) => !CANNOT_WORK_HERE.includes(t)).sort())
  })

  it('our skills are one per file type (slides beside pdf, word and spreadsheet) plus the skill creator', () => {
    expect([...OUR_SKILLS].sort()).toEqual(['inhouse:about-inhouse', 'inhouse:brand-writing', 'inhouse:design-taste', 'inhouse:images', 'inhouse:pdf', 'inhouse:skill-creator', 'inhouse:skill-scanner', 'inhouse:slides', 'inhouse:spreadsheet', 'inhouse:visual-design', 'inhouse:word'])
  })

  it('the skills: ours only, and all 16 bundled skills (dataviz included) off', () => {
    expect(BUNDLED_SKILLS_OFF).toHaveLength(16)
    expect(new Set(BUNDLED_SKILLS_OFF).size).toBe(16)
    expect(BUNDLED_SKILLS_OFF).toContain('dataviz')
    for (const s of OUR_SKILLS) {
      expect(s.startsWith(`${PLUGIN_NAME}:`)).toBe(true)
      expect(BUNDLED_SKILLS_OFF as readonly string[]).not.toContain(s)
    }
  })

  it('the six built-in plugins are off', () => {
    expect([...BUILT_IN_PLUGINS_OFF].sort()).toEqual([
      'cc-plugin-agents-md@builtin',
      'cc-plugin-flag-gate@builtin',
      'cc-plugin-flag@builtin',
      'cc-plugin-plugin-authoring@builtin',
      'cc-plugin-privacy@builtin',
      'cc-plugin-verbs@builtin',
    ])
  })
})
