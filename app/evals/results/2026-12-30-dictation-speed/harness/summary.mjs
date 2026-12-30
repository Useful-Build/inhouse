// The numbers of one run, from its results file. Run by itself: node summary.mjs ../raw/<out>.json
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { hasEntity, wer, words } from '../../../dictation/score.ts'
import { cleanDictation } from '../../../../shared/dictation/clean.ts'
import { LONG, REFERENCES } from './clips.mjs'

const sorted = list => [...list].sort((a, b) => a - b)
const at = (list, share) => sorted(list)[Math.ceil(share * list.length) - 1]
const ms = n => `${Math.round(n)} ms`
const row = (...cells) => `| ${cells.join(' | ')} |`
const table = (head, body) => [row(...head), row(...head.map(() => '---')), ...body.map(cells => row(...cells))]
const median = list => at(list, 0.5)

/** Errors over words for the whole set, by the repo's own scorer. The leaderboard's normalised figure comes from real.py. */
function corpus(pairs) {
  let errors = 0
  let total = 0
  for (const [reference, text] of pairs) { const n = words(reference).length; errors += wer(reference, text) * n; total += n }
  return `${(100 * errors / total).toFixed(2)}%`
}

export function summary(results) {
  const out = [`# ${results.at}, ${results.machine.join(', ')} cores, Chrome ${results.browser}`, ...(results.load ? [`Load average: ${results.load.map(l => l.load.toFixed(1)).join(' ')}`] : []), ...(results.busy ?? []).map(b => `Cores other programs used, ${b.what}: median ${median(b.cores)}, most ${Math.max(...b.cores)}`)]
  if (results.stages.length > 0) {
    out.push('', '## Where the time goes (median)', '')
    out.push(...table(['Setup', 'Clip', 'All', 'Picture', 'Encoder', 'Bridge', 'Decoder', 'First step', 'Steps', 'Each step', 'First round, all'], results.stages.flatMap(s =>
      [...new Set(s.stages.map(r => r.clip))].map(clip => {
        const runs = s.stages.filter(r => r.clip === clip)
        const mid = key => ms(median(runs.map(r => r[key])))
        return [s.setup, clip, mid('ms'), mid('mel'), mid('encoder'), mid('bridge'), mid('decoder'), mid('firstStep'), runs[0].steps, `${median(runs.map(r => r.perStep)).toFixed(1)} ms`, ms(runs[0].ms)]
      }))))
    for (const s of results.stages) out.push(`${s.setup}: loaded in ${ms(s.loadMs)}, then 1 s of hum took ${ms(s.dummy.ms)} (encoder ${ms(s.dummy.encoder)}), isolated ${s.isolated}`)
  }
  if (results.live.length > 0) {
    out.push('', '## From Stop to text, on the app\'s own path', '')
    const groups = Map.groupBy(results.live, r => [r.side, `${r.threads}`, r.cold ? 'cold' : 'warm', r.kind].join('|'))
    out.push(...table(['Side', 'Threads', 'Start', 'Clip', 'Runs', 'p50', 'p95', 'Worst', 'Stop after 0.3 s', '0.6 s', '1 s'], [...groups].map(([key, runs]) => {
      const all = runs.map(r => r.ms)
      return [...key.split('|'), runs.length, ms(at(all, 0.5)), ms(at(all, 0.95)), ms(Math.max(...all)), ...[0.3, 0.6, 1].map(lag => runs.filter(r => r.lag === lag).map(r => Math.round(r.ms)).join(', ') || '-')]
    })))
    out.push('With under 20 runs the p95 is the slowest one.')
    const last = results.sides.at(-1).label
    for (const r of results.live) {
      const other = results.live.find(o => o.side !== r.side && o.round === r.round && o.threads === r.threads && o.clip === r.clip && o.cold === r.cold)
      if (r.side === last && other && other.text !== r.text) out.push(`Different text for ${r.clip}: "${other.text}" (${other.side}) and "${r.text}" (${r.side})`)
    }
  }
  if (results.texts.length > 0) {
    const errors = results.texts.filter(t => t.error)
    const textOf = name => cleanDictation(results.texts.find(t => t.name === name && !t.whole)?.text ?? '')
    out.push('', '## Accuracy', '', `Failed clips: ${errors.length}${errors.map(e => ` ${e.name}: ${e.error}`).join('')}`)
    const store = [...REFERENCES.values()].filter(r => r.set === 'ecommerce')
    const checks = store.flatMap(r => r.entities.map(e => ({ file: r.file, e, ok: hasEntity(textOf(r.file), e), text: textOf(r.file) })))
    out.push(`Store phrases: ${checks.filter(c => c.ok).length} of ${checks.length} names and numbers exact, WER ${corpus(store.map(r => [r.reference, textOf(r.file)]))}`)
    for (const c of checks.filter(c => !c.ok)) out.push(`  missed ${c.e} in ${c.file}: ${c.text}`)
    const people = [...REFERENCES.values()].filter(r => r.set !== 'ecommerce')
    out.push(`Real speech, repo scorer: ${corpus(people.map(r => [r.reference, textOf(r.file)]))} over ${people.length} clips`)
    const long = whole => LONG.map(c => [c.files.map(f => REFERENCES.get(f).reference).join(' '), results.texts.find(t => t.name === c.name && t.whole === whole)?.text ?? ''])
    out.push(`Long clips, repo scorer: ${corpus(long(false))} in the app's pieces${results.texts.some(t => t.whole) ? `, ${corpus(long(true))} heard whole` : ''}, over ${LONG.length} clips`)
    const cut = results.texts.filter(t => t.texts?.length > 1)
    out.push(`Cut into pieces: ${cut.length} clips, ${cut.reduce((n, t) => n + t.texts.length - 1, 0)} cuts`)
  }
  if (results.errors.length > 0) out.push('', '## Errors', '', ...results.errors.map(e => `- ${e.what}: ${e.error}`))
  return out.join('\n') + '\n'
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(summary(JSON.parse(readFileSync(process.argv[2], 'utf8'))))
