// The product's engine, with a worker and a microphone that do what a test says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTATION_MODEL_BYTES } from '../../shared/dictation/model'
import type { Capture } from './capture'
import { makeDeviceEngine, type WorkerLike } from './device-engine'
import type { FromWorker, ToWorker } from './dictation.worker'
import type { Clip } from './pieces'

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  heard: ToWorker[] = []
  ended = false
  postMessage(message: ToWorker) { this.heard.push(message) }
  terminate() { this.ended = true }
  say(message: FromWorker) { this.onmessage?.({ data: message } as MessageEvent<FromWorker>) }
  get last() { return this.heard.at(-1) }
}
const second = () => new Float32Array(16_000)

function setUp() {
  const workers: FakeWorker[] = []
  let transcribe: ((audio: Float32Array<ArrayBuffer>) => Clip) | null = null
  let ready = () => false
  const said: Promise<string>[] = []
  const sound: Capture = { level: () => 0.5, stop: vi.fn(async () => said), drop: vi.fn() }
  let at = 0
  const engine = makeDeviceEngine({
    startWorker: () => { const w = new FakeWorker(); workers.push(w); return w },
    capture: async (write, _, loaded) => { transcribe = write; ready = loaded; return sound },
    now: () => at,
  })
  return { engine, sound, workers, ready: () => ready(), worker: () => workers.at(-1)!, talk: (audio = second()) => { const clip = transcribe!(audio); said.push(clip.text); return clip }, pass: (ms: number) => { at += ms } }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { onLine: true, storage: { persist: async () => true } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the download', () => {
  it('asks the computer first, then says how it goes', async () => {
    const t = setUp()
    const ready = t.engine.ready()
    expect(t.worker().last).toEqual({ type: 'check' })
    t.worker().say({ type: 'checked', ready: false, bytes: 0 })
    await ready
    expect(t.engine.status().state).toBe('none')

    t.engine.download()
    expect(t.worker().last).toEqual({ type: 'download' })
    t.worker().say({ type: 'bytes', bytes: 0 })
    t.pass(1000)
    t.worker().say({ type: 'bytes', bytes: DICTATION_MODEL_BYTES / 4 })
    expect(t.engine.status()).toEqual({ state: 'down', share: 0.25, left: 'a few seconds left' })

    t.worker().say({ type: 'downloaded' })
    expect(t.engine.status().state).toBe('open')
    expect(t.worker().last).toEqual({ type: 'load' })
    t.worker().say({ type: 'loaded' })
    await vi.waitFor(() => expect(t.engine.status().state).toBe('ready'))
  })
  it('says nothing about the time left until it has a second to go by', () => {
    const t = setUp()
    t.engine.download()
    expect(t.engine.status()).toMatchObject({ state: 'down', left: '' })
    t.worker().say({ type: 'bytes', bytes: 0 })
    // A slow first answer from the server isn't a slow download: the clock starts with the bytes.
    t.pass(3000)
    t.worker().say({ type: 'bytes', bytes: 0 })
    t.pass(100)
    t.worker().say({ type: 'bytes', bytes: 40_000 })
    expect(t.engine.status().left).toBe('')
    t.pass(900)
    t.worker().say({ type: 'bytes', bytes: DICTATION_MODEL_BYTES / 28 })
    expect(t.engine.status().left).toBe('about 30 seconds left')
    // A download that carries on starts its clock again.
    t.worker().say({ type: 'stopped', reason: 'server' })
    t.engine.download()
    t.worker().say({ type: 'bytes', bytes: DICTATION_MODEL_BYTES / 28 })
    expect(t.engine.status().left).toBe('')
  })
  it('says why it stopped, and keeps the share it got to', () => {
    const t = setUp()
    t.engine.download()
    t.worker().say({ type: 'bytes', bytes: DICTATION_MODEL_BYTES / 2 })
    t.worker().say({ type: 'stopped', reason: 'server' })
    expect(t.engine.status()).toMatchObject({ state: 'failed', share: 0.5 })
    t.engine.download()
    expect(t.engine.status()).toMatchObject({ state: 'down', share: 0.5 })
    t.worker().say({ type: 'stopped', reason: 'space' })
    expect(t.engine.status().state).toBe('full')
    t.engine.cancelDownload()
    t.worker().say({ type: 'stopped', reason: 'removed' })
    expect(t.engine.status()).toMatchObject({ state: 'none', share: 0 })
  })
  it('stays cancelled when the model finishes loading after Cancel', async () => {
    const t = setUp()
    t.engine.download()
    t.worker().say({ type: 'downloaded' })
    t.engine.cancelDownload()
    t.worker().say({ type: 'stopped', reason: 'removed' })
    t.worker().say({ type: 'loaded' })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.engine.status().state).toBe('none')
  })
  it('carries on at once when the connection came back while it was stopping', () => {
    const t = setUp()
    t.engine.download()
    t.worker().say({ type: 'stopped', reason: 'paused' })
    expect(t.engine.status().state).toBe('down')
    vi.stubGlobal('navigator', { onLine: false })
    t.worker().say({ type: 'stopped', reason: 'paused' })
    expect(t.engine.status().state).toBe('offline')
  })
  it.each([
    ['it cannot read this computer', (w: FakeWorker) => w.say({ type: 'check-failed', error: 'no storage' })],
    ['it dies before it answers', (w: FakeWorker) => w.onerror?.({ message: 'no storage' } as ErrorEvent)],
  ])('says so when %s, and the next press asks a new worker', async (_, goWrong) => {
    const t = setUp()
    const first = t.engine.ready()
    goWrong(t.worker())
    await expect(first).rejects.toThrow('no storage')
    const second = t.engine.ready()
    expect(t.workers).toHaveLength(2)
    t.worker().say({ type: 'checked', ready: true, bytes: DICTATION_MODEL_BYTES })
    await second
    expect(t.engine.status().state).toBe('ready')
  })
  it('a worker that dies stops the download, and trying again starts a new one', () => {
    const t = setUp()
    t.engine.download()
    t.worker().onerror?.({ message: 'out of memory' } as ErrorEvent)
    expect(t.engine.status().state).toBe('failed')
    t.engine.download()
    expect(t.workers).toHaveLength(2)
    expect(t.workers[0]!.ended).toBe(true)
  })
})

describe('removing it', () => {
  const HERE = { type: 'checked', ready: true, bytes: DICTATION_MODEL_BYTES } as const
  const GONE = { type: 'checked', ready: false, bytes: 0 } as const
  /** An engine with the model on this computer, loaded when somebody dictated. */
  async function withModel(loaded: boolean) {
    const t = setUp()
    const ready = t.engine.ready()
    t.worker().say(HERE)
    await ready
    if (loaded) { await t.engine.listen(() => {}); t.worker().say({ type: 'loaded' }) }
    return t
  }
  /** What became of a Remove, once the worker was asked. */
  async function removing(t: ReturnType<typeof setUp>) {
    let outcome = 'waiting'
    t.engine.remove().then(() => { outcome = 'gone' }, (e: Error) => { outcome = e.message })
    await vi.advanceTimersByTimeAsync(0)
    expect([t.worker().last, outcome]).toEqual([{ type: 'erase' }, 'waiting'])
    return async (answer: FromWorker) => { t.worker().say(answer); await vi.advanceTimersByTimeAsync(0); return outcome }
  }
  it('is done once the computer says the model is gone, ends the worker that held it, and dictation can be set up again', async () => {
    const t = await withModel(true)
    const answer = await removing(t)
    expect(await answer(GONE)).toBe('gone')
    expect(t.engine.status()).toMatchObject({ state: 'none', share: 0 })
    expect(t.workers.map(w => w.ended)).toEqual([true])
    t.engine.download()
    expect([t.workers.length, t.worker().last]).toEqual([2, { type: 'download' }])
    expect(t.engine.status().state).toBe('down')
  })
  it("fails when it's still here (another tab holds it), and what was set up keeps working", async () => {
    const t = await withModel(true)
    const answer = await removing(t)
    expect(await answer(HERE)).toBe('The dictation model is still on this computer.')
    expect(t.engine.status().state).toBe('ready')
    expect(t.worker().ended).toBe(false)
    await t.engine.listen(() => {})
    expect(t.workers).toHaveLength(1)
  })
  it('fails when the worker cannot say, and the next question asks a new one', async () => {
    const t = await withModel(false)
    const answer = await removing(t)
    expect(await answer({ type: 'check-failed', error: 'no storage' })).toBe('no storage')
    void t.engine.ready()
    expect([t.workers.length, t.worker().last]).toEqual([2, { type: 'check' }])
  })
})

describe('listening', () => {
  const answer = (t: ReturnType<typeof setUp>, texts: string[]) => {
    const asked = t.worker().heard.filter(m => m.type === 'transcribe')
    asked.forEach((m, i) => t.worker().say({ type: 'text', id: m.id, text: texts[i]! }))
  }
  it('puts the pieces together in the order they were said, with the digits cleaned', async () => {
    const t = setUp()
    const listening = await t.engine.listen(() => {})
    expect(t.worker().last).toEqual({ type: 'load' })
    t.talk()
    t.talk()
    const text = listening.finish()
    t.worker().say({ type: 'loaded' })
    await vi.waitFor(() => expect(t.sound.stop).toHaveBeenCalled())
    answer(t, ['Refund order one oh four four two.', 'Tell the customer.'])
    expect(await text).toBe('Refund order 10442. Tell the customer.')
  })
  it('tells the worker when nobody needs a text any more, and hears nothing of it after', async () => {
    const t = setUp()
    await t.engine.listen(() => {})
    const clip = t.talk()
    clip.cancel()
    expect(t.worker().last).toEqual({ type: 'cancel', id: 0 })
    await expect(clip.text).rejects.toThrow('Nobody needs')
    t.worker().say({ type: 'text', id: 0, text: 'too late' })
    clip.cancel()
    expect(t.worker().heard.filter(m => m.type === 'cancel')).toHaveLength(1)
  })
  it('guesses nothing ahead until the model is loaded', async () => {
    const t = setUp()
    await t.engine.listen(() => {})
    expect(t.ready()).toBe(false)
    t.worker().say({ type: 'loaded' })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.ready()).toBe(true)
    await t.engine.listen(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(t.ready()).toBe(true)
  })
  it('answers nothing for silence without waiting for the model', async () => {
    const t = setUp()
    const listening = await t.engine.listen(() => {})
    expect(await listening.finish()).toBe('')
  })
  it('gives up after the time the sound still waiting needs, ends the worker, and the next one starts fresh', async () => {
    const t = setUp()
    const listening = await t.engine.listen(() => {})
    t.talk(new Float32Array(16_000 * 20))
    let failed: unknown
    listening.finish().catch((e: unknown) => { failed = e })
    await vi.advanceTimersByTimeAsync(39_000)
    expect(failed).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(failed).toEqual(new Error('The dictation model took too long.'))
    expect(t.worker().ended).toBe(true)
    await t.engine.listen(() => {})
    expect(t.workers).toHaveLength(2)
  })
  it('fails when the model cannot load, and loads it again next time', async () => {
    const t = setUp()
    const listening = await t.engine.listen(() => {})
    t.talk()
    const text = listening.finish()
    t.worker().say({ type: 'load-failed', error: 'no memory' })
    await expect(text).rejects.toThrow('no memory')
    await t.engine.listen(() => {})
    expect(t.worker().heard.filter(m => m.type === 'load')).toHaveLength(2)
  })
  it('says a download failed when the model it brought cannot load, and leaves it at that', async () => {
    const t = setUp()
    t.engine.download()
    t.worker().say({ type: 'downloaded' })
    t.worker().say({ type: 'load-failed', error: 'out of memory' })
    await vi.waitFor(() => expect(t.engine.status().state).toBe('failed'))
    expect(t.worker().heard.filter(m => m.type === 'check')).toHaveLength(0)
  })
  it('looks again when the model cannot load, since another tab may have removed it', async () => {
    const t = setUp()
    void t.engine.ready()
    t.worker().say({ type: 'checked', ready: true, bytes: DICTATION_MODEL_BYTES })
    await t.engine.listen(() => {})
    t.worker().say({ type: 'load-failed', error: 'no such file' })
    expect(t.worker().last).toEqual({ type: 'check' })
    t.worker().say({ type: 'checked', ready: false, bytes: 0 })
    expect(t.engine.status().state).toBe('none')
  })
})
