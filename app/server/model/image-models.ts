// The image models `make_image` may call, one entry each: what the agent reads of it, its limits, its price and the body
// OpenRouter's Images API (`POST /api/v1/images`) takes for it. Adding a model is adding an entry here. Our own ids are kept
// apart from OpenRouter's: the file rows and the Usage page hold ours.
//
// Shapes: https://openrouter.ai/docs/guides/overview/multimodal/image-generation, and what each model takes and costs in
// https://openrouter.ai/api/v1/images/models/<its id>/endpoints (read 2026-12-30). A field a model doesn't list there may
// be dropped without a word, so none is sent and none is offered.
// Prices, in micro-USD (pricing.ts prices the chat models). A picture is booked at what OpenRouter says it billed
// (`billedMicro`). What is held for it first, and booked when the answer names no cost, is `worstMicro`:
// - Muse Image 2.0: "output_image" $0.01, any size it makes, references free.
// - FLUX 3.1: a price a picture by its size tier; the `low` quality is its fast mode. Held at Black Forest Labs' own prices
//   ($0.015 at 1K, https://bfl.ai/pricing), which OpenRouter's are three quarters of, in case it stops being cheaper.
// - GPT Image 2.6 Flare, 2.6 Sunburst and 2.5 Sunburst: $5 a million tokens of text in, $8 of pictures in, $30 out. The
//   output tokens are OpenAI's cost table, one for 2.6 and one for 2.5, which holds for a fixed quality at 1024x1024,
//   1536x1024 and 1024x1536 only, so only those are offered
//   (https://developers.openai.com/api/docs/guides/image-generation#calculating-costs).
// - Nano Banana 3: $1.50 a million tokens in, $30 of pictures out, $7.50 of text out (its entry in /api/v1/models). The
//   output tokens are Google's table, by resolution alone, and an allowance for its thinking, which has no setting here
//   (https://ai.google.dev/gemini-api/docs/image-generation).
// - Recraft V4.1 Vector: "output_image" $0.08, any shape, a reference free (read 2026-12-31). Its answer is an SVG.
// Recraft's background remover, which `remove_background` calls, is $0.01 a picture. It takes no prompt and makes one
// cut-out of one picture, so it's no entry of the list above: `CUTOUT_MODEL`.
// A prompt is held at a token a byte, and a reference at the most tokens either company states for one picture going in.
import { z } from 'zod'
import { IMAGE_QUALITIES, IMAGE_RESOLUTIONS, type ImageModelKey } from '../../shared/contract/settings-table.ts'
import type { PixelSize } from '../images/size.ts'

export const IMAGE_MODEL_IDS = ['black-forest-labs/flux-3.1-image', 'openai/gpt-image-2.6-flare', 'openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.5-sunburst', 'google/nano-banana-3', 'meta/muse-image-2.0', 'recraft/recraft-v4.1-vector'] as const
export type ImageModelId = (typeof IMAGE_MODEL_IDS)[number]
/** The default of a brand that chose none. */
export const DEFAULT_IMAGE_MODEL: ImageModelId = 'black-forest-labs/flux-3.1-image'
/** Each model's id by the short name its settings use. */
export const IMAGE_MODEL_OF: Readonly<Record<ImageModelKey, ImageModelId>> = {
  flux: IMAGE_MODEL_IDS[0], gpt: IMAGE_MODEL_IDS[1], sunburst: IMAGE_MODEL_IDS[2], sunburst25: IMAGE_MODEL_IDS[3], nano: IMAGE_MODEL_IDS[4], muse: IMAGE_MODEL_IDS[5], vector: IMAGE_MODEL_IDS[6],
}

/** The shapes a picture can be asked in; each model takes some of them. */
export const IMAGE_ASPECTS = ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '2:1', '1:2', '21:9', '3:1', '4:1', '1:4'] as const
export type ImageAspect = (typeof IMAGE_ASPECTS)[number]
export { IMAGE_QUALITIES, IMAGE_RESOLUTIONS }
export type ImageQuality = (typeof IMAGE_QUALITIES)[number]
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number]
export const IMAGE_BACKGROUNDS = ['transparent', 'opaque'] as const
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number]

/**
 * How a model's requests reach OpenRouter: through the house AI Gateway, which holds the key, or straight to it over the
 * account's public egress, with a key of the Worker's own (egress/gateway.ts `imageUpstream` says why one model needs that).
 */
export type ImageRoute = 'gateway' | 'direct'

/** The most pictures one call may ask for: the most Muse makes in one request. */
export const IMAGE_COUNT_MAX = 10

/** How a picture is asked for, beside its words. All but `aspect` only of a model that `takes` them. */
export interface ImageOptions {
  /** Absent: the model's nearest shape to the first reference's where it `keepsShape`, else square. */
  aspect?: ImageAspect
  quality?: ImageQuality
  resolution?: ImageResolution
  background?: ImageBackground
  /** The colors to draw it in, each as `#rrggbb`. */
  colors?: readonly string[]
}
export interface ImageAsk extends ImageOptions {
  prompt: string
  /** The references as `data:` addresses, in the order the prompt names them. */
  references: readonly string[]
  /** What may change of the first reference, as a `data:` address: white may, black is kept. Only of a model that `takes` one. */
  mask?: string
  /** The first reference's size, where it can be read. */
  first?: PixelSize
}

export interface ReferenceSize { minEdge: number; maxPixels: number }

export interface ImageModel {
  id: ImageModelId
  /** Its name, as the Usage page shows it. */
  name: string
  /** What the agent's words call it. */
  short: string
  /** What it's best at and costs: its line in the tool's description. */
  best: string
  maxReferences: number
  /** The most references beside a mask, for a model that takes one. */
  maxWithMask?: number
  /** The size each reference must have, for a model that lists limits: pixels on its shorter side at least, and in all at most. */
  referenceSize?: ReferenceSize
  aspects: readonly ImageAspect[]
  takes: readonly ('quality' | 'resolution' | 'background' | 'mask' | 'colors')[]
  /** Whether an edit with no `aspect` takes the shape nearest to the first reference's; if not, it's square. */
  keepsShape: boolean
  /** Whether one request makes several pictures. If not, each picture is a request of its own. */
  several: boolean
  /** Its pictures are SVG files, which are cleaned before they're kept (images/make.ts); no other model's SVG is kept. */
  vector?: true
  route: ImageRoute
  /** How long one request may take at each quality, for a model that needs over the usual `IMAGE_CALL_MS` at some. */
  requestMs?: Readonly<Record<ImageQuality, number>>
  /** The most one picture is taken to cost: what the gate holds for it, and its price when an answer names none. `first`: only for an edit with a mask. */
  worstMicro(ask: ImageOptions & { prompt: string; references: number; first?: PixelSize }): number
  /** The request's body; `n`: how many pictures it makes (always 1 unless `several`). */
  body(ask: ImageAsk, n: number): Record<string, unknown>
}

/**
 * What every request says. The pictures are asked for by address, to hold fewer bytes at once; a provider that keeps
 * nothing answers inline all the same (`picturesOf` reads both).
 * `data_collection: 'deny'`: only a provider that doesn't train on what it's sent, which is a brand's own photos and words
 * (https://openrouter.ai/docs/guides/routing/provider-selection). It may still keep them for a while: the stricter `zdr`
 * would leave most of these models with no provider (https://openrouter.ai/api/v1/endpoints/zdr, read 2026-12-30).
 */
const request = (model: string, references: readonly string[], { provider, ...rest }: Record<string, unknown> & { provider?: { options: Record<string, unknown> } }): Record<string, unknown> => ({
  model, response_format: 'url', ...rest, provider: { ...provider, data_collection: 'deny' },
  ...(references.length > 0 ? { input_references: references.map(url => ({ type: 'image_url', image_url: { url } })) } : {}),
})

const ratioOf = (aspect: ImageAspect): number => {
  const [w, h] = aspect.split(':').map(Number) as [number, number]
  return w / h
}
/** The shape asked for, else the nearest one to the first reference's (no model takes "the same as the input"), else square. */
const aspectOf = (ask: ImageAsk, from: readonly ImageAspect[]): ImageAspect => {
  if (ask.aspect !== undefined || ask.first === undefined) return ask.aspect ?? '1:1'
  const shape = ask.first.width / ask.first.height
  const off = (aspect: ImageAspect) => Math.abs(Math.log(ratioOf(aspect) / shape))
  return from.reduce((best, aspect) => (off(aspect) < off(best) ? aspect : best))
}

/** FLUX's size tiers: megapixels (of 1,048,576), OpenRouter's name, and the fast mode's price in micro-USD. */
const FLUX_TIERS = [[1, '1K', 15_000], [2, '1.5K', 24_000], [4, '2K', 40_000], [8, '2.5K', 66_000], [12, '3.5K', 89_000], [16, '4K', 110_000]] as const
/** The tier nearest this size; the dearer of two as near. 1K for a picture that isn't one's masked edit. */
const fluxTier = (size: PixelSize | undefined) => {
  const off = (tier: (typeof FLUX_TIERS)[number]) => Math.abs(tier[0] - (size === undefined ? 0 : size.width * size.height / 1_048_576))
  const [, resolution, micro] = FLUX_TIERS.reduce<(typeof FLUX_TIERS)[number]>((best, tier) => (off(tier) <= off(best) ? tier : best), FLUX_TIERS[0])
  return { resolution, micro }
}

const FLUX_ASPECTS: readonly ImageAspect[] = ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '2:1', '1:2', '21:9']
const NANO_ASPECTS: readonly ImageAspect[] = ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9', '4:1', '1:4']

const VECTOR_ASPECTS: readonly ImageAspect[] = ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '2:1', '1:2']
/** A color as Recraft's `controls` take it (https://www.recraft.ai/docs/api-reference/endpoints#controls). */
const rgbOf = (hex: string) => ({ rgb: [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) })

/** Micro-USD a token, which is US dollars per million tokens. */
interface TokenRates { textIn: number; imageIn: number; imageOut: number; textOut: number }

const GPT_RATES: TokenRates = { textIn: 5, imageIn: 8, imageOut: 30, textOut: 30 }
/** Output tokens by quality: square, then either oblong. The two versions differ at low and medium only. */
type GptTokens = Readonly<Record<ImageQuality, readonly [number, number]>>
const GPT_26_TOKENS: GptTokens = { low: [824, 664], medium: [1449, 1132], high: [1756, 1372], xhigh: [3122, 2459], max: [7024, 5488] }
const GPT_25_TOKENS: GptTokens = { ...GPT_26_TOKENS, low: [196, 158], medium: [439, 343] }
/**
 * OpenAI only says a complex prompt "may take up to 2 minutes". Measured by others for a 1024 square: Flare 10 seconds at
 * high, 23 at xhigh and 41 at max; Sunburst 50, 82 and 135 to 166. A request cut short is paid for and lost, so each has room.
 */
const FLARE_MS = { low: 60_000, medium: 60_000, high: 60_000, xhigh: 120_000, max: 120_000 } as const
const SUNBURST_MS = { low: 60_000, medium: 120_000, high: 120_000, xhigh: 240_000, max: 240_000 } as const

const NANO_RATES: TokenRates = { textIn: 1.5, imageIn: 1.5, imageOut: 30, textOut: 7.5 }
const NANO_TOKENS: Readonly<Record<ImageResolution, number>> = { '1K': 1120, '2K': 1680, '4K': 3780 }
/** Google gives no figure for what a picture's thinking comes to: this is ours, at its lowest level. */
const NANO_THINKING_TOKENS = 1000

/**
 * The most tokens one reference comes to: Google's figure for one it enlarges, and an estimate for GPT Image, as OpenAI gives none
 * for these models. It's the most its last published rule (GPT Image 1) comes to: 6,240, and 65 with 129 for each of 4 tiles.
 */
const GPT_REFERENCE_TOKENS = 6821
const NANO_REFERENCE_TOKENS = 1120

const worstOf = (rates: TokenRates, prompt: string, references: number, eachReference: number, imageOut: number, textOut = 0) =>
  Math.ceil(new TextEncoder().encode(prompt).length * rates.textIn + references * eachReference * rates.imageIn + imageOut * rates.imageOut + textOut * rates.textOut)

/** A GPT Image model: they take the same request and differ in their words, their tokens and how long they take. */
const gptImage = (m: Pick<ImageModel, 'id' | 'name' | 'best'> & { requestMs: Readonly<Record<ImageQuality, number>> }, tokens: GptTokens): ImageModel => ({
  ...m, short: m.name,
  maxReferences: 16, aspects: ['1:1', '3:2', '2:3'], takes: ['quality', 'background'], keepsShape: false, several: false, route: 'gateway',
  worstMicro: ask => worstOf(GPT_RATES, ask.prompt, ask.references, GPT_REFERENCE_TOKENS, tokens[ask.quality ?? 'low'][(ask.aspect ?? '1:1') === '1:1' ? 0 : 1]),
  // At these three shapes and no `size`, the pictures are the three sizes above.
  body: ask => request(m.id, ask.references, {
    prompt: ask.prompt, quality: ask.quality ?? 'low', aspect_ratio: ask.aspect ?? '1:1', background: ask.background ?? 'auto', output_format: 'png',
  }),
})

export const IMAGE_MODELS: Readonly<Record<ImageModelId, ImageModel>> = {
  'black-forest-labs/flux-3.1-image': {
    id: 'black-forest-labs/flux-3.1-image', name: 'FLUX 3.1', short: 'FLUX',
    best: 'about 1 cent a picture: everyday product scenes, photoreal shots and editorial or film-style photography; and the one with a `mask`, which locks the product as it is in the photo (1.5 to 11 cents by the photo\'s size)',
    maxReferences: 10, maxWithMask: 9, referenceSize: { minEdge: 256, maxPixels: 16_777_216 }, aspects: FLUX_ASPECTS, takes: ['mask'], keepsShape: true, several: false, route: 'gateway',
    worstMicro: ask => fluxTier(ask.first).micro,
    body: ask => request('black-forest-labs/flux-3-1-image', ask.references, {
      prompt: ask.prompt, quality: 'low',
      // What a mask keeps is the first picture's own pixels, which a JPEG would change again. `auto` takes that picture's framing.
      ...(ask.mask === undefined ? { resolution: '1K', aspect_ratio: aspectOf(ask, FLUX_ASPECTS), output_format: 'jpeg' }
        : { resolution: fluxTier(ask.first).resolution, aspect_ratio: 'auto', output_format: 'png', provider: { options: { 'black-forest-labs': { mask: ask.mask } } } }),
    }),
  },
  'openai/gpt-image-2.6-flare': gptImage({
    id: 'openai/gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', requestMs: FLARE_MS,
    best: 'about 2 cents at low quality, more with references: fast; words in the picture, a designed ad or layout, and made objects on a transparent background',
  }, GPT_26_TOKENS),
  'openai/gpt-image-2.6-sunburst': gptImage({
    id: 'openai/gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', requestMs: SUNBURST_MS,
    best: 'about 2 cents at low quality and 21 at max, more with references: complex layouts and fine detail, for a top-end picture where cost matters less; slow, up to 4 minutes at xhigh or max',
  }, GPT_26_TOKENS),
  'openai/gpt-image-2.5-sunburst': gptImage({
    id: 'openai/gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', requestMs: SUNBURST_MS,
    best: 'about 0.6 cents at low quality and 21 at max, more with references: leads blind tests on commercial design, text and edits over several rounds; slow, up to 4 minutes at xhigh or max',
  }, GPT_25_TOKENS),
  'google/nano-banana-3': {
    id: 'google/nano-banana-3', name: 'Nano Banana 3', short: 'Nano Banana',
    best: 'about 4 cents at 1K: hard edits, scenes with many products, full-width heroes, 4:1 and 1:4, and up to 4K',
    maxReferences: 14, aspects: NANO_ASPECTS, takes: ['resolution', 'background'], keepsShape: true, several: false, route: 'gateway',
    worstMicro: ask => worstOf(NANO_RATES, ask.prompt, ask.references, NANO_REFERENCE_TOKENS, NANO_TOKENS[ask.resolution ?? '1K'], NANO_THINKING_TOKENS),
    body: ask => request('google/gemini-nano-banana-3', ask.references, {
      prompt: ask.prompt, resolution: ask.resolution ?? '1K', aspect_ratio: aspectOf(ask, NANO_ASPECTS), background: ask.background ?? 'auto',
    }),
  },
  'meta/muse-image-2.0': {
    id: 'meta/muse-image-2.0', name: 'Muse Image 2.0', short: 'Muse',
    best: 'about 1 cent a picture: everyday product scenes and photoreal shots, and the one that makes 3:1',
    maxReferences: 10, aspects: IMAGE_ASPECTS, takes: [], keepsShape: true, several: true, route: 'direct',
    worstMicro: () => 10_000,
    body: (ask, n) => request('meta/muse-image-2', ask.references, { prompt: ask.prompt, n, aspect_ratio: aspectOf(ask, IMAGE_ASPECTS), output_format: 'jpeg' }),
  },
  'recraft/recraft-v4.1-vector': {
    id: 'recraft/recraft-v4.1-vector', name: 'Recraft V4.1 Vector', short: 'Recraft Vector',
    best: 'about 8 cents a picture: logos, icons and simple marks as an SVG file, sharp at any size and drawn in the `colors` you pass; not for photos or product scenes',
    // The most pixels are Recraft's own limit for a picture going in (https://www.recraft.ai/docs/api-reference/appendix#input-images).
    maxReferences: 1, referenceSize: { minEdge: 256, maxPixels: 16_000_000 }, aspects: VECTOR_ASPECTS, takes: ['colors'], keepsShape: true, several: false, vector: true, route: 'gateway',
    worstMicro: () => 80_000,
    body: ask => request('recraft/recraft-v4.1-vector', ask.references, {
      prompt: ask.prompt, aspect_ratio: aspectOf(ask, VECTOR_ASPECTS), output_format: 'svg',
      ...(ask.colors === undefined ? {} : { provider: { options: { recraft: { controls: { colors: ask.colors.map(rgbOf) } } } } }),
    }),
  },
}

/** The ending of the files an ask makes: the format its body names, or PNG when its model takes none. */
export const endingOf = (body: Record<string, unknown>): 'jpg' | 'png' | 'svg' => (body.output_format === 'jpeg' ? 'jpg' : body.output_format === 'svg' ? 'svg' : 'png')

/** The model `remove_background` calls: one picture in, its cut-out back as a transparent PNG. */
export const CUTOUT_MODEL = {
  id: 'recraft/remove-background', name: 'Recraft Remove Background', micro: 10_000, route: 'gateway',
  body: (image: string): Record<string, unknown> => request('recraft/remove-background', [image], {}),
} as const

/** The name of the model with this id that makes or cuts out pictures, or undefined: any other model's id. */
export const imageModelName = (id: string): string | undefined =>
  id === CUTOUT_MODEL.id ? CUTOUT_MODEL.name : Object.hasOwn(IMAGE_MODELS, id) ? IMAGE_MODELS[id as ImageModelId].name : undefined

const AnswerSchema = z.object({ data: z.array(z.object({ url: z.string().min(1).optional(), b64_json: z.string().min(1).optional() })) })

/** The pictures' addresses in an answer (https or `data:`), or null for one that isn't an answer. */
export function picturesOf(answer: unknown): string[] | null {
  const read = AnswerSchema.safeParse(answer)
  // An inline picture's type may be missing. It's read from the bytes when the picture is kept, so any will do here.
  return read.success ? read.data.data.flatMap(p => p.url ?? (p.b64_json === undefined ? [] : `data:image/png;base64,${p.b64_json}`)) : null
}

const BilledSchema = z.object({ usage: z.object({ cost: z.number().positive() }) })

/** What OpenRouter says it billed for an answer (`usage.cost`, in US dollars), in micro-USD, rounded up; null when it names none. */
export function billedMicro(answer: unknown): number | null {
  const read = BilledSchema.safeParse(answer)
  // Twelve digits: past them is what a dollar amount picks up on its way through a float, which would round 0.07 up.
  return read.success ? Math.ceil(Number((read.data.usage.cost * 1_000_000).toPrecision(12))) : null
}
