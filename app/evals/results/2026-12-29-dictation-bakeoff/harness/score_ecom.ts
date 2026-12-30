// Scores the e-commerce set for every system and arm with the repo's own rules (evals/dictation/score.ts: entity exact
// match and WER), after the same cleanDictation step the app applies (Whisper's text already went through it in
// transcribeClip; Moonshine's gets it here, as the client would). Writes per-row scores and per-arm summaries.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
const [APP, OUTDIR] = process.argv.slice(2) as [string, string]
const { hasEntity, summarise, wer } = await import(`${APP}/evals/dictation/score.ts`)
const { cleanDictation } = await import(`${APP}/shared/dictation/clean.ts`)
const W = JSON.parse(readFileSync(`${OUTDIR}/whisper.json`, 'utf8'))
const ecom = W.rows.filter((r: any) => r.set === 'ecommerce')
const systems: Record<string, Record<string, any[]>> = {}
const add = (sys: string, arm: string, r: any, text: string) => {
  ((systems[sys] ??= {})[arm] ??= []).push({ id: `${r.voice}/${r.id}`, kind: r.kind, voice: r.voice, reference: r.reference, hypothesis: text, wer: text ? wer(r.reference, text) : 1, entities: r.entities.map((e: string) => ({ entity: e, ok: !!text && hasEntity(text, e) })) })
}
for (const r of ecom) for (const arm of ['route', 'prompt']) add('whisper-turbo', arm, r, r.whisper[arm]?.text ?? '')
// Every per-model result file: moonshine-<size>.json, moonshine-<size>-pad.json (0.5 s silence first), hf-<key>.json.
const FILES: [string, string][] = []
for (const size of ['tiny', 'small', 'medium']) FILES.push([`moonshine-${size}`, `moonshine-${size}.json`], [`moonshine-${size}-pad`, `moonshine-${size}-pad.json`])
for (const key of ['parakeet-0.6b-v2', 'cohere-2-nano', 'cohere-2-nano-cpu', 'cohere-2']) FILES.push([key, `hf-${key}.json`])
for (const [sys, name] of FILES) {
  const file = `${OUTDIR}/${name}`; if (!existsSync(file)) continue
  const M = JSON.parse(readFileSync(file, 'utf8')); const byFile = new Map(M.results.map((x: any) => [x.file, x]))
  for (const r of ecom) { const m: any = byFile.get(r.file); for (const [arm, v] of Object.entries(m.arms) as any) add(sys, arm, r, cleanDictation(v.text)) }
}
if (existsSync(`${OUTDIR}/browser.json`)) {
  const B = JSON.parse(readFileSync(`${OUTDIR}/browser.json`, 'utf8'))
  for (const [size, M] of Object.entries(B.models) as any) { const byFile = new Map(M.results.map((x: any) => [x.file, x])); for (const r of ecom) { const m: any = byFile.get(r.file); for (const [arm, v] of Object.entries(m.arms) as any) add(`browser-moonshine-${size}`, arm, r, cleanDictation(v.text)) } }
}
const out: any = {}
for (const [sys, arms] of Object.entries(systems)) for (const [arm, rows] of Object.entries(arms)) {
  const s = summarise(rows); const end = rows.filter(x => /[.?!]$/.test(x.hypothesis.trim())).length
  const byVoice = Object.fromEntries(['luna', 'orion'].map(v => [v, summarise(rows.filter(x => x.voice === v)).all]))
  out[`${sys}|${arm}`] = { summary: s, sentenceEnd: end, n: rows.length, byVoice, misses: rows.filter(x => x.entities.some((e: any) => !e.ok)).map(x => ({ id: x.id, got: x.hypothesis, want: x.reference })) }
  console.log(`${(sys + ' ' + arm).padEnd(34)} entities ${(s.all.entityExact * 100).toFixed(1)}% of ${s.all.entities}  WER ${(s.all.wer * 100).toFixed(1)}%  end-punct ${end}/${rows.length}`)
}
writeFileSync(`${OUTDIR}/ecom-scores.json`, JSON.stringify(out, null, 1))
