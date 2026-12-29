// Records the microphone from the moment it opens, and hands over each finished piece at a pause (pauses.ts), so it can
// be transcribed while the person talks on. The sound stays in this page's memory until it's handed over or dropped.
import worklet from './capture.worklet.ts?worker&url'
import { closeMicrophone, openMicrophone } from './microphone.ts'
import { BLOCK_SECONDS, makePauses, SILENCE } from './pauses.ts'

export const RATE = 16_000
/** A piece shorter than this is a click, not a word. */
const MIN_SECONDS = 0.3

export interface Capture {
  level(): number
  /** Turns the microphone off and hands over the last piece. */
  stop(): Promise<void>
  /** Turns the microphone off and drops what's left. */
  drop(): void
}

/** The piece at the rate the model hears, resampled by the browser. */
async function atModelRate(samples: Float32Array<ArrayBuffer>, rate: number): Promise<Float32Array<ArrayBuffer>> {
  if (rate === RATE) return samples
  const offline = new OfflineAudioContext(1, Math.max(1, Math.round(samples.length * RATE / rate)), RATE)
  const buffer = offline.createBuffer(1, samples.length, rate)
  buffer.copyToChannel(samples, 0)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start()
  return (await offline.startRendering()).getChannelData(0) as Float32Array<ArrayBuffer>
}

/** `onPiece` gets the pieces in the order they were said; silent ones are left out. `onEnd` hears a microphone that went away. */
export async function capture(onPiece: (audio: Float32Array<ArrayBuffer>) => void, onEnd: () => void): Promise<Capture> {
  const stream = await openMicrophone()
  let context: AudioContext | null = null
  try {
    context = new AudioContext()
    await context.audioWorklet.addModule(worklet)
    const node = new AudioWorkletNode(context, 'inhouse-capture', { numberOfOutputs: 0 })
    context.createMediaStreamSource(stream).connect(node)
    const { sampleRate } = context
    const blockSize = Math.round(sampleRate * BLOCK_SECONDS)
    const pauses = makePauses()
    let held: Float32Array[] = []
    let block = new Float32Array(blockSize)
    let filled = 0
    let loudest = 0
    let level = 0
    let handed = Promise.resolve()

    const hand = (blocks: Float32Array[], loud: boolean) => {
      const samples = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
      let at = 0
      for (const b of blocks) { samples.set(b, at); at += b.length }
      if (!loud || samples.length < MIN_SECONDS * sampleRate) return
      // Resampled one after the other, so they arrive in order.
      handed = handed.then(async () => onPiece(await atModelRate(samples, sampleRate)))
    }

    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      for (let from = 0; from < data.length;) {
        const take = Math.min(blockSize - filled, data.length - from)
        block.set(data.subarray(from, from + take), filled)
        filled += take
        from += take
        if (filled < blockSize) break
        const loudness = Math.sqrt(block.reduce((sum, x) => sum + x * x, 0) / blockSize)
        // The trace's scale: -52 dB is nothing, -18 dB is full.
        level = Math.min(1, Math.max(0, (20 * Math.log10(loudness + 1e-6) + 52) / 34))
        loudest = Math.max(loudest, loudness)
        held.push(block)
        block = new Float32Array(blockSize)
        filled = 0
        const cut = pauses(loudness)
        if (cut > 0) {
          hand(held.slice(0, cut), loudest >= SILENCE)
          held = held.slice(cut)
          loudest = 0
        }
      }
    }
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      node.port.onmessage = null
      closeMicrophone(stream)
      void context?.close()
    }
    for (const track of stream.getTracks()) track.onended = onEnd
    // Not waited for: until this returns, nobody could turn the microphone off.
    context.resume().catch((e: unknown) => { if (!closed) { console.error(e); onEnd() } })
    return {
      level: () => level,
      async stop() {
        close()
        hand([...held, block.slice(0, filled)], loudest >= SILENCE)
        held = []
        await handed
      },
      drop() { close(); held = [] },
    }
  } catch (e) {
    closeMicrophone(stream)
    void context?.close()
    throw e
  }
}
