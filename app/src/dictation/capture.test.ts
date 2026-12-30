// The microphone itself, with a browser's audio parts that do what a test says: whatever happens, it's turned off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { capture } from './capture'

const RATE = 16_000
const tracks = [{ stop: vi.fn(), onended: null as (() => void) | null }, { stop: vi.fn(), onended: null as (() => void) | null }]
const close = vi.fn(async () => {})
let addModule: () => Promise<void>
let port: { onmessage: ((e: { data: Float32Array }) => void) | null }

beforeEach(() => {
  vi.clearAllMocks()
  addModule = async () => {}
  port = { onmessage: null }
  vi.stubGlobal('crossOriginIsolated', true)
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) } })
  vi.stubGlobal('AudioContext', class {
    sampleRate = RATE
    audioWorklet = { addModule: () => addModule() }
    createMediaStreamSource = () => ({ connect: () => {} })
    resume = async () => {}
    close = close
  })
  vi.stubGlobal('AudioWorkletNode', class { port = port })
})
afterEach(() => vi.unstubAllGlobals())

/** Writes down how long each clip was. */
const listener = () => {
  const lengths: number[] = []
  const cancelled = vi.fn()
  return { lengths, cancelled, transcribe: (audio: Float32Array) => { lengths.push(audio.length); return { text: Promise.resolve(`${audio.length}`), cancel: cancelled } } }
}
const off = () => tracks.every(t => t.stop.mock.calls.length > 0)
const say = (seconds: number, loudness: number) => port.onmessage!({ data: new Float32Array(seconds * RATE).fill(loudness) })

describe('capture', () => {
  it('turns the microphone off when the recorder cannot start', async () => {
    addModule = async () => { throw new Error('no worklet') }
    await expect(capture(listener().transcribe, () => {}, () => true)).rejects.toThrow('no worklet')
    expect(off()).toBe(true)
  })
  it('hands over what was said at the end, with the microphone off, and closes once however often it is told', async () => {
    const recording = await capture(listener().transcribe, () => {}, () => true)
    say(1, 0.2)
    expect(off()).toBe(false)
    const texts = await recording.stop()
    expect(off()).toBe(true)
    expect(await Promise.all(texts)).toEqual([`${RATE}`])
    recording.drop()
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('hands over nothing for silence, or when it is dropped', async () => {
    const heard = listener()
    const silent = await capture(heard.transcribe, () => {}, () => true)
    say(1, 0)
    expect(await silent.stop()).toEqual([])
    const dropped = await capture(heard.transcribe, () => {}, () => true)
    say(1, 0.2)
    dropped.drop()
    expect(off()).toBe(true)
    expect(heard.lengths).toEqual([])
  })
  it('has the words ready at a pause, and tells the model to stop when the recording is dropped', async () => {
    const heard = listener()
    const recording = await capture(audio => ({ ...heard.transcribe(audio), text: new Promise(() => {}) }), () => {}, () => true)
    say(1, 0.2)
    say(0.2, 0)
    await vi.waitFor(() => expect(heard.lengths).toEqual([1.2 * RATE]))
    expect(heard.cancelled).not.toHaveBeenCalled()
    recording.drop()
    expect(heard.cancelled).toHaveBeenCalledTimes(1)
  })
  it.each([['the browser gives the model one thread', false, 8, true], ['the computer has too few', true, 2, true], ['the model is still loading', true, 8, false]])('waits for Finish when %s', async (_, isolated, hardwareConcurrency, ready) => {
    vi.stubGlobal('crossOriginIsolated', isolated)
    vi.stubGlobal('navigator', { ...navigator, hardwareConcurrency })
    const heard = listener()
    const recording = await capture(heard.transcribe, () => {}, () => ready)
    say(1, 0.2)
    say(0.4, 0)
    await new Promise(resolve => setTimeout(resolve))
    expect(heard.lengths).toEqual([])
    expect(await Promise.all(await recording.stop())).toEqual([`${1.4 * RATE}`])
  })
  it('never sends sound that was dropped before it was ready to go', async () => {
    const heard = listener()
    const recording = await capture(heard.transcribe, () => {}, () => true)
    say(1, 0.2)
    say(0.2, 0)
    recording.drop()
    await new Promise(resolve => setTimeout(resolve))
    expect(heard.lengths).toEqual([])
  })
  it('says when the microphone goes away', async () => {
    const gone = vi.fn()
    await capture(listener().transcribe, gone, () => true)
    tracks[0]!.onended!()
    expect(gone).toHaveBeenCalledTimes(1)
  })
})
