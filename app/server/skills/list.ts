// The skills the agent has (P6a W3, and Skill Creator from P6a's brand skills): `dataviz`, the one bundled skill we keep,
// and our own. The Skills page reads this list (route 79) with the brand's own skills after it; a test in
// build-support/ fails if it and the runner's `ALLOWED_SKILLS` ever differ.
import type { SkillDef } from '../../shared/contract/skill.ts'

/** Plugin-qualified names are the runner's (`inhouse:pdf`); the page shows the plain name. */
export const SKILLS: readonly SkillDef[] = [
  { n: 'dataviz', d: 'Turns numbers into clear charts and tables.', icon: 'monitoring', need: 0, by: 'Inhouse team', used: '' },
  { n: 'pdf', d: 'Makes a PDF, or reads one you attach.', icon: 'picture_as_pdf', need: 0, by: 'Inhouse team', used: '' },
  { n: 'word', d: 'Makes a Word document, or reads and updates one you attach.', icon: 'description', need: 0, by: 'Inhouse team', used: '' },
  { n: 'spreadsheet', d: 'Makes an Excel workbook or a CSV file, or reads one you attach.', icon: 'grid_view', need: 0, by: 'Inhouse team', used: '' },
  { n: 'slides', d: 'Makes a PowerPoint slide deck with charts, or reads one you attach.', icon: 'view_quilt', need: 0, by: 'Inhouse team', used: '' },
  { n: 'skill-creator', d: 'Helps you make a skill for your team in a chat, try it out and save it.', icon: 'auto_awesome', need: 0, by: 'Inhouse team', used: '' },
]

/**
 * When each of our skills last changed (route 84's `updatedAt`), and the SHA-256 of the SKILL.md it ships (dataviz's
 * summary is ours, in pages.ts: null). build-support/skills.test.ts fails when a SKILL.md changes without both here.
 */
export const OUR_SKILL_CHANGES: Readonly<Record<string, { changedOn: string; sha256: string | null }>> = {
  dataviz: { changedOn: '2026-11-23', sha256: null },
  pdf: { changedOn: '2026-12-04', sha256: '25b00ee28af6dcd9a2de257b07cdd1a11e4ef991c7ad177c3e915c4ee062fc34' },
  word: { changedOn: '2026-12-04', sha256: 'db6e3860e23aa432bb6514a50c1176204948d0c845b2bdfc2ef7edf1e18771f2' },
  spreadsheet: { changedOn: '2026-12-04', sha256: '9890f2ca8c82c24c5849f032af5e06c797e1d606b1806b95e3d7197d922530d9' },
  slides: { changedOn: '2026-12-04', sha256: '63fe18be0779dc1ec938f4d628e737f78a0e9827a38e959ab5e67f5aeaa73655' },
  'skill-creator': { changedOn: '2026-12-04', sha256: '3709814b0bce723b98becce7ddc1b98fc841b2b7ec559c2eb1e8f3ad0a7bf609' },
}
