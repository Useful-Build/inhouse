// The page the harness drives. `dictate` is the app's own engine, microphone capture and worker: only the microphone is a
// clip, played at the speed people talk.
import { makeDeviceEngine } from '@code/src/dictation/device-engine.ts'
import { SILENCE } from '@code/src/dictation/pauses.ts'
import { joined, RATE, room, toLastWord } from './sound.js'

/** What the page and the app's worker said to each other, and when. */
let heard = []
const note = (from, message) => heard.push({ at: performance.now(), from, type: message.type, id: message.id, seconds: message.audio && message.audio.length / RATE, text: message.text, error: message.error })
const RealWorker = window.Worker
window.Worker = class extends RealWorker {
  constructor(url, options) {
    super(url, options)
    if (options?.name === 'dictation') this.addEventListener('message', e => note('worker', e.data))
  }
  postMessage(message, transfer) {
    if (message.type !== undefined) note('page', message)
    super.postMessage(message, transfer)
  }
}

const engine = makeDeviceEngine()
const until = (test, what, ms = 120_000) => new Promise((resolve, reject) => {
  const end = performance.now() + ms
  const look = () => {
    if (test()) resolve()
    else if (performance.now() > end) reject(new Error(`Waited too long: ${what}`))
    else setTimeout(look, 2)
  }
  look()
})

window.harness = {
  /** Puts the model on this computer through the app's own download. */
  async setUp() {
    await engine.ready()
    const from = performance.now()
    if (engine.status().state !== 'ready') {
      engine.download()
      await until(() => ['ready', 'failed', 'full', 'offline'].includes(engine.status().state), 'the download')
    }
    if (engine.status().state !== 'ready') throw new Error(`The set-up ended as ${engine.status().state}`)
    return { ms: performance.now() - from }
  },
  /** One dictation: talk through `files`, press Stop `lag` seconds after the last word, and time it until the text is here. */
  async dictate({ files, gap, lag }) {
    await engine.ready()
    const audio = toLastWord(await joined(files, gap), SILENCE)
    const context = new AudioContext({ sampleRate: 48_000 })
    try {
      await context.resume()
      const microphone = context.createMediaStreamDestination()
      navigator.mediaDevices.getUserMedia = async () => microphone.stream
      const rest = room(audio, lag + 1)
      const buffer = context.createBuffer(1, audio.length + rest.length, RATE)
      buffer.copyToChannel(audio, 0)
      buffer.copyToChannel(rest, 0, audio.length)
      const said = audio.length / RATE
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(microphone)
      heard = []
      const listening = await engine.listen(() => { throw new Error('The microphone went away') })
      const start = context.currentTime + 0.05
      source.start(start)
      let loudest = 0
      await until(() => { loudest = Math.max(loudest, listening.level()); return context.currentTime >= start + said + lag }, 'the clip to end')
      const stop = performance.now()
      const text = await listening.finish()
      const ms = performance.now() - stop
      if (loudest === 0) throw new Error('The app heard nothing')
      if (text === '') throw new Error('No text came back')
      // Let work nobody waits for finish, so the next dictation starts on an idle worker.
      await new Promise(resolve => setTimeout(resolve, 1500))
      return { seconds: said, lag, ms, text, isolated: crossOriginIsolated, log: heard.map(h => ({ ...h, at: Math.round(h.at - stop) })) }
    } finally { await context.close() }
  },
  bench: ({ gpu, ...job }) => new Promise((resolve, reject) => {
    const worker = gpu
      ? new Worker(new URL('./bench-gpu.worker.js', import.meta.url), { type: 'module' })
      : new Worker(new URL('./bench-wasm.worker.js', import.meta.url), { type: 'module' })
    worker.onerror = e => reject(new Error(`bench worker: ${e.message}`))
    worker.onmessage = ({ data }) => { worker.terminate(); if (data.failed) reject(new Error(data.failed)); else resolve(data.out) }
    worker.postMessage(job)
  }),
}
