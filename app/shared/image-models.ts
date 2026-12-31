// The image models as Settings > Models names them, and what an Admin chose for them there. The screen and the
// server read the choices with the same function, so what's shown is what's enforced (the demo's pictures are drawn ahead, so they always say Muse). Names and prices are facts to read,
// apart from the server's own list (server/model/image-models.ts, whose test compares the two), so the screen carries none
// of the request code.
import { GPT_IMAGE_KEYS, IMAGE_MODEL_KEYS, IMAGE_QUALITIES, IMAGE_RESOLUTIONS, IMAGES_A_DAY, type GptImageKey, type ImageModelKey } from './contract/settings-table.ts'

export interface ImageModelFact {
  key: ImageModelKey
  id: string
  name: string
  maker: string
  use: string
  /** For one picture, at the lowest quality where it has several. */
  price: string
  /** What a picture costs at each quality it can be set to, lowest first. */
  qualities?: readonly { value: string; label: string; price: string }[]
}

/** GPT Image 2.6's price at each quality, the same for both its models. */
const GPT_26_QUALITIES = [{ value: 'low', label: 'Low', price: 'about $0.02' }, { value: 'medium', label: 'Medium', price: 'about $0.04' }, { value: 'high', label: 'High', price: 'about $0.05' }, { value: 'xhigh', label: 'Extra high', price: 'about $0.09' }, { value: 'max', label: 'Max', price: 'about $0.21' }] as const

export const IMAGE_MODEL_FACTS: readonly ImageModelFact[] = [
  { key: 'flux', id: 'black-forest-labs/flux-3.1-image', name: 'FLUX 3.1', maker: 'Black Forest Labs', use: 'Everyday product scenes, and edits that keep your product as it is.', price: 'from $0.015' },
  {
    key: 'gpt', id: 'openai/gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', maker: 'OpenAI', use: 'Everyday text, or a see-through background.', price: 'about $0.02',
    qualities: GPT_26_QUALITIES,
  },
  {
    key: 'sunburst', id: 'openai/gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', maker: 'OpenAI', use: 'The best quality: heavy text and hero pictures. Slower.', price: 'about $0.02',
    qualities: GPT_26_QUALITIES,
  },
  {
    key: 'sunburst25', id: 'openai/gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', maker: 'OpenAI', use: 'Close to 2.6 Sunburst, and cheaper at Low and Medium.', price: 'about $0.006',
    qualities: [{ value: 'low', label: 'Low', price: 'about $0.006' }, { value: 'medium', label: 'Medium', price: 'about $0.013' }, ...GPT_26_QUALITIES.slice(2)],
  },
  {
    key: 'nano', id: 'google/nano-banana-3', name: 'Nano Banana 3', maker: 'Google', use: 'Hard edits and scenes with many products.', price: 'about $0.04',
    qualities: [{ value: '1K', label: '1K', price: 'about $0.04' }, { value: '2K', label: '2K', price: 'about $0.06' }, { value: '4K', label: '4K', price: 'about $0.12' }],
  },
  { key: 'muse', id: 'meta/muse-image-2.0', name: 'Muse Image 2.0', maker: 'Meta', use: 'Everyday product scenes and photos.', price: '$0.01' },
  { key: 'vector', id: 'recraft/recraft-v4.1-vector', name: 'Recraft V4.1 Vector', maker: 'Recraft', use: 'Logos, icons and simple marks, as SVG files that stay sharp at any size.', price: '$0.08' },
]
/** The default of a brand that chose none. */
const FIRST_DEFAULT: ImageModelKey = 'flux'
/** Off until an Admin turns them on; every other model is on until one turns it off. */
const OFF_AT_FIRST: readonly ImageModelKey[] = ['vector']

export const CUTOUT_FACTS = { name: 'Recraft', price: '$0.01' } as const

export const imageOnKey = (key: ImageModelKey) => `im:${key}:on`
export const imageQualityKey = (key: ImageModelKey) => `im:${key}:quality`

export interface ImageChoices {
  /** The models the agent may use, in the list's order. Empty: none, so it makes nothing. */
  on: readonly ImageModelKey[]
  /** The one it uses unless the task needs another. Undefined only when none is on. */
  default: ImageModelKey | undefined
  /** Each GPT Image model's quality and Nano Banana's size, for a picture whose call names none. */
  quality: Readonly<Record<GptImageKey, (typeof IMAGE_QUALITIES)[number]>>
  resolution: (typeof IMAGE_RESOLUTIONS)[number]
  /** The most pictures the brand makes in a day, cut-outs included. */
  perDay: number
}

const oneOf = <T extends string>(values: readonly T[], saved: unknown): T => values.find(v => v === saved) ?? values[0]!

/** What the brand's saved settings come to. Anything unset or unknown gets the usual value; a default that's off gives way to the first model that's on. */
export function imageChoices(saved: Readonly<Record<string, unknown>>): ImageChoices {
  const on = IMAGE_MODEL_KEYS.filter(k => (OFF_AT_FIRST.includes(k) ? saved[imageOnKey(k)] === 'on' : saved[imageOnKey(k)] !== 'off'))
  const picked = IMAGE_MODEL_KEYS.find(k => k === saved['im:default']) ?? FIRST_DEFAULT
  return {
    on, default: on.includes(picked) ? picked : on[0],
    quality: Object.fromEntries(GPT_IMAGE_KEYS.map(k => [k, oneOf(IMAGE_QUALITIES, saved[imageQualityKey(k)])])) as ImageChoices['quality'],
    resolution: oneOf(IMAGE_RESOLUTIONS, saved[imageQualityKey('nano')]),
    perDay: Number(oneOf(IMAGES_A_DAY, saved['im:day'])),
  }
}
/** A brand that never touched them. */
export const NO_IMAGE_CHOICES: ImageChoices = imageChoices({})
