// The image models `make_image` may call, one entry each: what the agent reads of it, its limits, its price and the body
// Cloudflare's `AI.run` takes for it. Adding a model is adding an entry here.
//
// Shapes: each model's page and input schema under https://developers.cloudflare.com/ai/models/ (read 2026-12-29).
// Prices, in micro-USD (pricing.ts prices the chat models). Two are paid by the picture:
// - Muse Image 2.0: "$0.01 per image", any size it makes, references free (the model's page).
// - FLUX 3.1: Cloudflare bills Black Forest Labs' own units, a cent each; its fast mode at 1K is $0.015 a picture,
//   references free (https://bfl.ai/pricing). Any larger size or the quality mode costs more, so both are fixed here, but
//   for an edit with a mask: it keeps the size of the picture it changes, and is billed "at the nearest tier" to it.
// Two are paid by the token (`TokenRates`, from each model's page), and booked from the usage their answer gives. The
// answer's schema promises none, so a picture that comes without it is booked at what was held for it (`worstMicro`):
// - GPT Image 2.6 Flare: the output tokens of OpenAI's cost table, which hold for a fixed quality at 1024x1024, 1536x1024
//   and 1024x1536 only, so only those are offered
//   (https://developers.openai.com/api/docs/guides/image-generation#calculating-costs).
// - Nano Banana 3: the output tokens of Google's table, by resolution alone, and an allowance for its thinking, which
//   can't be turned off or capped (https://ai.google.dev/gemini-api/docs/image-generation).
// RMBG 3.0, which `remove_background` calls, is "$0.018" per image (its page). It takes no prompt and makes one cut-out of
// one picture, so it's no entry of the list above: `CUTOUT_MODEL`.
// A prompt is held at a token a byte, and a reference at the most tokens either company states for one picture going in.
import { z } from 'zod'

export const IMAGE_MODEL_IDS = ['meta/muse-image-2.0', 'black-forest-labs/flux-3.1-image', 'openai/gpt-image-2.6-flare', 'google/nano-banana-3'] as const
export type ImageModelId = (typeof IMAGE_MODEL_IDS)[number]
export const DEFAULT_IMAGE_MODEL: ImageModelId = 'meta/muse-image-2.0'

/** The shapes a picture can be asked in; each model takes some of them. */
export const IMAGE_ASPECTS = ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '2:1', '1:2', '21:9', '3:1', '4:1', '1:4'] as const
export type ImageAspect = (typeof IMAGE_ASPECTS)[number]
export const IMAGE_QUALITIES = ['low', 'medium', 'high'] as const
export type ImageQuality = (typeof IMAGE_QUALITIES)[number]
export const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number]
export const IMAGE_BACKGROUNDS = ['transparent', 'opaque'] as const
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number]

/** The most pictures one call may ask for: the most Muse makes in one request. */
export const IMAGE_COUNT_MAX = 10

/** How a picture is asked for, beside its words. The last three only of a model that `takes` them. */
export interface ImageOptions {
  /** Absent: the first reference's own shape where the model can keep it, else square. */
  aspect?: ImageAspect
  quality?: ImageQuality
  resolution?: ImageResolution
  background?: ImageBackground
}
export interface ImageAsk extends ImageOptions {
  prompt: string
  /** The references as `data:` addresses, in the order the prompt names them. */
  references: readonly string[]
  /** What may change of the first reference, as a `data:` address: white may, black is kept. Only of a model that `takes` one. */
  mask?: string
}

/** Micro-USD a token, which is US dollars per million tokens. */
export interface TokenRates { textIn: number; imageIn: number; imageOut: number; textOut: number }

export interface ImageModel {
  id: ImageModelId
  /** Its name, as the Usage page shows it. */
  name: string
  /** What it's best at: its line in the tool's description. */
  best: string
  maxReferences: number
  /** The most references beside a mask, for a model that takes one. */
  maxWithMask?: number
  aspects: readonly ImageAspect[]
  takes: readonly ('quality' | 'resolution' | 'background' | 'mask')[]
  /** Whether an edit with no `aspect` keeps the first reference's own shape; if not, it's square. */
  keepsShape: boolean
  /** Whether one request makes several pictures. If not, each picture is a request of its own. */
  several: boolean
  /** What its tokens cost; null when a picture has one price. */
  rates: TokenRates | null
  /** The most one picture is taken to cost: what the gate holds for it, and its price when `rates` is null. `pixels`: the size of the picture a mask is for. */
  worstMicro(ask: ImageOptions & { prompt: string; references: number; pixels?: number }): number
  /** What `AI.run` is given; `n`: how many pictures this request makes (always 1 unless `several`). */
  body(ask: ImageAsk, n: number): Record<string, unknown>
}

/** Muse's sizes: about 2.4 megapixels, enough for a wide page's hero, at its one price. */
const MUSE_SIZES: Readonly<Record<ImageAspect, string>> = {
  '1:1': '1536x1536', '5:4': '1720x1376', '4:5': '1376x1720', '4:3': '1792x1344', '3:4': '1344x1792', '3:2': '1896x1264', '2:3': '1264x1896', '16:9': '2048x1152',
  '9:16': '1152x2048', '2:1': '2176x1088', '1:2': '1088x2176', '21:9': '2352x1008', '3:1': '2640x880', '4:1': '3040x760', '1:4': '760x3040',
}

/** FLUX's fast mode by the picture's megapixels (of 1,048,576), in micro-USD. */
const FLUX_TIERS: readonly (readonly [megapixels: number, micro: number])[] = [[1, 15_000], [2, 24_000], [4, 40_000], [8, 66_000], [12, 89_000], [16, 110_000]]
/** The price of the tier nearest this size; the dearer of two as near. */
const fluxMicro = (pixels: number) => FLUX_TIERS.reduce((best, tier) => (Math.abs(tier[0] - pixels / 1_048_576) <= Math.abs(best[0] - pixels / 1_048_576) ? tier : best))[1]

const GPT_RATES: TokenRates = { textIn: 5, imageIn: 8, imageOut: 30, textOut: 30 }
const GPT_SIZES: Partial<Record<ImageAspect, string>> = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' }
/** Output tokens by quality: square, then either oblong. */
const GPT_TOKENS: Readonly<Record<ImageQuality, readonly [number, number]>> = { low: [824, 664], medium: [1449, 1132], high: [1756, 1372] }

const NANO_RATES: TokenRates = { textIn: 1.5, imageIn: 1.5, imageOut: 30, textOut: 7.5 }
const NANO_TOKENS: Readonly<Record<ImageResolution, number>> = { '1K': 1120, '2K': 1680, '4K': 3780 }
/** Google gives no figure for what a picture's thinking comes to: this is ours, at its lowest level. */
const NANO_THINKING_TOKENS = 1000

/** The most tokens one reference comes to: OpenAI's last published rule for one going in, and Google's for one it enlarges. */
const GPT_REFERENCE_TOKENS = 6240
const NANO_REFERENCE_TOKENS = 1120

const worstOf = (rates: TokenRates, prompt: string, references: number, eachReference: number, imageOut: number, textOut = 0) =>
  Math.ceil(new TextEncoder().encode(prompt).length * rates.textIn + references * eachReference * rates.imageIn + imageOut * rates.imageOut + textOut * rates.textOut)

export const IMAGE_MODELS: Readonly<Record<ImageModelId, ImageModel>> = {
  'meta/muse-image-2.0': {
    id: 'meta/muse-image-2.0', name: 'Muse Image 2.0',
    best: 'the default, about 1 cent a picture: everyday product scenes and photoreal shots',
    maxReferences: 10, aspects: IMAGE_ASPECTS, takes: [], keepsShape: true, several: true, rates: null,
    worstMicro: () => 10_000,
    body: (ask, n) => ({
      prompt: ask.prompt, n, output_format: 'jpeg', size: ask.aspect !== undefined ? MUSE_SIZES[ask.aspect] : ask.references.length > 0 ? 'auto' : MUSE_SIZES['1:1'],
      ...(ask.references.length > 0 ? { images: ask.references } : {}),
    }),
  },
  'black-forest-labs/flux-3.1-image': {
    id: 'black-forest-labs/flux-3.1-image', name: 'FLUX 3.1',
    best: 'the one with a `mask`, which locks the product pixel for pixel (1.5 to 11 cents by the photo\'s size), and a second look for editorial or film-style photography (about 1.5 cents)',
    maxReferences: 10, maxWithMask: 9, aspects: ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '2:1', '1:2', '21:9'], takes: ['mask'], keepsShape: true, several: false, rates: null,
    worstMicro: ask => fluxMicro(ask.pixels ?? 0),
    body: ask => ({
      prompt: ask.prompt, mode: 'fast', aspect_ratio: ask.aspect ?? (ask.references.length > 0 ? 'match_first_image' : '1:1'),
      // What a mask keeps is the first picture's own pixels, which a JPEG would change again.
      ...(ask.mask === undefined ? { resolution: '1k', output_format: 'jpeg' } : { mask: ask.mask, resolution: 'match_first_image', output_format: 'png' }),
      ...(ask.references.length > 0 ? { images: ask.references } : {}),
    }),
  },
  'openai/gpt-image-2.6-flare': {
    id: 'openai/gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare',
    best: 'about 2 cents at low quality, more with references: a lot of text in the picture, and made objects on a transparent background',
    maxReferences: 16, aspects: ['1:1', '3:2', '2:3'], takes: ['quality', 'background'], keepsShape: false, several: false, rates: GPT_RATES,
    worstMicro: ask => worstOf(GPT_RATES, ask.prompt, ask.references, GPT_REFERENCE_TOKENS, GPT_TOKENS[ask.quality ?? 'low'][(ask.aspect ?? '1:1') === '1:1' ? 0 : 1]),
    body: ask => ({
      prompt: ask.prompt, quality: ask.quality ?? 'low', size: GPT_SIZES[ask.aspect ?? '1:1'], background: ask.background ?? 'auto', output_format: 'png',
      ...(ask.references.length > 0 ? { images: ask.references } : {}),
    }),
  },
  'google/nano-banana-3': {
    id: 'google/nano-banana-3', name: 'Nano Banana 3',
    best: 'about 4 cents at 1K: hard edits, scenes with many products, and up to 4K',
    maxReferences: 14, aspects: ['1:1', '5:4', '4:5', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9', '4:1', '1:4'], takes: ['resolution', 'background'], keepsShape: true, several: false, rates: NANO_RATES,
    worstMicro: ask => worstOf(NANO_RATES, ask.prompt, ask.references, NANO_REFERENCE_TOKENS, NANO_TOKENS[ask.resolution ?? '1K'], NANO_THINKING_TOKENS),
    body: ask => ({
      prompt: ask.prompt, resolution: ask.resolution ?? '1K', aspect_ratio: ask.aspect ?? (ask.references.length > 0 ? 'match_input_image' : '1:1'), thinking_level: 'medium',
      // Only PNG keeps a transparent background, and a 4K photo as PNG is many times its JPEG.
      ...(ask.background === 'transparent' ? { background: 'transparent', output_format: 'png' } : { background: ask.background ?? 'auto', output_format: 'jpg' }),
      ...(ask.references.length > 0 ? { image_input: ask.references } : {}),
    }),
  },
}

/** The ending of the files an ask makes: the format its body names. */
export const endingOf = (body: Record<string, unknown>): 'jpg' | 'png' => (body.output_format === 'png' ? 'png' : 'jpg')

/** The model `remove_background` calls: one picture in, its cut-out back as a transparent PNG. Its content checks stay off. */
export const CUTOUT_MODEL = {
  id: 'bria/rmbg-3.0', name: 'RMBG 3.0', micro: 18_000,
  body: (image: string): Record<string, unknown> => ({ image, visual_input_content_moderation: false }),
} as const

/** The name of the model with this id that makes or cuts out pictures, or undefined: any other model's id. */
export const imageModelName = (id: string): string | undefined =>
  id === CUTOUT_MODEL.id ? CUTOUT_MODEL.name : Object.hasOwn(IMAGE_MODELS, id) ? IMAGE_MODELS[id as ImageModelId].name : undefined

/** What a model's answer carries, bare or in Cloudflare's own envelope: one picture, or several with the first repeated as `image`. */
const PicturesSchema = z.object({ image: z.string().min(1), images: z.array(z.string().min(1)).optional() })
const AnswerSchema = z.union([z.object({ result: PicturesSchema }).transform(a => a.result), PicturesSchema])

/** The pictures' addresses in an answer (https or `data:`), or null for one that carries none. */
export function picturesOf(answer: unknown): string[] | null {
  const read = AnswerSchema.safeParse(answer)
  return read.success ? read.data.images ?? [read.data.image] : null
}

const tokens = z.int().nonnegative()
/** Usage as the Images API gives it; Cloudflare's own envelope names a `usage` too, without saying what is in it. */
const UsageSchema = z.object({
  input_tokens: tokens, output_tokens: tokens,
  input_tokens_details: z.object({ text_tokens: tokens, image_tokens: tokens }).optional(),
  output_tokens_details: z.object({ image_tokens: tokens }).optional(),
})
const WithUsageSchema = z.union([z.object({ usage: UsageSchema }), z.object({ result: z.object({ usage: UsageSchema }) }).transform(a => a.result)])

/** What an answer's own usage comes to, in micro-USD; null when it gives none. Tokens it doesn't tell apart are priced as the dearer kind. */
export function usageMicro(rates: TokenRates, answer: unknown): number | null {
  const read = WithUsageSchema.safeParse(answer)
  if (!read.success) return null
  const u = read.data.usage
  const input = u.input_tokens_details === undefined ? u.input_tokens * Math.max(rates.textIn, rates.imageIn)
    : u.input_tokens_details.text_tokens * rates.textIn + u.input_tokens_details.image_tokens * rates.imageIn
  const images = u.output_tokens_details?.image_tokens ?? u.output_tokens
  return Math.ceil(input + images * rates.imageOut + Math.max(0, u.output_tokens - images) * rates.textOut)
}
