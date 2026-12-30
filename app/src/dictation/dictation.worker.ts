// Dictation's worker: it keeps the model's files, loads the model and turns clips into text, so none of that ever holds
// up typing or the voice trace. The sound arrives here from the page and goes nowhere else.
import * as ort from 'onnxruntime-web/wasm'
import glue from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { DICTATION_MODEL_BYTES, DICTATION_MODEL_FILES, DICTATION_MODEL_VERSION, modelFilePath, type ModelFileName } from '../../shared/dictation/model.ts'
import { readTables } from './features.ts'
import { bytesHere, download, DownloadStopped, filesReady, type Folder } from './model-files.ts'
import { openFolder, removeVersions } from './opfs.ts'
import { modelThreads } from './threads.ts'
import { readTokenizer } from './tokens.ts'
import { transcribe, type OrtSession, type SpeechModel } from './transcribe.ts'
import { unpack } from './unpack.ts'

export type ToWorker =
  | { type: 'check' }
  | { type: 'download' }
  /** Stops a download and keeps what arrived (the connection was lost). */
  | { type: 'pause' }
  /** Stops a download and deletes what arrived. */
  | { type: 'remove' }
  /** Deletes the model, set up or not. Answered with `checked`: what is here after it. */
  | { type: 'erase' }
  | { type: 'load' }
  | { type: 'transcribe'; id: number; audio: Float32Array<ArrayBuffer> }
  /** Nobody needs that text any more. It isn't answered, unless it was on its way already. */
  | { type: 'cancel'; id: number }

export type FromWorker =
  | { type: 'checked'; ready: boolean; bytes: number }
  | { type: 'check-failed'; error: string }
  | { type: 'bytes'; bytes: number }
  | { type: 'downloaded' }
  | { type: 'stopped'; reason: 'space' | 'server' | 'paused' | 'removed' }
  | { type: 'loaded' }
  | { type: 'load-failed'; error: string }
  | { type: 'text'; id: number; text: string }
  | { type: 'text-failed'; id: number; error: string }

const say = (message: FromWorker) => postMessage(message)
const LOCK = 'inhouse-dictation-model'

let going: AbortController | null = null

/** Deletes what's here, unless another tab is downloading into it. */
async function drop(): Promise<void> {
  try {
    await navigator.locks.request(LOCK, { ifAvailable: true }, async lock => { if (lock) await removeVersions(null) })
  } catch (e) {
    console.error(e) // The files stay, and the next setup carries on from them.
  }
  say({ type: 'stopped', reason: 'removed' })
}

/** Says what's on this computer. */
async function check(): Promise<void> {
  try {
    const folder = await openFolder(DICTATION_MODEL_VERSION)
    say({ type: 'checked', ready: await filesReady(DICTATION_MODEL_FILES, folder), bytes: await bytesHere(DICTATION_MODEL_FILES, folder) })
  } catch (e) {
    say({ type: 'check-failed', error: String(e) })
  }
}

/** Deletes the model whatever version it is, then says what's left: nothing, unless another tab holds it. */
async function erase(): Promise<void> {
  try {
    await navigator.locks.request(LOCK, { ifAvailable: true }, async lock => { if (lock) await removeVersions(null) })
  } catch (e) {
    console.error(e)
  }
  return check()
}

async function bring(): Promise<void> {
  if (going) return
  const controller = new AbortController()
  going = controller
  try {
    const folder = await openFolder(DICTATION_MODEL_VERSION)
    // One tab downloads. Another one waits here, then finds the files in place.
    await navigator.locks.request(LOCK, { signal: controller.signal }, async () => {
      const { quota, usage } = await navigator.storage.estimate()
      const missing = DICTATION_MODEL_BYTES - await bytesHere(DICTATION_MODEL_FILES, folder)
      if (quota !== undefined && usage !== undefined && quota - usage < missing) throw new DownloadStopped('space')
      await download({
        files: DICTATION_MODEL_FILES, folder, fetch: (...a) => fetch(...a), signal: controller.signal,
        pathOf: name => modelFilePath(name as ModelFileName), onBytes: bytes => say({ type: 'bytes', bytes }),
      })
      await removeVersions(DICTATION_MODEL_VERSION)
    })
    say({ type: 'downloaded' })
  } catch (e) {
    if (controller.signal.aborted) {
      if (controller.signal.reason === 'remove') await drop()
      else say({ type: 'stopped', reason: 'paused' })
    } else if (e instanceof DownloadStopped) say({ type: 'stopped', reason: e.reason })
    // fetch rejects with a TypeError when the connection is lost. The page carries on once it's back.
    else if (e instanceof TypeError && !navigator.onLine) say({ type: 'stopped', reason: 'paused' })
    else { console.error(e); say({ type: 'stopped', reason: 'server' }) }
  } finally {
    going = null
  }
}

async function session(folder: Folder, name: 'encoder' | 'bridge' | 'decoder'): Promise<OrtSession> {
  const weights = await unpack((await folder.read(`${name}.bin`)).stream(), DICTATION_MODEL_FILES[`${name}.bin`].unpacked)
  const graph = new Uint8Array(await (await folder.read(`${name}.onnx`)).arrayBuffer())
  // The graph names its weights file itself.
  return ort.InferenceSession.create(graph, { executionProviders: ['wasm'], externalData: [{ path: 'model.onnx.data', data: weights }] }) as Promise<OrtSession>
}

async function load(): Promise<SpeechModel> {
  ort.env.wasm.wasmPaths = { mjs: glue, wasm }
  ort.env.wasm.numThreads = modelThreads()
  const folder = await openFolder(DICTATION_MODEL_VERSION)
  // One at a time: each holds its unpacked weights twice while it loads.
  const encoder = await session(folder, 'encoder')
  const bridge = await session(folder, 'bridge')
  const decoder = await session(folder, 'decoder')
  return {
    encoder, bridge, decoder,
    tensor: (type, data, dims) => new ort.Tensor(type, data, dims),
    tables: readTables(await (await folder.read('frontend.f32')).arrayBuffer()),
    text: readTokenizer(JSON.parse(await (await folder.read('tokenizer.json')).text())),
  }
}

let model: Promise<SpeechModel> | null = null
/** The clips in the order they were said: the model does one at a time. */
let queue: Promise<void> = Promise.resolve()
/** The clips somebody still waits for. */
const waiting = new Set<number>()

const { port1, port2 } = new MessageChannel()
/** Lets the messages that arrived since be heard. The model's own steps never do: they only wait for each other. */
const listen = () => new Promise<void>(resolve => { port1.onmessage = () => resolve(); port2.postMessage(null) })

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  switch (data.type) {
    case 'check': return check()
    case 'erase': return erase()
    case 'download': return bring()
    case 'pause': going?.abort('pause'); return
    case 'remove':
      if (going) { going.abort('remove'); return }
      return drop()
    case 'load':
      try {
        await (model ??= load())
        say({ type: 'loaded' })
      } catch (e) {
        model = null
        say({ type: 'load-failed', error: String(e) })
      }
      return
    case 'cancel': waiting.delete(data.id); return
    case 'transcribe':
      waiting.add(data.id)
      queue = queue.then(async () => {
        try {
          if (!model) throw new Error('The dictation model is not loaded.')
          const text = await transcribe(await model, data.audio, async () => { await listen(); return waiting.has(data.id) })
          if (text !== null) say({ type: 'text', id: data.id, text })
        } catch (e) {
          say({ type: 'text-failed', id: data.id, error: String(e) })
        } finally {
          waiting.delete(data.id)
        }
      })
  }
}
