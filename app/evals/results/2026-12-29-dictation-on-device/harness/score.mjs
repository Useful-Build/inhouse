// Scores results.json with the repo's own rules. Usage: node score.mjs <results.json> <whisper.json>
import { readFileSync } from 'node:fs'; import { pathToFileURL } from 'node:url'
const { hasEntity, wer } = await import('../../app/evals/dictation/score.ts'); const { cleanDictation } = await import('../../app/shared/dictation/clean.ts')
export function report(results, rows) {
  const by = new Map(rows.map(r => [r.file, r])); const lines = []
  for (const [name, r] of Object.entries(results)) {
    lines.push(`\n## ${name}${r.failed ? '  FAILED: ' + r.failed.slice(0, 300) : ''}`); if (r.ready) lines.push(`load ${r.ready.loadMs} ms, isolated ${r.ready.isolated}, gpu ${r.ready.gpu}, CSP blocks ${JSON.stringify(r.violations ?? [])}`)
    const errors = r.clips.filter(c => c.error); if (errors.length) lines.push(`errors ${errors.length}: ${errors[0].file} ${errors[0].error}`)
    for (const c of r.clips.filter(c => c.file.startsWith('speed'))) lines.push(`${c.file}: ${c.ms} ms for ${c.seconds.toFixed(0)} s (${(c.seconds * 1000 / c.ms).toFixed(1)}x real time)`)
    for (const voice of ['luna', 'orion']) {
      const rs = r.clips.filter(c => c.file.startsWith(`aura/${voice}`)); if (!rs.length) continue
      const texts = rs.map(c => cleanDictation(c.text)), refs = rs.map(c => by.get(c.file)); const ents = refs.flatMap((x, i) => x.entities.map(e => hasEntity(texts[i], e))); const ms = rs.map(c => c.ms).sort((a, b) => a - b)
      lines.push(`${voice}: ${ents.filter(Boolean).length} of ${ents.length} entities exact, WER ${(refs.reduce((s, x, i) => s + wer(x.reference, texts[i]), 0) / rs.length * 100).toFixed(1)}%, starts with a capital ${texts.filter(t => /^[A-Z]/.test(t)).length}/${rs.length}, p50 ${ms[ms.length >> 1]} ms, p95 ${ms[Math.round(.95 * (ms.length - 1))]} ms`)
    }
    const real = r.clips.filter(c => c.file.startsWith('real/')); if (real.length) lines.push(`real speech: ${real.length} clips, rough WER ${(real.reduce((s, c) => s + wer(by.get(c.file).reference, c.text), 0) / real.length * 100).toFixed(1)}% (repo scorer, not comparable to 8.2%; the normalised figure is scored later)`)
  }
  return lines.join('\n')
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(report(JSON.parse(readFileSync(process.argv[2])), JSON.parse(readFileSync(process.argv[3])).rows))
