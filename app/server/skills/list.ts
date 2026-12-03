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
  pdf: { changedOn: '2026-12-04', sha256: 'faaeb4208aafa39ae6ff53759a3fd4f6af3bb51104161b2b5a2dcb83d400c314' },
  word: { changedOn: '2026-12-04', sha256: 'cbf9f33300b43862bcd514df103b540bff1ad507a9ddf301b2de4f8fdadf419e' },
  spreadsheet: { changedOn: '2026-12-04', sha256: '38ec76c04ce4ff55cfdd631dab79d618bee0c6fc37a673b14fccc194e8bdaaec' },
  slides: { changedOn: '2026-12-04', sha256: '710ef51afb0402bb6c53d8f709164e995ad4d3ac2fe928e9f1713377f62cc1c2' },
  'skill-creator': { changedOn: '2026-12-03', sha256: 'a333ffa6caf113f080f2e58fc408be5dcd03dba5d83645f8bc8e48159d0f9edd' },
}
