// The parts of the engine that need no model: the log-mel picture, the token text, the unpacking and the cuts at pauses.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import { HOP, logMel, MELS, readTables, type MelTables } from './features'
import { BLOCK_SECONDS, cutAt, hushOf, SILENCE } from './pauses'
import { readTokenizer } from './tokens'
import { transcribe, type OrtTensor, type SpeechModel } from './transcribe'
import { unpack } from './unpack'

const BINS = 257
/** Each mel band reads one frequency bin, so a band can be checked against a plain Fourier sum. */
const tables: MelTables = { window: Float32Array.from({ length: 400 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399)), mel: new Float32Array(MELS * BINS) }
for (let m = 0; m < MELS; m++) tables.mel[m * BINS + m * 2] = 1

describe('the log-mel picture', () => {
  test.prop([fc.array(fc.float({ min: -1, max: 1, noNaN: true }), { minLength: 3 * HOP, maxLength: 5 * HOP })])('matches the same steps done the slow way', samples => {
    const audio = Float32Array.from(samples)
    const { data, frames } = logMel(audio, tables, 0)
    expect(frames).toBe(Math.floor(audio.length / HOP))
    const sharp = (i: number) => (i < 0 || i >= audio.length ? 0 : i === 0 ? audio[0]! : audio[i]! - 0.97 * audio[i - 1]!)
    for (const m of [0, 5, 64, 127]) {
      const slow = Array.from({ length: frames }, (_, f) => {
        let re = 0
        let im = 0
        for (let i = 0; i < 400; i++) {
          const x = sharp(f * HOP - 200 + i) * tables.window[i]!
          re += x * Math.cos((2 * Math.PI * (m * 2) * i) / 512)
          im -= x * Math.sin((2 * Math.PI * (m * 2) * i) / 512)
        }
        return Math.log(re * re + im * im + 2 ** -24)
      })
      const mean = slow.reduce((a, b) => a + b, 0) / frames
      const deviation = Math.sqrt(slow.reduce((a, b) => a + (b - mean) ** 2, 0) / (frames - 1)) + 1e-5
      slow.forEach((v, f) => expect(data[f * MELS + m]).toBeCloseTo((v - mean) / deviation, 2))
    }
  })
  it('gives the same clip the same picture, noise floor included', () => {
    const clip = Float32Array.from({ length: 2000 }, (_, i) => Math.sin(i / 9) / 4)
    expect(logMel(clip, tables).data).toEqual(logMel(clip, tables).data)
  })
  it('refuses a table file of the wrong size and a clip with nothing in it', () => {
    expect(() => readTables(new ArrayBuffer(8))).toThrow('tables')
    expect(() => logMel(new Float32Array(HOP), tables)).toThrow('too short')
  })
})

describe('the token text', () => {
  const text = readTokenizer({ model: { vocab: { '<end>': 0, '▁Order': 1, '▁caf': 2, '<0xC3>': 3, '<0xA9>': 4, '.': 5 } }, added_tokens: [{ id: 0, special: true }] })
  it('joins the pieces, builds letters from raw bytes and leaves the special tokens out', () => expect(text([1, 2, 3, 4, 5, 0])).toBe('Order café.'))
  it('fails on a token the vocabulary does not have', () => expect(() => text([99])).toThrow('99'))
})

describe('unpacking', () => {
  const BLOCK = 1024 * 1024
  const pack = async (bytes: Uint8Array): Promise<Blob> => {
    const out = new Uint8Array(bytes.length)
    for (let from = 0; from < bytes.length; from += BLOCK) {
      const size = Math.min(BLOCK, bytes.length - from)
      const quarter = size >> 2
      for (let i = 0; i < quarter * 4; i++) out[from + (i % 4) * quarter + (i >> 2)] = bytes[from + i]!
      for (let i = quarter * 4; i < size; i++) out[from + i] = bytes[from + i]!
    }
    return new Response(new Blob([out]).stream().pipeThrough(new CompressionStream('gzip'))).blob()
  }
  it.each([0, 1, 3, 4, 4099, BLOCK, BLOCK + 6])('gives back the %i bytes that were packed', async size => {
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 13 + (i >> 8)) % 256)
    const back = await unpack((await pack(bytes)).stream() as ReadableStream<Uint8Array<ArrayBuffer>>, size)
    expect(back.length).toBe(size)
    expect(back.every((b, i) => b === bytes[i])).toBe(true)
  })
  it.each([99, 101])('refuses 100 bytes where the list says %i', async size => {
    await expect(unpack((await pack(new Uint8Array(100))).stream() as ReadableStream<Uint8Array<ArrayBuffer>>, size)).rejects.toThrow('list says')
  })
})

describe('cuts at pauses', () => {
  const blocks = (seconds: number, loudness: number) => Array.from({ length: Math.round(seconds / BLOCK_SECONDS) }, () => loudness)
  /** The open piece after each block, and what's cut off it. */
  const cuts = (sound: number[]) => {
    let piece: number[] = []
    return sound.map(loudness => {
      piece.push(loudness)
      const held = piece.length
      const cut = cutAt(piece)
      piece = piece.slice(cut)
      return { held, cut }
    })
  }
  const cutsOf = (sound: number[]) => cuts(sound).filter(c => c.cut > 0).map(c => c.cut * BLOCK_SECONDS)
  it('finds what nobody can be heard in: under twice the room, never louder than a pause', () => {
    expect(hushOf([...blocks(1, 0.0001), ...blocks(5, 0.1)])).toBe(0.002)
    expect(hushOf([...blocks(1, 0.0015), ...blocks(5, 0.1)])).toBe(0.003)
    expect(hushOf([...blocks(1, 0.02), ...blocks(5, 0.1)])).toBe(SILENCE)
    expect(hushOf([])).toBe(0.002)
  })
  it('leaves a short dictation whole, pauses and all', () => expect(cutsOf([...blocks(5, 0.1), ...blocks(2, 0), ...blocks(4, 0.1)])).toEqual([]))
  it('cuts in the middle of a real pause once there is enough before it', () => {
    const [cut] = cutsOf([...blocks(14, 0.1), ...blocks(1, 0), ...blocks(5, 0.1)])
    expect(cut).toBeGreaterThan(14)
    expect(cut).toBeLessThan(15)
  })
  it('does not cut at the short gap between two words', () => expect(cutsOf([...blocks(14, 0.1), ...blocks(0.4, 0), ...blocks(5, 0.1)])).toEqual([]))
  it('does not cut a stretch of silence that nobody has spoken in', () => expect(cutsOf(blocks(20, 0))).toEqual([]))
  test.prop([fc.array(fc.tuple(fc.double({ min: 0.1, max: 8, noNaN: true }), fc.constantFrom(0, SILENCE * 2, 0.1)), { maxLength: 40 })])('never leaves a piece longer than the model takes, and never cuts more than there is', parts => {
    for (const { held, cut } of cuts(parts.flatMap(([s, l]) => blocks(s, l)))) {
      expect(cut).toBeLessThanOrEqual(held)
      expect((held - cut) * BLOCK_SECONDS).toBeLessThanOrEqual(30)
    }
  })
})

describe('writing a clip down', () => {
  const VOCAB = 8
  /** A decoder that gives `script` one token at a time, then the end token for ever. */
  function scripted(script: readonly number[]) {
    let open = 0
    const tensor = (_: unknown, data: unknown, dims: readonly number[]): OrtTensor => { open++; let live = true; return { data, dims, dispose: () => { if (live) open--; live = false } } }
    const inputs: number[][] = []
    const layers = [0, 1, 2, 3].flatMap(i => [`${i}.decoder.key`, `${i}.decoder.value`])
    const model: SpeechModel = {
      tensor, tables, text: ids => ids.join(' '),
      encoder: { run: async () => ({ last_hidden_state: tensor('', new Float32Array(1), [1, 1, 1]), 'output.attention_mask': tensor('', new Int32Array([1]), [1, 1]) }) },
      bridge: { run: async () => ({ 'cross_attn.0.encoder.key': tensor('', null, []) }) },
      decoder: {
        async run(feeds) {
          const ids = Array.from(feeds.input_ids!.data as BigInt64Array, Number)
          const logits = new Float32Array(ids.length * VOCAB)
          logits[(ids.length - 1) * VOCAB + (script[inputs.length] ?? 3)] = 1
          inputs.push([Number((feeds.position_ids!.data as BigInt64Array)[0]), ...ids])
          return { logits: tensor('', logits, [1, ids.length, VOCAB]), ...Object.fromEntries(layers.map(l => [`present.${l}`, tensor('', null, [])])) }
        },
      },
    }
    return { model, inputs, open: () => open }
  }
  const clip = new Float32Array(16_000)
  it('feeds each token back at its place, until the model says it is done', async () => {
    const s = scripted([5, 6])
    expect(await transcribe(s.model, clip)).toBe('5 6')
    expect(s.inputs).toEqual([[0, 13764, 7, 4, 5, 222, 62], [6, 5], [7, 6]])
  })
  it('fails when the model repeats itself for ever, and when a clip is longer than it takes', async () => {
    await expect(transcribe(scripted(Array(500).fill(5)).model, clip)).rejects.toThrow('repeating')
    await expect(transcribe(scripted([]).model, new Float32Array(36 * 16_000))).rejects.toThrow('longer')
  })
  it('stops between two steps once nobody wants the text', async () => {
    const s = scripted([5, 6, 5])
    expect(await transcribe(s.model, clip, async () => s.inputs.length < 2)).toBeNull()
    expect(s.inputs).toHaveLength(2)
    expect(s.open()).toBe(0)
  })
  it('never starts on a clip that was cancelled while it waited', async () => {
    const s = scripted([5])
    const encoder = vi.spyOn(s.model.encoder, 'run')
    expect(await transcribe(s.model, clip, async () => false)).toBeNull()
    expect(encoder).not.toHaveBeenCalled()
    expect(s.open()).toBe(0)
  })
  it('frees the memory it took outside JavaScript', async () => {
    const s = scripted([5, 6, 5])
    await transcribe(s.model, clip)
    expect(s.open()).toBe(0)
  })
})
