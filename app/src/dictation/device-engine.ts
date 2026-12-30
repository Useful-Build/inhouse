// The product's engine: the speech model in a worker on this computer. One for the whole page, so a download outlives the
// composer that started it. The sound goes from the microphone to the worker and nowhere else.
import { cleanDictation, joinPieces } from '../../shared/dictation/clean'
import { DICTATION_MODEL_BYTES } from '../../shared/dictation/model'
import { capture, RATE } from './capture'
import type { FromWorker, ToWorker } from './dictation.worker'
import type { DictationEngine, Listening, ModelState, ModelStatus } from './engine'
import type { Clip } from './pieces'
import { finishTimeout, timeLeft } from './rules'
import { modelThreads } from './threads'

/** The part of a Worker this uses (a fake one in the tests). */
export interface WorkerLike {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
  postMessage(message: ToWorker, transfer?: Transferable[]): void
  terminate(): void
}

export interface DeviceEngineDeps {
  startWorker: () => WorkerLike
  capture: typeof capture
  now: () => number
}

const DEPS: DeviceEngineDeps = {
  startWorker: () => new Worker(new URL('./dictation.worker.ts', import.meta.url), { type: 'module', name: 'dictation' }),
  capture,
  now: () => performance.now(),
}

/** The download rate is smoothed over about this long, and nothing is said about the time left before it's been measured for as long. */
const RATE_MS = 1000

export function makeDeviceEngine(deps: DeviceEngineDeps = DEPS): DictationEngine {
  let worker: WorkerLike | null = null
  let status: ModelStatus = { state: 'none', share: 0, left: '' }
  const listeners = new Set<() => void>()
  let checked: Promise<void> | null = null
  /** The question to the worker that `checked` waits for, until it's answered. */
  let asked: { done: () => void; failed: (e: Error) => void } | null = null
  let loaded: { promise: Promise<void>; done: () => void; failed: (e: Error) => void } | null = null
  const texts = new Map<number, { seconds: number; done: (text: string) => void; failed: (e: Error) => void }>()
  let nextId = 0
  /** Bytes a second, 0 until it's known. */
  let rate = 0
  /** When the bytes started to move, and how many were here. */
  let first: { at: number; bytes: number } | null = null
  let last = { at: 0, bytes: 0 }

  const set = (change: Partial<ModelStatus>) => {
    status = { ...status, ...change }
    for (const changed of listeners) changed()
  }
  const post = (message: ToWorker, transfer?: Transferable[]) => {
    if (!worker) {
      worker = deps.startWorker()
      worker.onmessage = ({ data }) => hear(data)
      worker.onerror = e => end(new Error(e.message || 'The dictation worker failed.'))
    }
    worker.postMessage(message, transfer)
  }
  /** Ends the worker, and fails what was waiting on it. The next press starts a fresh one. */
  const end = (error: Error) => {
    worker?.terminate()
    worker = null
    loaded?.failed(error)
    loaded = null
    for (const waiting of texts.values()) waiting.failed(error)
    texts.clear()
    if (asked) {
      asked.failed(error)
      asked = checked = null
    }
    if (status.state === 'down' || status.state === 'open') set({ state: 'failed' })
  }
  /** What's left to say about the time: nothing until there's a second of it to go by, as the first bytes say little. */
  const measure = (bytes: number): string => {
    const at = deps.now()
    if (!first || bytes === first.bytes) first = last = { at, bytes }
    if (at - first.at < RATE_MS) return ''
    const since = rate === 0 ? first : last
    const ms = at - since.at
    if (ms > 0) {
      const fresh = Math.max(0, (bytes - since.bytes) / ms * 1000)
      rate = rate === 0 ? fresh : rate + (fresh - rate) * Math.min(1, ms / RATE_MS)
      last = { at, bytes }
    }
    return timeLeft(DICTATION_MODEL_BYTES - bytes, rate)
  }

  function hear(message: FromWorker): void {
    switch (message.type) {
      case 'checked':
        set({ state: message.ready ? 'ready' : 'none', share: message.bytes / DICTATION_MODEL_BYTES })
        asked?.done()
        asked = null
        return
      case 'check-failed': end(new Error(message.error)); return
      case 'bytes':
        set({ share: message.bytes / DICTATION_MODEL_BYTES, left: measure(message.bytes) })
        return
      case 'downloaded':
        set({ state: 'open', share: 1 })
        // Cancelled while it loaded: the answer isn't theirs any more.
        void load().then(() => 'ready' as const, () => 'failed' as const).then(state => { if (status.state === 'open') set({ state }) })
        return
      case 'stopped':
        set(message.reason === 'removed' ? { state: 'none', share: 0 } : { state: message.reason === 'space' ? 'full' : message.reason === 'paused' ? 'offline' : 'failed' })
        // The connection came back while the worker was still stopping.
        if (message.reason === 'paused' && navigator.onLine) begin()
        return
      case 'loaded': loaded?.done(); return
      case 'load-failed':
        loaded?.failed(new Error(message.error))
        loaded = null
        // One that was ready may have been removed in another tab: look again, so the next press offers to set it up. A
        // download that ends in this stays failed.
        if (!asked && status.state === 'ready') void ask({ type: 'check' }).catch(() => {})
        return
      case 'text': case 'text-failed': {
        const waiting = texts.get(message.id)
        texts.delete(message.id)
        if (message.type === 'text') waiting?.done(message.text)
        else waiting?.failed(new Error(message.error))
      }
    }
  }

  function load(): Promise<void> {
    if (!loaded) {
      let done!: () => void
      let failed!: (e: Error) => void
      const promise = new Promise<void>((resolve, reject) => { done = resolve; failed = reject })
      promise.catch(() => {}) // Whoever waits hears it; a failure nobody waits for yet is asked for again.
      loaded = { promise, done, failed }
      post({ type: 'load' })
    }
    return loaded.promise
  }

  function begin(): void {
    if (!navigator.onLine) { set({ state: 'offline' }); return }
    rate = 0
    first = null
    set({ state: 'down', left: '' })
    post({ type: 'download' })
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('offline', () => { if (status.state === 'down') post({ type: 'pause' }) })
    window.addEventListener('online', () => { if (status.state === 'offline') begin() })
  }

  const transcribe = (audio: Float32Array<ArrayBuffer>): Clip => {
    const id = nextId++
    const seconds = audio.length / RATE
    const text = new Promise<string>((done, failed) => texts.set(id, { seconds, done, failed }))
    text.catch(() => {}) // `finish` reads it; a cancelled recording never does.
    post({ type: 'transcribe', id, audio }, [audio.buffer])
    return {
      text,
      cancel() {
        const waiting = texts.get(id)
        if (!waiting) return
        texts.delete(id)
        post({ type: 'cancel', id })
        waiting.failed(new DOMException('Nobody needs this text any more.', 'AbortError'))
      },
    }
  }

  /** Asks the worker something it answers with what's on this computer. */
  const ask = (message: ToWorker): Promise<void> => {
    checked = new Promise<void>((done, failed) => { asked = { done, failed } })
    post(message)
    return checked
  }

  return {
    canRun: () => typeof WebAssembly === 'object' && typeof AudioWorkletNode === 'function' && typeof navigator.storage?.getDirectory === 'function' && 'locks' in navigator,
    slow: () => modelThreads() === 1,
    ready() {
      return checked ?? ask({ type: 'check' })
    },
    status: () => status,
    subscribe(changed) { listeners.add(changed); return () => { listeners.delete(changed) } },
    download() {
      // Without this the browser may delete the files when the disk fills up. It may say no; the model still works.
      void navigator.storage.persist().catch(() => false)
      begin()
    },
    cancelDownload() { post({ type: 'remove' }) },
    async remove() {
      await (checked ?? ask({ type: 'check' }))
      await ask({ type: 'erase' })
      if (status.state !== 'none') throw new Error('The dictation model is still on this computer.')
      // A model that was loaded holds hundreds of megabytes of memory until its worker ends.
      if (loaded) end(new Error('The dictation model was removed.'))
    },
    async listen(onEnd): Promise<Listening> {
      let ready = false
      const sound = await deps.capture(transcribe, onEnd, () => ready)
      // The model loads while they talk. `finish` waits for it, and says so if it can't.
      const model = load()
      model.then(() => { ready = true }, () => {})
      return {
        level: sound.level,
        cancel: sound.drop,
        async finish() {
          const pieces = await sound.stop()
          if (pieces.length === 0) return ''
          let timer: ReturnType<typeof setTimeout> | undefined
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const error = new Error('The dictation model took too long.')
              reject(error)
              end(error)
            }, finishTimeout([...texts.values()].reduce((sum, t) => sum + t.seconds, 0)))
          })
          const text = async () => {
            await model
            return cleanDictation(joinPieces(await Promise.all(pieces)))
          }
          try { return await Promise.race([text(), late]) } finally { clearTimeout(timer) }
        },
      }
    },
  }
}

export type { ModelState }
