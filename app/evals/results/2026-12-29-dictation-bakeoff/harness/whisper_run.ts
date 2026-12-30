// Bake-off harness, part 1: makes the 50-phrase clips in two Aura 2 voices (saved as the route's 16 kHz WAV), converts the
// real-speech clips to the same WAV, and times Whisper large v3 turbo through the route's own transcribeClip on every clip.
// Workers AI calls go to a local `wrangler dev --remote` proxy (wrangler's own sign-in). Arms on the e-commerce set: `route`
// (what the app sends) and `prompt` (the product names as initial_prompt, built by ab.ts); real speech gets `route` only.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const [APP, CLIPS, OUT] = process.argv.slice(2) as [string, string, string]
const PROXY = 'http://127.0.0.1:8799'
const { DICTATION_SAMPLE_RATE, encodeWav, readWav } = await import(`${APP}/shared/dictation/wav.ts`)
const { transcribeClip } = await import(`${APP}/server/dictation/transcribe.ts`)
const { PHRASES } = await import(`${APP}/evals/dictation/dataset.ts`)
const { buildProductPrompt, productNames } = await import(`${APP}/evals/dictation/ab.ts`)
const PROMPT = buildProductPrompt(productNames(PHRASES)).prompt
const VOICES = ['luna', 'orion']
async function call(model: string, input: unknown) {
  const r = await fetch(PROXY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input }), signal: AbortSignal.timeout(120_000) })
  const body = new Uint8Array(await r.arrayBuffer())
  if (!r.ok) throw new Error(`${model} ${r.status}: ${new TextDecoder().decode(body).slice(0, 300)}`)
  return { type: r.headers.get('Content-Type') ?? '', body }
}
async function speak(text: string, speaker: string): Promise<Uint8Array> {
  const r = await call('@cf/deepgram/aura-2-en', { text, speaker, encoding: 'mp3' })
  if (r.type.startsWith('audio/')) return r.body
  const j = JSON.parse(new TextDecoder().decode(r.body)); const a = typeof j.result === 'string' ? j.result : j.result?.audio
  if (!a) throw new Error('aura-2-en answered no audio'); return Uint8Array.from(Buffer.from(a, 'base64'))
}
function toRouteWav(inputPath: string): Uint8Array {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', inputPath, '-ar', String(DICTATION_SAMPLE_RATE), '-ac', '1', '-f', 's16le', '-'], { maxBuffer: 1 << 27 })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString().slice(0, 300)}`)
  const pcm = r.stdout as Buffer; const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const samples = new Float32Array(Math.floor(pcm.byteLength / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000
  const wav = encodeWav(samples); const check = readWav(wav); if (!check.ok) throw new Error(`bad clip: ${check.reason}`)
  return wav
}
const ai = { async run(model: string, input: unknown) { const r = await call(model, input); return JSON.parse(new TextDecoder().decode(r.body)).result } }
async function whisper(wav: Uint8Array, prompt?: string) {
  const t = performance.now(); const r = await transcribeClip(ai, wav, prompt ? { initialPrompt: prompt } : {})
  return { text: r.text, ms: Math.round(performance.now() - t), seconds: r.seconds }
}
const rows: any[] = []
// Warm the proxy and the model once so the first timed call doesn't pay the cold start.
const firstWav = join(CLIPS, 'aura', `luna-${PHRASES[0].id}.wav`)
let i = 0
for (const voice of VOICES) for (const p of PHRASES) {
  const file = join(CLIPS, 'aura', `${voice}-${p.id}.wav`)
  if (!existsSync(file)) { const mp3 = await speak(p.speak, voice); const tmp = file.replace(/\.wav$/, '.mp3'); writeFileSync(tmp, mp3); writeFileSync(file, toRouteWav(tmp)); spawnSync('rm', [tmp]) }
  const wav = new Uint8Array(readFileSync(file))
  if (i === 0) await whisper(wav)
  const order = i++ % 2 === 0 ? ['route', 'prompt'] : ['prompt', 'route']
  const res: any = {}
  for (const arm of order) { try { res[arm] = await whisper(wav, arm === 'prompt' ? PROMPT : undefined) } catch (e) { res[arm] = { error: (e as Error).message } } }
  rows.push({ set: 'ecommerce', voice, id: p.id, kind: p.kind, file: `aura/${voice}-${p.id}.wav`, reference: p.reference, entities: p.entities, whisper: res })
  console.log(`${voice} ${p.id} ${res.route?.ms}ms "${res.route?.text ?? res.route?.error}"`)
}
const manifest = JSON.parse(readFileSync(join(CLIPS, 'real', 'manifest.json'), 'utf8'))
for (const m of manifest) {
  const file = join(CLIPS, 'real', m.file); const routeFile = join(CLIPS, 'real', `route-${m.file}`)
  if (!existsSync(routeFile)) writeFileSync(routeFile, toRouteWav(file))
  const wav = new Uint8Array(readFileSync(routeFile))
  let route: any; try { route = await whisper(wav) } catch (e) { route = { error: (e as Error).message } }
  rows.push({ set: m.set, id: m.id, file: `real/route-${m.file}`, seconds: m.seconds, reference: m.reference, whisper: { route } })
  console.log(`${m.set} ${m.row} ${route.ms}ms "${(route.text ?? route.error).slice(0, 80)}"`)
}
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), model: '@cf/openai/whisper-large-v3-turbo', tts: '@cf/deepgram/aura-2-en', voices: VOICES, prompt: PROMPT, rows }, null, 1) + '\n')
console.log('done', rows.length)
