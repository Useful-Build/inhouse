// app/evals/dictation/run.ts with its Workers AI calls sent to a local `wrangler dev --remote` proxy (wrangler's own
// sign-in) instead of REST with a token. Same voice, same ffmpeg step to the route's WAV, same transcribeClip and scoring.
// Two arms: as the route sends it ("route"), and with a punctuated initial_prompt ("prompt").
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const APP = process.argv[2]!, OUT = process.argv[3]!, LIMIT = Number(process.argv[4] ?? 50), PROXY = 'http://127.0.0.1:8799'
const { DICTATION_SAMPLE_RATE, encodeWav, readWav } = await import(`${APP}/shared/dictation/wav.ts`)
const { DICTATION_MODEL, transcribeClip } = await import(`${APP}/server/dictation/transcribe.ts`)
const { PHRASES } = await import(`${APP}/evals/dictation/dataset.ts`)
const { hasEntity, summarise, wer } = await import(`${APP}/evals/dictation/score.ts`)
const PROMPT = "Hello. Can you check this for me, please? Thanks, that's great."
async function call(model: string, input: unknown) {
  const r = await fetch(PROXY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input }) })
  const body = new Uint8Array(await r.arrayBuffer())
  if (!r.ok) throw new Error(`${model} ${r.status}: ${new TextDecoder().decode(body).slice(0, 300)}`)
  return { type: r.headers.get('Content-Type') ?? '', body }
}
async function speak(text: string): Promise<Uint8Array> {
  const r = await call('@cf/deepgram/aura-2-en', { text, encoding: 'mp3' })
  if (r.type.startsWith('audio/')) return r.body
  const j = JSON.parse(new TextDecoder().decode(r.body)); const a = typeof j.result === 'string' ? j.result : j.result?.audio
  if (!a) throw new Error('aura-2-en answered no audio'); return Uint8Array.from(Buffer.from(a, 'base64'))
}
function toRouteWav(mp3: Uint8Array): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-eval-')); const input = join(dir, 'in.mp3'); const output = join(dir, 'out.pcm')
  writeFileSync(input, mp3)
  try {
    const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', input, '-ar', String(DICTATION_SAMPLE_RATE), '-ac', '1', '-f', 's16le', output])
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString().slice(0, 300)}`)
    const pcm = readFileSync(output); const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const samples = new Float32Array(Math.floor(pcm.byteLength / 2))
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000
    const wav = encodeWav(samples); const check = readWav(wav); if (!check.ok) throw new Error(`bad clip: ${check.reason}`)
    return wav
  } finally { for (const f of [input, output]) { try { unlinkSync(f) } catch {} } rmdirSync(dir) }
}
const ai = { async run(model: string, input: unknown) { const r = await call(model, input); return JSON.parse(new TextDecoder().decode(r.body)).result } }
const arms: Record<string, any[]> = { route: [], prompt: [] }
let seconds = 0
for (const p of PHRASES.slice(0, LIMIT)) {
  let wav: Uint8Array | undefined
  try { wav = toRouteWav(await speak(p.speak)) } catch (e) { console.error(`${p.id} voice failed: ${(e as Error).message}`) }
  for (const arm of ['route', 'prompt'] as const) {
    let text = ''
    try { if (wav) { const r = await transcribeClip(ai, wav, arm === 'prompt' ? { initialPrompt: PROMPT } : {}); text = r.text; if (arm === 'route') seconds += r.seconds ?? 0 } }
    catch (e) { console.error(`${p.id} ${arm} failed: ${(e as Error).message}`) }
    arms[arm]!.push({ id: p.id, kind: p.kind, reference: p.reference, hypothesis: text, wer: text ? wer(p.reference, text) : 1, entities: p.entities.map((entity: string) => ({ entity, ok: !!text && hasEntity(text, entity) })) })
  }
  const a = arms.route!.at(-1), b = arms.prompt!.at(-1)
  console.log(`${p.id.padEnd(10)} route ${a.entities.every((e: any) => e.ok) ? 'ok  ' : 'MISS'} "${a.hypothesis}" | prompt ${b.entities.every((e: any) => e.ok) ? 'ok  ' : 'MISS'} "${b.hypothesis}"`)
}
const result: any = { model: DICTATION_MODEL, tts: '@cf/deepgram/aura-2-en', at: new Date().toISOString(), prompt: PROMPT, audioMinutes: seconds / 60, arms: {} }
for (const [arm, rows] of Object.entries(arms)) {
  const s = summarise(rows); const punct = rows.filter(r => /[.,?!]/.test(r.hypothesis)).length
  result.arms[arm] = { summary: s, withPunctuation: punct, rows }
  console.log(`\n${arm}: ${(s.all.entityExact * 100).toFixed(1)}% of ${s.all.entities} entities exact, WER ${s.all.wer.toFixed(3)}, punctuation in ${punct}/${rows.length}`)
  for (const [k, v] of Object.entries(s.byKind) as any) console.log(`  ${k.padEnd(8)} ${(v.entityExact * 100).toFixed(0).padStart(3)}% of ${v.entities}, WER ${v.wer.toFixed(3)}`)
}
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n')
