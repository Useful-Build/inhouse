// One clip of speech to text, on this computer: Cohere Transcribe 2 Nano, run by ONNX Runtime. The encoder listens to the
// whole clip once, then the decoder writes one token at a time, always the likeliest, until it says it's done.
import { logMel, MELS, type MelTables } from './features.ts'

/** The parts of onnxruntime-web this needs. */
export interface OrtTensor { readonly data: unknown; readonly dims: readonly number[]; dispose(): void }
export interface OrtSession { run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>> }
export type MakeTensor = (type: 'float32' | 'int64' | 'bool', data: Float32Array | BigInt64Array | Uint8Array, dims: number[]) => OrtTensor

export interface SpeechModel {
  encoder: OrtSession
  /** Turns the encoder's output into the keys and values every decoder step reads. */
  bridge: OrtSession
  decoder: OrtSession
  tensor: MakeTensor
  tables: MelTables
  text: (ids: readonly number[]) => string
}

/** "Write down clean English, with punctuation" in the model's own tokens (config.json: prompts.en.clean). */
const PROMPT = [13764, 7, 4, 5, 222, 62]
const END = 3
/** The longest clip the model takes in one go. */
export const MAX_CLIP_SECONDS = 35
const MASKED = -1e4
const LAYERS = 4
/** Fast speech is about 6 tokens a second. A clip that passes this is stuck repeating itself. */
const TOKENS_PER_SECOND = 12
const TOKENS_SPARE = 24
const RATE = 16_000

function likeliest(logits: Float32Array, from: number): number {
  let best = from
  for (let i = from + 1; i < logits.length; i++) if (logits[i]! > logits[best]!) best = i
  return best - from
}

/**
 * Throws when the model never says it's done, so a stuck clip is a failure and not a page of repeated words. Before
 * it starts and between its steps it asks whether the text is still `wanted`, and answers null when it isn't.
 */
export async function transcribe(model: SpeechModel, audio: Float32Array, wanted: () => Promise<boolean> = async () => true): Promise<string | null> {
  const { tensor } = model
  // The encoder can't be stopped halfway, so this is the last moment to save its work.
  if (!await wanted()) return null
  if (audio.length > MAX_CLIP_SECONDS * RATE) throw new Error('The clip is longer than the dictation model takes.')
  const { data, frames } = logMel(audio, model.tables)
  const sound = { input_features: tensor('float32', data, [1, frames, MELS]), 'input.attention_mask': tensor('bool', new Uint8Array(frames).fill(1), [1, frames]) }
  const encoded = await model.encoder.run(sound)
  for (const value of Object.values(sound)) value.dispose()
  const hidden = encoded.last_hidden_state!
  const mask = encoded['output.attention_mask']!
  const cross = await model.bridge.run({ 'encoder_outputs.last_hidden_state': hidden, 'encoder_outputs.attention_mask': mask })
  const heard = mask.data as Int32Array
  const feeds: Record<string, OrtTensor> = {
    ...cross,
    cross_bias: tensor('float32', Float32Array.from(heard, on => (on ? 0 : MASKED)), [1, 1, 1, heard.length]),
  }
  for (let layer = 0; layer < LAYERS; layer++) {
    for (const part of ['key', 'value']) feeds[`past_key_values.${layer}.decoder.${part}`] = tensor('float32', new Float32Array(0), [1, 4, 0, 128])
  }
  hidden.dispose()
  mask.dispose()

  const limit = Math.ceil((audio.length / RATE) * TOKENS_PER_SECOND) + TOKENS_SPARE
  const ids: number[] = []
  let input = PROMPT
  let position = 0
  try {
    while (ids.length < limit) {
      if (!await wanted()) return null
      feeds.input_ids = tensor('int64', BigInt64Array.from(input, BigInt), [1, input.length])
      feeds.position_ids = tensor('int64', BigInt64Array.from(input, (_, i) => BigInt(position + i)), [1, input.length])
      const step = await model.decoder.run(feeds)
      feeds.input_ids.dispose()
      feeds.position_ids.dispose()
      const logits = step.logits!
      const id = likeliest(logits.data as Float32Array, logits.dims.reduce((n, d) => n * d, 1) - logits.dims[2]!)
      logits.dispose()
      for (const [name, value] of Object.entries(step)) {
        if (!name.startsWith('present.')) continue
        const past = name.replace('present.', 'past_key_values.')
        feeds[past]!.dispose()
        feeds[past] = value
      }
      if (id === END) return model.text(ids)
      ids.push(id)
      position += input.length
      input = [id]
    }
  } finally {
    for (const value of Object.values(feeds)) value.dispose()
  }
  throw new Error('The dictation model kept repeating itself.')
}
