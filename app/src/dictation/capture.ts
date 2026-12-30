// Records the microphone from the moment it opens, and gives the sound to pieces.ts, which has it transcribed while the
// person talks. The sound stays in this page's memory until it's transcribed or dropped.
import worklet from './capture.worklet.ts?worker&url'
import { closeMicrophone, openMicrophone } from './microphone.ts'
import { BLOCK_SECONDS } from './pauses.ts'
import { makePieces, type Clip } from './pieces.ts'
import { canGuessAhead } from './threads.ts'

export const RATE = 16_000

export interface Capture {
  level(): number
  /** Turns the microphone off. The text of each piece, in the order they were said; silent ones are left out. */
  stop(): Promise<Promise<string>[]>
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

/**
 * `transcribe` gets sound at the rate the model hears. `onEnd` hears a microphone that went away. `ready` is whether the
 * model is loaded: a guess made before that would only stand in the way of the real text.
 */
export async function capture(transcribe: (audio: Float32Array<ArrayBuffer>) => Clip, onEnd: () => void, ready: () => boolean): Promise<Capture> {
  const stream = await openMicrophone()
  let context: AudioContext | null = null
  try {
    context = new AudioContext()
    await context.audioWorklet.addModule(worklet)
    const node = new AudioWorkletNode(context, 'inhouse-capture', { numberOfOutputs: 0 })
    context.createMediaStreamSource(stream).connect(node)
    const { sampleRate } = context
    const blockSize = Math.round(sampleRate * BLOCK_SECONDS)
    let block = new Float32Array(blockSize)
    let filled = 0
    let level = 0
    let handed: Promise<unknown> = Promise.resolve()

    const pieces = makePieces(blocks => {
      const samples = new Float32Array(blocks.reduce((n, b) => n + b.length, 0))
      let at = 0
      for (const b of blocks) { samples.set(b, at); at += b.length }
      const wanted = new AbortController()
      // Resampled one after the other, so they arrive in order.
      const clip = handed.then(async () => {
        wanted.signal.throwIfAborted()
        const audio = await atModelRate(samples, sampleRate)
        wanted.signal.throwIfAborted()
        const sent = transcribe(audio)
        wanted.signal.addEventListener('abort', () => sent.cancel())
        return sent
      })
      handed = clip.catch(() => {})
      const text = clip.then(sent => sent.text)
      text.catch(() => {}) // `stop` hands it on; text nobody wants any more isn't read.
      return { text, cancel: () => wanted.abort() }
    }, { ahead: () => canGuessAhead() && ready() })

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
        pieces.hear(block, loudness)
        block = new Float32Array(blockSize)
        filled = 0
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
        const texts = pieces.end()
        await handed
        return texts
      },
      drop() { close(); pieces.drop() },
    }
  } catch (e) {
    closeMicrophone(stream)
    void context?.close()
    throw e
  }
}
