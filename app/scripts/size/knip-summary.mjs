// Turns knip's JSON report into a short Markdown summary for the weekly size report.
//   node app/scripts/size/knip-summary.mjs <knip.json>
// Counts unused files, exports and types, per area and for the files with the most, and lists the unused files. Advisory:
// knip can't see every entry point (see app/knip.json), so a finding is a place to look, not a verdict.
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const TOP_FILES = 15
const area = file => file.split('/')[0]

/** `issues` is the `issues` array of `knip --reporter json`: [{ file, files, exports, types }]. */
export function renderKnip(issues, version = '') {
  const unusedFiles = issues.filter(i => i.files.length).map(i => i.file).sort()
  const perFile = issues.map(i => ({ file: i.file, exports: i.exports.length, types: i.types.length })).filter(f => f.exports + f.types > 0)
  const perArea = new Map()
  for (const f of perFile) {
    const a = perArea.get(area(f.file)) ?? { exports: 0, types: 0 }
    a.exports += f.exports
    a.types += f.types
    perArea.set(area(f.file), a)
  }
  const sum = key => perFile.reduce((n, f) => n + f[key], 0)
  const out = [`## Unused code (knip${version ? ` ${version}` : ''})`, '', 'Advisory. Findings are places to look: knip can\'t see every entry point.', '']
  out.push(`- Unused files: ${unusedFiles.length}`, `- Unused exports: ${sum('exports')}`, `- Unused exported types: ${sum('types')}`, '')
  if (unusedFiles.length) out.push('Unused files:', ...unusedFiles.map(f => `- \`${f}\``), '')
  if (perArea.size) {
    out.push('| Area | Unused exports | Unused types |', '|---|---:|---:|')
    for (const [name, a] of [...perArea].sort((x, y) => y[1].exports + y[1].types - (x[1].exports + x[1].types) || x[0].localeCompare(y[0]))) out.push(`| ${name} | ${a.exports} | ${a.types} |`)
    out.push('', `Files with the most (top ${TOP_FILES}):`, '')
    const top = [...perFile].sort((x, y) => y.exports + y.types - (x.exports + x.types) || x.file.localeCompare(y.file)).slice(0, TOP_FILES)
    out.push('| File | Exports | Types |', '|---|---:|---:|', ...top.map(f => `| \`${f.file}\` | ${f.exports} | ${f.types} |`))
  }
  return `${out.join('\n')}\n`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const report = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8'))
    if (!Array.isArray(report.issues)) throw new Error('no `issues` array in the knip report')
    const text = renderKnip(report.issues, process.argv[3])
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
    else process.stdout.write(text)
  } catch (e) {
    console.error(`knip-summary: ${e.message}`)
    process.exitCode = 1
  }
}
