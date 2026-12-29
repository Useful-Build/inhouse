// Turns 16 kHz mono audio into the log-mel picture the speech model reads. The same steps, in the same order, as the
// model's own feature extractor (CohereAsrFeatureExtractor), so the model hears what it was trained on. The window and mel
// tables ship with the model files.

const FFT = 512
const BINS = FFT / 2 + 1
const WINDOW = 400
export const HOP = 160
export const MELS = 128
const PREEMPHASIS = 0.97
/** How loud the noise floor is. It stands in for sound where a phone line or a Bluetooth headset has none (above 4 kHz), as in the model's own extractor. */
const DITHER = 1e-5
/** The model needs two frames to normalise over: anything shorter holds no speech. */
export const MIN_SAMPLES = 2 * HOP

export interface MelTables { window: Float32Array; mel: Float32Array }

/** Splits the model's table file: the 400-sample window, then the 128 x 257 mel filters. */
export function readTables(bytes: ArrayBuffer): MelTables {
  const all = new Float32Array(bytes)
  if (all.length !== WINDOW + MELS * BINS) throw new Error(`The dictation tables hold ${all.length} numbers, not ${WINDOW + MELS * BINS}.`)
  return { window: all.subarray(0, WINDOW), mel: all.subarray(WINDOW) }
}

const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT))
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT))
const REVERSED = Uint16Array.from({ length: FFT }, (_, i) => {
  let r = 0
  for (let bit = 1, x = i; bit < FFT; bit <<= 1, x >>= 1) r = (r << 1) | (x & 1)
  return r
})

/** In-place radix-2 FFT of `re` and `im`, which are already in bit-reversed order. */
function fft(re: Float64Array, im: Float64Array): void {
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1
    const step = FFT / size
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k
        const b = a + half
        const wr = COS[k * step]!
        const wi = SIN[k * step]!
        const tr = re[b]! * wr - im[b]! * wi
        const ti = re[b]! * wi + im[b]! * wr
        re[b] = re[a]! - tr; im[b] = im[a]! - ti
        re[a] = re[a]! + tr; im[a] = im[a]! + ti
      }
    }
  }
}

/** The clip with the noise floor added. Seeded by its length, so the same clip always gives the same text. */
function dithered(audio: Float32Array, level: number): Float32Array {
  let state = audio.length
  const random = () => { // mulberry32
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  // Box-Muller: two even random numbers to one from the normal curve.
  return audio.map(x => x + level * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()))
}

/** Frames x 128 log-mel values, each mel band at mean 0 and deviation 1 over the clip. */
export function logMel(clip: Float32Array, tables: MelTables, dither = DITHER): { data: Float32Array; frames: number } {
  const frames = Math.floor(clip.length / HOP)
  if (frames < 2) throw new Error('The clip is too short to transcribe.')
  const audio = dithered(clip, dither)
  const out = new Float32Array(frames * MELS)
  const re = new Float64Array(FFT)
  const im = new Float64Array(FFT)
  const power = new Float64Array(BINS)
  // Each filter covers a few neighbouring bins, so skip the zeros on both sides of it.
  const spans = Array.from({ length: MELS }, (_, m) => {
    let from = 0
    let to = BINS
    while (from < to && tables.mel[m * BINS + from] === 0) from++
    while (to > from && tables.mel[m * BINS + to - 1] === 0) to--
    return [from, to] as const
  })
  // A frame is centred on its hop, and the 400-sample window sits in the middle of the 512 samples.
  const lead = FFT / 2 - (FFT - WINDOW) / 2
  for (let f = 0; f < frames; f++) {
    re.fill(0); im.fill(0)
    for (let i = 0; i < WINDOW; i++) {
      const at = f * HOP - lead + i
      if (at < 0 || at >= audio.length) continue
      const emphasised = at === 0 ? audio[0]! : audio[at]! - PREEMPHASIS * audio[at - 1]!
      re[REVERSED[i + (FFT - WINDOW) / 2]!] = emphasised * tables.window[i]!
    }
    fft(re, im)
    for (let k = 0; k < BINS; k++) power[k] = re[k]! * re[k]! + im[k]! * im[k]!
    for (let m = 0; m < MELS; m++) {
      const [from, to] = spans[m]!
      let sum = 0
      for (let k = from; k < to; k++) sum += tables.mel[m * BINS + k]! * power[k]!
      out[f * MELS + m] = Math.log(sum + 2 ** -24)
    }
  }
  for (let m = 0; m < MELS; m++) {
    let mean = 0
    for (let f = 0; f < frames; f++) mean += out[f * MELS + m]!
    mean /= frames
    let variance = 0
    for (let f = 0; f < frames; f++) variance += (out[f * MELS + m]! - mean) ** 2
    const deviation = Math.sqrt(variance / (frames - 1)) + 1e-5
    for (let f = 0; f < frames; f++) out[f * MELS + m] = (out[f * MELS + m]! - mean) / deviation
  }
  return { data: out, frames }
}
