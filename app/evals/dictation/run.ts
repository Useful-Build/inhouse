// The dictation accuracy eval. It makes a clip of each phrase with a Workers AI text-to-speech model, sends the clip through
// the same transcription call the route uses (server/dictation/transcribe.ts: Whisper plus the clean-up), and reports
// exact match on the entities (order numbers, SKUs, product names, money) and word error rate.
//
// Runs later, by hand, with Cloudflare credentials passed as environment variables (never read from a file here):
//   CLOUDFLARE_ACCOUNT_ID=<account> CLOUDFLARE_API_TOKEN=<token with Workers AI Read> node evals/dictation/run.ts [--limit 5] [--out results.json] [--dry]
// Needs Node 24 (it runs TypeScript directly) and `ffmpeg` on the PATH (the voice answers MP3; the route takes 16 kHz mono WAV).
// Cost: text to speech is a fraction of a cent for the set; Whisper is $0.0005 per audio minute, so the 50 clips (about
// 4 seconds each) are about a fifth of a cent. `--dry` prints the plan and the estimate and calls nothing.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DICTATION_SAMPLE_RATE, encodeWav, readWav } from '../../shared/dictation/wav.ts'
import { DICTATION_MODEL, transcribeClip } from '../../server/dictation/transcribe.ts'
import type { TranscribeAi } from '../../server/dictation/transcribe.ts'
import { PHRASES } from './dataset.ts'
import { hasEntity, summarise, wer } from './score.ts'
import type { Scored } from './score.ts'

// The first voice, @cf/myshell-ai/melotts, was retired on 2026-11-20 (Workers AI error 5028); Aura 2 replaced it.
const TTS_MODEL = '@cf/deepgram/aura-2-en'
const WHISPER_PER_MINUTE_USD = 0.0005

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const value = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1] }
const limit = Number(value('--limit') ?? PHRASES.length)
const phrases = PHRASES.slice(0, limit)

if (flag('--dry')) {
  console.log(`${phrases.length} phrases, TTS ${TTS_MODEL}, transcription ${DICTATION_MODEL}. Estimated Whisper cost: about $${(phrases.length * (4 / 60) * WHISPER_PER_MINUTE_USD).toFixed(4)}.`)
  for (const p of phrases.slice(0, 5)) console.log(`  ${p.id}: say "${p.speak}" expect "${p.reference}"`)
  process.exit(0)
}

const account = process.env.CLOUDFLARE_ACCOUNT_ID
const token = process.env.CLOUDFLARE_API_TOKEN
if (!account || !token) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the environment (a token that can run Workers AI).')
if (spawnSync('ffmpeg', ['-version']).status !== 0) throw new Error('ffmpeg is not on the PATH. Install it (the text-to-speech voice answers MP3).')

/** Workers AI over REST: the answer's bytes and type, or a thrown error with the status and Cloudflare's own message. */
async function call(model: string, input: unknown): Promise<{ type: string; body: Uint8Array }> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  const body = new Uint8Array(await res.arrayBuffer())
  if (!res.ok) throw new Error(`${model} answered ${res.status}: ${new TextDecoder().decode(body).slice(0, 300)}`)
  return { type: res.headers.get('Content-Type') ?? '', body }
}

/** Text to speech: the MP3 bytes (the model answers JSON with base64 audio, or the audio itself). */
async function speak(text: string): Promise<Uint8Array> {
  const r = await call(TTS_MODEL, { text, encoding: 'mp3' })
  if (r.type.startsWith('audio/')) return r.body
  const json = JSON.parse(new TextDecoder().decode(r.body)) as { result?: { audio?: string } | string }
  const audio = typeof json.result === 'string' ? json.result : json.result?.audio
  if (!audio) throw new Error(`${TTS_MODEL} answered no audio`)
  return Uint8Array.from(Buffer.from(audio, 'base64'))
}

/** MP3 to the route's format: decoded to 16 kHz mono 16-bit samples by ffmpeg, then written by the shared encoder, so the header is exactly what the browser sends. */
function toRouteWav(mp3: Uint8Array): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'dictation-eval-'))
  const input = join(dir, 'in.mp3')
  const output = join(dir, 'out.pcm')
  writeFileSync(input, mp3)
  try {
    const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', input, '-ar', String(DICTATION_SAMPLE_RATE), '-ac', '1', '-f', 's16le', output])
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString().slice(0, 300)}`)
    const pcm = readFileSync(output)
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    const samples = new Float32Array(Math.floor(pcm.byteLength / 2))
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000
    const wav = encodeWav(samples)
    const check = readWav(wav)
    if (!check.ok) throw new Error(`the clip is not a valid dictation clip: ${check.reason}`)
    return wav
  } finally {
    // Only the two files this call made, then their folder (which is empty by then).
    for (const f of [input, output]) { try { unlinkSync(f) } catch { /* never written */ } }
    rmdirSync(dir)
  }
}

/** The binding's `run`, over REST (the route's own call, `transcribeClip`, takes this in place of `env.AI`). */
const ai: TranscribeAi = {
  async run(model, input) {
    const r = await call(model, input)
    return (JSON.parse(new TextDecoder().decode(r.body)) as { result: unknown }).result
  },
}

const rows: Scored[] = []
let audioSeconds = 0
for (const p of phrases) {
  try {
    const wav = toRouteWav(await speak(p.speak))
    const { text, seconds } = await transcribeClip(ai, wav)
    audioSeconds += seconds ?? (wav.length - 44) / (DICTATION_SAMPLE_RATE * 2)
    rows.push({ id: p.id, kind: p.kind, reference: p.reference, hypothesis: text, wer: wer(p.reference, text), entities: p.entities.map(entity => ({ entity, ok: hasEntity(text, entity) })) })
  } catch (e) {
    // A failed phrase counts as heard nothing (WER 1, no entity), so a flaky run can't look better than it was.
    console.error(`${p.id} failed: ${e instanceof Error ? e.message : String(e)}`)
    rows.push({ id: p.id, kind: p.kind, reference: p.reference, hypothesis: '', wer: 1, entities: p.entities.map(entity => ({ entity, ok: false })) })
  }
  const last = rows[rows.length - 1]!
  console.log(`${last.entities.every(e => e.ok) ? 'ok  ' : 'MISS'} ${p.id.padEnd(10)} WER ${last.wer.toFixed(2)}  "${last.hypothesis}"`)
}

const summary = summarise(rows)
console.log('\nBy kind (entity exact match, word error rate):')
for (const [kind, s] of Object.entries(summary.byKind)) console.log(`  ${kind.padEnd(8)} ${(s.entityExact * 100).toFixed(0).padStart(3)}% of ${s.entities} entities, WER ${s.wer.toFixed(3)}`)
console.log(`All: ${(summary.all.entityExact * 100).toFixed(1)}% of ${summary.all.entities} entities exact, WER ${summary.all.wer.toFixed(3)} over ${summary.all.phrases} phrases.`)
console.log(`Whisper audio ${(audioSeconds / 60).toFixed(2)} minutes, about $${((audioSeconds / 60) * WHISPER_PER_MINUTE_USD).toFixed(4)}.`)
const out = value('--out')
if (out) writeFileSync(out, `${JSON.stringify({ model: DICTATION_MODEL, tts: TTS_MODEL, at: new Date().toISOString(), summary, rows }, null, 2)}\n`)
