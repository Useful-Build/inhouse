// The dictation accuracy eval. It makes a clip of each phrase with a Workers AI text-to-speech model, sends the clip through
// the same transcription call the route uses (server/dictation/transcribe.ts: Whisper plus the clean-up), and reports
// exact match on the entities (order numbers, SKUs, product names, money) and word error rate.
//
// Runs later, by hand, with Cloudflare credentials passed as environment variables (never read from a file here):
//   CLOUDFLARE_ACCOUNT_ID=<account> CLOUDFLARE_API_TOKEN=<token with Workers AI Read> node evals/dictation/run.ts [--limit 5] [--out results.json] [--dry] [--ab]
// `--ab` sends every clip twice, as the route does today ("route") and with the product names as `initial_prompt`
// ("prompt"), times each call, and ends with the pass bar of ab.ts.
// Needs Node 24 (it runs TypeScript directly) and `ffmpeg` on the PATH (the voice answers MP3; the route takes 16 kHz mono WAV).
// Cost: text to speech is a fraction of a cent for the set; Whisper is $0.0005 per audio minute, so the 50 clips (about
// 4 seconds each) are about a fifth of a cent (twice that with --ab). `--dry` prints the plan and the estimate and calls nothing.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DICTATION_SAMPLE_RATE, encodeWav, readWav } from '../../shared/dictation/wav.ts'
import { DICTATION_MODEL, transcribeClip } from '../../server/dictation/transcribe.ts'
import type { TranscribeAi } from '../../server/dictation/transcribe.ts'
import { buildProductPrompt, estimateTokens, judge, latencySummary, productNames, PROMPT_TOKEN_CAP } from './ab.ts'
import type { ArmRow } from './ab.ts'
import { PHRASES } from './dataset.ts'
import { hasEntity, summarise, wer } from './score.ts'

// The first voice, @cf/myshell-ai/melotts, was retired on 2026-11-20 (Workers AI error 5028); Aura 2 replaced it.
const TTS_MODEL = '@cf/deepgram/aura-2-en'
const WHISPER_PER_MINUTE_USD = 0.0005

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const value = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1] }
const limit = Number(value('--limit') ?? PHRASES.length)
const phrases = PHRASES.slice(0, limit)

const ab = flag('--ab')
// The names come from the whole set, not the --limit slice, so a small try sends the prompt a full run would.
const built = buildProductPrompt(productNames(PHRASES))
const ARMS = ab ? (['route', 'prompt'] as const) : (['route'] as const)
type Arm = 'route' | 'prompt'

if (flag('--dry')) {
  console.log(`${phrases.length} phrases, TTS ${TTS_MODEL}, transcription ${DICTATION_MODEL}${ab ? ', A/B: route vs prompt' : ''}. Estimated Whisper cost: about $${(phrases.length * ARMS.length * (4 / 60) * WHISPER_PER_MINUTE_USD).toFixed(4)}.`)
  for (const p of phrases.slice(0, 5)) console.log(`  ${p.id}: say "${p.speak}" expect "${p.reference}"`)
  if (ab) {
    console.log(`\nprompt arm initial_prompt (${built.used.length} names, about ${estimateTokens(built.prompt)} of ${PROMPT_TOKEN_CAP} tokens, ${built.dropped.length} dropped):\n  ${built.prompt}`)
    console.log("\nPass bar (ab.ts): the prompt arm's p50 and p95 latency within noise of the route arm's, and its product-name entity accuracy up.")
  }
  process.exit(0)
}

const account = process.env.CLOUDFLARE_ACCOUNT_ID
const token = process.env.CLOUDFLARE_API_TOKEN
if (!account || !token) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the environment (a token that can run Workers AI).')
if (spawnSync('ffmpeg', ['-version']).status !== 0) throw new Error('ffmpeg is not on the PATH. Install it (the text-to-speech voice answers MP3).')

/** Workers AI over REST: the answer's bytes and type, or a thrown error with the status and Cloudflare's own message. */
async function call(model: string, input: unknown): Promise<{ type: string; body: Uint8Array }> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(120_000),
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

const rows: Record<Arm, ArmRow[]> = { route: [], prompt: [] }
let audioSeconds = 0
for (const [n, p] of phrases.entries()) {
  let wav: Uint8Array | undefined
  try { wav = toRouteWav(await speak(p.speak)) } catch (e) { console.error(`${p.id} voice failed: ${e instanceof Error ? e.message : String(e)}`) }
  // The arms swap order on every other phrase, so neither one always goes first (and warms the model for the other).
  for (const arm of n % 2 === 0 ? ARMS : [...ARMS].reverse()) {
    let text = ''
    let ms: number | null = null
    if (wav) {
      try {
        const started = performance.now()
        const r = await transcribeClip(ai, wav, arm === 'prompt' ? { initialPrompt: built.prompt } : {})
        ms = Math.round(performance.now() - started)
        text = r.text
        if (arm === 'route') audioSeconds += r.seconds ?? (wav.length - 44) / (DICTATION_SAMPLE_RATE * 2)
      } catch (e) {
        console.error(`${p.id} ${arm} failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    // A failed phrase counts as heard nothing (WER 1, no entity), so a flaky run can't look better than it was.
    rows[arm].push({ id: p.id, kind: p.kind, reference: p.reference, hypothesis: text, wer: ms === null ? 1 : wer(p.reference, text), entities: p.entities.map(entity => ({ entity, ok: ms !== null && hasEntity(text, entity) })), ms })
    const last = rows[arm].at(-1)!
    console.log(`${last.entities.every(e => e.ok) ? 'ok  ' : 'MISS'} ${p.id.padEnd(10)} ${ab ? `${arm.padEnd(6)} ` : ''}WER ${last.wer.toFixed(2)}${last.ms === null ? '' : `  ${last.ms} ms`}  "${last.hypothesis}"`)
  }
}

const results = ARMS.map(arm => ({ arm, summary: summarise(rows[arm]), latency: latencySummary(rows[arm]), rows: rows[arm] }))
for (const { arm, summary, latency } of results) {
  console.log(`\n${ab ? `${arm}: ` : ''}By kind (entity exact match, word error rate):`)
  for (const [kind, s] of Object.entries(summary.byKind)) console.log(`  ${kind.padEnd(8)} ${(s.entityExact * 100).toFixed(0).padStart(3)}% of ${s.entities} entities, WER ${s.wer.toFixed(3)}`)
  console.log(`All: ${(summary.all.entityExact * 100).toFixed(1)}% of ${summary.all.entities} entities exact, WER ${summary.all.wer.toFixed(3)} over ${summary.all.phrases} phrases.`)
  console.log(`Latency: p50 ${latency.p50 ?? 'n/a'} ms, p95 ${latency.p95 ?? 'n/a'} ms over ${latency.n} calls (${latency.failed} failed).`)
}
const verdict = ab ? judge(rows.route, rows.prompt) : undefined
if (verdict) console.log(`\nPass bar: p50 and p95 within noise, product-name entity accuracy up.\n${verdict.reasons.map(r => `  ${r}`).join('\n')}\n${verdict.pass ? 'PASS' : 'FAIL'}`)
console.log(`Whisper audio ${(audioSeconds / 60).toFixed(2)} minutes${ab ? ' per arm' : ''}, about $${((audioSeconds / 60) * WHISPER_PER_MINUTE_USD * ARMS.length).toFixed(4)}.`)
const out = value('--out')
if (out) {
  const meta = { model: DICTATION_MODEL, tts: TTS_MODEL, at: new Date().toISOString() }
  const body = ab ? { ...meta, prompt: built, verdict, arms: Object.fromEntries(results.map(({ arm, ...rest }) => [arm, rest])) } : { ...meta, summary: results[0]!.summary, latency: results[0]!.latency, rows: rows.route }
  writeFileSync(out, `${JSON.stringify(body, null, 2)}\n`)
}
