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
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) } })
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

const off = () => tracks.every(t => t.stop.mock.calls.length > 0)
const say = (seconds: number, loudness: number) => port.onmessage!({ data: new Float32Array(seconds * RATE).fill(loudness) })

describe('capture', () => {
  it('turns the microphone off when the recorder cannot start', async () => {
    addModule = async () => { throw new Error('no worklet') }
    await expect(capture(() => {}, () => {})).rejects.toThrow('no worklet')
    expect(off()).toBe(true)
  })
  it('hands over what was said at the end, with the microphone off, and closes once however often it is told', async () => {
    const pieces: number[] = []
    const recording = await capture(audio => { pieces.push(audio.length) }, () => {})
    say(1, 0.2)
    expect(off()).toBe(false)
    await recording.stop()
    expect(off()).toBe(true)
    expect(pieces).toEqual([RATE])
    recording.drop()
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('hands over nothing for silence, or when it is dropped', async () => {
    const onPiece = vi.fn()
    const silent = await capture(onPiece, () => {})
    say(1, 0)
    await silent.stop()
    const dropped = await capture(onPiece, () => {})
    say(1, 0.2)
    dropped.drop()
    expect(off()).toBe(true)
    expect(onPiece).not.toHaveBeenCalled()
  })
  it('says when the microphone goes away', async () => {
    const gone = vi.fn()
    await capture(() => {}, gone)
    tracks[0]!.onended!()
    expect(gone).toHaveBeenCalledTimes(1)
  })
})
