// The product's engine, with a worker and a microphone that do what a test says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTATION_MODEL_BYTES } from '../../shared/dictation/model'
import type { Capture } from './capture'
import { makeDeviceEngine, type WorkerLike } from './device-engine'
import type { FromWorker, ToWorker } from './dictation.worker'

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
  let piece: ((audio: Float32Array<ArrayBuffer>) => void) | null = null
  const sound: Capture = { level: () => 0.5, stop: vi.fn(async () => {}), drop: vi.fn() }
  let at = 0
  const engine = makeDeviceEngine({
    startWorker: () => { const w = new FakeWorker(); workers.push(w); return w },
    capture: async onPiece => { piece = onPiece; return sound },
    now: () => at,
  })
  return { engine, sound, workers, worker: () => workers.at(-1)!, talk: (audio = second()) => piece!(audio), pass: (ms: number) => { at += ms } }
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
    t.pass(1000)
    t.worker().say({ type: 'bytes', bytes: DICTATION_MODEL_BYTES / 4 })
    expect(t.engine.status()).toEqual({ state: 'down', share: 0.25, left: 'a few seconds left' })

    t.worker().say({ type: 'downloaded' })
    expect(t.engine.status().state).toBe('open')
    expect(t.worker().last).toEqual({ type: 'load' })
    t.worker().say({ type: 'loaded' })
    await vi.waitFor(() => expect(t.engine.status().state).toBe('ready'))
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
})
