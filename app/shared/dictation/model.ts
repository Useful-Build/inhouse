// The speech model dictation runs in the browser: Cohere Transcribe 2 Nano (Apache 2.0), as ONNX files with a 4-bit
// encoder and an 8-bit decoder. The browser downloads them once from our own server (route 195), checks each hash and
// keeps them. `source` is where a release's copy step gets each file; nothing at run time calls that address.
// https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx (read 2026-12-29)

/** Names the folder in R2 and in the browser. A change to any file needs a new version, so a browser never mixes two. */
export const DICTATION_MODEL_VERSION = 'cohere-nano-2.0-q4-1'
export const DICTATION_MODEL_SOURCE = 'https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/resolve/0f160e8363f4febc59b4d8524a12239995f25b5f/'

export interface ModelFile {
  source: string
  bytes: number
  sha256: string
  /** The file's length once unpacked, for the packed weights only. */
  unpacked?: number
}

export const DICTATION_MODEL_FILES = {
  'encoder.onnx': { source: 'encoder/model.onnx', bytes: 524_810, sha256: 'b691c5c0c0c446a8fd6b44de428eff7041c0f49ca06c86ccb7fd0f9b5effaa33' },
  'encoder.bin': { source: 'encoder/model.onnx.data.bsgz', bytes: 205_877_976, sha256: 'c1bbe19608d61f0296c2c3e54b7423e68ead2a347bef7350dd688d5f434d4ea9', unpacked: 339_908_608 },
  'bridge.onnx': { source: 'cache_init/model.onnx', bytes: 11_955, sha256: 'a890b3b7f34edc7a721852155380418f3cc95c8f88204c07a4005aa8756b7888' },
  'bridge.bin': { source: 'cache_init/model.onnx.data.bsgz', bytes: 4_206_269, sha256: '95a43b7152f665fe9616e9fa5886bed9f3ed9b69bb99b214d4b811c4d2213cc6', unpacked: 4_874_240 },
  'decoder.onnx': { source: 'decoder/model.onnx', bytes: 235_381, sha256: '29a52b7c228dce41c68e9ca404449d29de05280aa237fe48c3ce655a6de3a8fa' },
  'decoder.bin': { source: 'decoder/model.onnx.data.bsgz', bytes: 70_880_047, sha256: 'eedfd7c657c4ac80c3d81348776754c6d99d62d7480e07b7f0394064800c6225', unpacked: 142_659_584 },
  'frontend.f32': { source: 'frontend.f32', bytes: 133_184, sha256: '9146ac7cbdcc9daa9d28e4ef7ee9959b44a6990a30e8af2698ead4ab49176f9f' },
  'tokenizer.json': { source: 'tokenizer.json', bytes: 1_816_684, sha256: 'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5' },
} as const satisfies Record<string, ModelFile>

export type ModelFileName = keyof typeof DICTATION_MODEL_FILES
export const DICTATION_MODEL_NAMES = Object.keys(DICTATION_MODEL_FILES) as ModelFileName[]
export const isModelFile = (name: string): name is ModelFileName => Object.hasOwn(DICTATION_MODEL_FILES, name)

export const DICTATION_MODEL_BYTES = DICTATION_MODEL_NAMES.reduce((sum, name) => sum + DICTATION_MODEL_FILES[name].bytes, 0)
/** What the person reads before they agree to the download. */
export const DICTATION_MODEL_SIZE = `${Math.round(DICTATION_MODEL_BYTES / 1e6)} MB`

export const modelFilePath = (name: ModelFileName): string => `/api/dictation/model/${name}`
