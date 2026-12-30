// Runs the app's own transcribe() with a clock round each part of the model: the picture (mel), the encoder, the bridge and
// every decoder step. The same worker writes the texts for the accuracy scores.
import * as clean from '@code/shared/dictation/clean.ts'
import { DICTATION_MODEL_FILES, modelFilePath } from '@code/shared/dictation/model.ts'
import { readTables } from '@code/src/dictation/features.ts'
import * as pauses from '@code/src/dictation/pauses.ts'
import { readTokenizer } from '@code/src/dictation/tokens.ts'
import { transcribe } from '@code/src/dictation/transcribe.ts'
import { unpack } from '@code/src/dictation/unpack.ts'
import { byPauses, inPieces, joined, RATE } from './sound.js'

/** Not there in the code before this change. */
const [now] = Object.values(import.meta.glob('@code/src/dictation/pieces.ts', { eager: true }))

const get = async name => {
  const answer = await fetch(modelFilePath(name))
  if (!answer.ok) throw new Error(`${name}: ${answer.status}`)
  return answer
}

export function serve(ort, wasmPaths, encoderOn) {
  let clock = null
  const timed = (part, session) => ({
    async run(feeds) {
      const from = performance.now()
      if (part === 'encoder') clock.mel = from - clock.from
      const out = await session.run(feeds)
      clock[part].push(performance.now() - from)
      return out
    },
  })
  const load = async threads => {
    ort.env.wasm.wasmPaths = wasmPaths
    ort.env.wasm.numThreads = threads
    const session = async (name, provider) => {
      const data = await unpack((await get(`${name}.bin`)).body, DICTATION_MODEL_FILES[`${name}.bin`].unpacked)
      const graph = new Uint8Array(await (await get(`${name}.onnx`)).arrayBuffer())
      return timed(name, await ort.InferenceSession.create(graph, { executionProviders: [provider], externalData: [{ path: 'model.onnx.data', data }] }))
    }
    return {
      encoder: await session('encoder', encoderOn), bridge: await session('bridge', 'wasm'), decoder: await session('decoder', 'wasm'),
      tensor: (type, data, dims) => new ort.Tensor(type, data, dims),
      tables: readTables(await (await get('frontend.f32')).arrayBuffer()),
      text: readTokenizer(await (await get('tokenizer.json')).json()),
    }
  }
  const run = async (model, audio) => {
    clock = { from: performance.now(), mel: 0, encoder: [], bridge: [], decoder: [] }
    const text = await transcribe(model, audio)
    const ms = performance.now() - clock.from
    const [first, ...rest] = clock.decoder
    return {
      seconds: audio.length / RATE, ms, mel: clock.mel, encoder: clock.encoder[0], bridge: clock.bridge[0], decoder: clock.decoder.reduce((a, b) => a + b, 0),
      firstStep: first, steps: rest.length, perStep: rest.reduce((a, b) => a + b, 0) / Math.max(1, rest.length), text,
    }
  }
  self.onmessage = async ({ data: job }) => {
    try {
      const from = performance.now()
      const model = await load(job.threads)
      const out = { loadMs: performance.now() - from, isolated: self.crossOriginIsolated }
      if (job.stages) {
        // One second of a quiet hum, as a warm-up would run it.
        out.dummy = await run(model, Float32Array.from({ length: RATE }, (_, i) => Math.sin(i / 20) / 50))
        out.stages = []
        for (let round = 0; round < job.rounds; round++) {
          for (const clip of job.stages) out.stages.push({ clip: clip.name, round, ...await run(model, await joined(clip.files, clip.gap, clip.seconds)) })
        }
      }
      if (job.texts) {
        out.texts = []
        // The sides hear many of the same stretches, so each is written once.
        const known = job.known
        for (const clip of job.texts) {
          const audio = await joined(clip.files, clip.gap)
          const row = { name: clip.name, whole: Boolean(clip.whole), seconds: audio.length / RATE }
          try {
            const write = async (from, to) => (known[[...clip.files, from, to].join('|')] ??= (await run(model, audio.slice(from, to))).text)
            const { texts, clips } = clip.whole ? { texts: [await write(0, audio.length)], clips: [] }
              : now ? await inPieces(audio, now.makePieces, write) : await byPauses(audio, pauses['makePauses'], pauses.SILENCE, write)
            row.texts = texts
            row.clips = clips
            row.text = clean['joinPieces'] ? clean['joinPieces'](texts) : texts.filter(t => t !== '').join(' ')
            row.clean = clean.cleanDictation(row.text)
          } catch (e) { row.error = String(e) }
          out.texts.push(row)
        }
        out.known = known
      }
      postMessage({ out })
    } catch (e) { postMessage({ failed: String(e?.stack ?? e) }) }
  }
}
