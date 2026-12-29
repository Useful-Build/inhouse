// The image model table. Every price and limit is written here from the providers' pages (read 2026-12-29), never from the
// table. Ways it can fail, written first:
//  1. a price is under what the provider bills, so the brand's cap lets through more than it says;
//  2. a body has a field the model's schema refuses, or a size it doesn't take (each request is refused, or costs more);
//  3. an answer's pictures aren't read in one of the shapes it comes in, or junk reads as a picture.
import { describe, expect, it } from 'vitest'
import { IMAGE_ASPECTS, IMAGE_COUNT_MAX, IMAGE_MODEL_IDS, IMAGE_MODELS, IMAGE_RESOLUTIONS, CUTOUT_MODEL, imageModelName, picturesOf, usageMicro } from './image-models.ts'

const MUSE = IMAGE_MODELS['meta/muse-image-2.0']
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const GPT = IMAGE_MODELS['openai/gpt-image-2.6-flare']
const NANO = IMAGE_MODELS['google/nano-banana-3']
const REFS = ['data:image/png;base64,AA==', 'data:image/png;base64,AQ==']

describe('prices (failure 1)', () => {
  it('Muse is 1 cent and FLUX 1.5 cents a picture, whatever is asked', () => {
    for (const references of [0, 10]) {
      expect(MUSE.worstMicro({ prompt: 'a mug', aspect: '16:9', references })).toBe(10_000)
      expect(FLUX.worstMicro({ prompt: 'a mug', aspect: '16:9', references })).toBe(15_000)
    }
    expect([MUSE.rates, FLUX.rates]).toEqual([null, null])
  })
  it("GPT holds OpenAI's table for the quality and size, a token a byte of prompt at $5, and 6,240 tokens a reference at $8", () => {
    const hold = (over: object, prompt = 'mug') => GPT.worstMicro({ prompt, references: 0, ...over })
    // Low by default: $0.02472 square, $0.01992 oblong; medium $0.04347 and $0.03396; high $0.05268 and $0.04116.
    expect([hold({}), hold({ aspect: '3:2' }), hold({ aspect: '2:3' })]).toEqual([24_720 + 15, 19_920 + 15, 19_920 + 15])
    expect([hold({ quality: 'medium' }), hold({ quality: 'medium', aspect: '3:2' }), hold({ quality: 'high' }), hold({ quality: 'high', aspect: '2:3' })]).toEqual([43_470 + 15, 33_960 + 15, 52_680 + 15, 41_160 + 15])
    expect(hold({ references: 2 })).toBe(24_720 + 15 + 99_840)
    // Bytes, not characters: never under the tokens it can come to.
    expect(hold({}, '日本')).toBe(24_720 + 30)
  })
  it("Nano Banana holds Google's table for the resolution, 1,000 tokens of thinking at $7.50, and 1,120 a reference at $1.50", () => {
    const hold = (over: object) => NANO.worstMicro({ prompt: 'mugs', references: 0, ...over })
    expect([hold({}), hold({ resolution: '2K' }), hold({ resolution: '4K' })]).toEqual([33_600 + 7_500 + 6, 50_400 + 7_500 + 6, 113_400 + 7_500 + 6])
    expect(hold({ references: 14 })).toBe(33_600 + 7_500 + 6 + 23_520)
  })
  it("a told usage is priced at the model's own rates; kinds it doesn't tell apart at the dearer one", () => {
    const usage = { input_tokens: 1_050, input_tokens_details: { text_tokens: 50, image_tokens: 1_000 }, output_tokens: 824 }
    expect(usageMicro(GPT.rates!, { image: 'x', usage })).toBe(250 + 8_000 + 24_720)
    expect(usageMicro(GPT.rates!, { state: 'Completed', result: { image: 'x', usage: { input_tokens: 1_050, output_tokens: 824 } } })).toBe(8_400 + 24_720)
    expect(usageMicro(NANO.rates!, { usage: { input_tokens: 101, output_tokens: 1_320, output_tokens_details: { image_tokens: 1_120 } } })).toBe(152 + 33_600 + 1_500)
    for (const none of [null, { image: 'x' }, { usage: {} }, { usage: { input_tokens: -1, output_tokens: 5 } }, { usage: { input_tokens: '9', output_tokens: 5 } }]) expect(usageMicro(GPT.rates!, none), JSON.stringify(none)).toBeNull()
  })
})

describe('the request bodies (failure 2)', () => {
  it('Muse: one request for all the pictures, at a size in its range for every shape, its own choice of size for an edit', () => {
    expect(MUSE.body({ prompt: 'p', references: [] }, 4)).toEqual({ prompt: 'p', n: 4, size: '1536x1536', output_format: 'jpeg' })
    expect(MUSE.body({ prompt: 'p', references: REFS }, 1)).toEqual({ prompt: 'p', n: 1, size: 'auto', output_format: 'jpeg', images: REFS })
    expect(MUSE.several).toBe(true)
    expect(MUSE.aspects).toEqual(IMAGE_ASPECTS)
    for (const aspect of IMAGE_ASPECTS) {
      const [w, h] = String(MUSE.body({ prompt: 'p', aspect, references: [] }, 1).size).split('x').map(Number) as [number, number]
      const [aw, ah] = aspect.split(':').map(Number) as [number, number]
      expect(w / h, aspect).toBeCloseTo(aw / ah, 5)
      expect(w * h, aspect).toBeGreaterThanOrEqual(262_144)
      expect(w * h, aspect).toBeLessThanOrEqual(4_608_000)
    }
  })
  it("FLUX: the fast mode at 1K, in a shape its schema lists, the first reference's own for an edit", () => {
    const listed = ['21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2', '9:21']
    expect(FLUX.body({ prompt: 'p', references: [] }, 1)).toEqual({ prompt: 'p', mode: 'fast', resolution: '1k', output_format: 'jpeg', aspect_ratio: '1:1' })
    expect(FLUX.body({ prompt: 'p', references: REFS }, 1)).toEqual({ prompt: 'p', mode: 'fast', resolution: '1k', output_format: 'jpeg', aspect_ratio: 'match_first_image', images: REFS })
    for (const aspect of FLUX.aspects) expect(listed).toContain(FLUX.body({ prompt: 'p', aspect, references: REFS }, 1).aspect_ratio)
  })
  it('GPT: low unless asked, at one of the three sizes its price is known for, as PNG, and transparent when asked', () => {
    expect(GPT.body({ prompt: 'p', references: [] }, 1)).toEqual({ prompt: 'p', quality: 'low', size: '1024x1024', background: 'auto', output_format: 'png' })
    expect(GPT.body({ prompt: 'p', references: REFS, quality: 'high', background: 'transparent' }, 1)).toEqual({ prompt: 'p', quality: 'high', size: '1024x1024', background: 'transparent', output_format: 'png', images: REFS })
    expect(GPT.aspects.map(aspect => GPT.body({ prompt: 'p', aspect, references: REFS }, 1).size)).toEqual(['1024x1024', '1536x1024', '1024x1536'])
  })
  it("Nano Banana: 1K unless asked, never 8K and never a search, a PNG only for a transparent background, the reference's own shape for an edit", () => {
    const listed = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '1:8', '4:1', '8:1']
    expect(NANO.body({ prompt: 'p', references: [] }, 1)).toEqual({ prompt: 'p', resolution: '1K', aspect_ratio: '1:1', thinking_level: 'medium', background: 'auto', output_format: 'jpg' })
    expect(NANO.body({ prompt: 'p', references: REFS, resolution: '4K', background: 'transparent' }, 1)).toEqual({ prompt: 'p', resolution: '4K', aspect_ratio: 'match_input_image', thinking_level: 'medium', background: 'transparent', output_format: 'png', image_input: REFS })
    for (const aspect of NANO.aspects) expect(listed).toContain(NANO.body({ prompt: 'p', aspect, references: [] }, 1).aspect_ratio)
    expect(IMAGE_RESOLUTIONS).toEqual(['1K', '2K', '4K'])
  })
  it("the counts are the models' own limits, and only the models that have an option take it", () => {
    expect(IMAGE_COUNT_MAX).toBe(10)
    expect(IMAGE_MODEL_IDS.map(id => IMAGE_MODELS[id].maxReferences)).toEqual([10, 10, 16, 14])
    expect(IMAGE_MODEL_IDS.map(id => IMAGE_MODELS[id].takes)).toEqual([[], ['mask'], ['quality', 'background'], ['resolution', 'background']])
    expect([FLUX.several, GPT.several, NANO.several]).toEqual([false, false, false])
  })
})

describe('the answers (failure 3)', () => {
  it('reads one picture or several, bare or in the envelope, in order', () => {
    expect(picturesOf({ image: 'https://a.example/1' })).toEqual(['https://a.example/1'])
    expect(picturesOf({ state: 'Completed', result: { image: 'https://a.example/1', images: ['https://a.example/1', 'https://a.example/2'] } })).toEqual(['https://a.example/1', 'https://a.example/2'])
  })
  it('anything else carries no picture', () => {
    for (const junk of [null, undefined, 'x', {}, { image: '' }, { image: 7 }, { result: {} }, { result: { images: ['https://a.example/1'] } }, []]) expect(picturesOf(junk), JSON.stringify(junk)).toBeNull()
  })
})

it('only the four ids are image models', () => {
  for (const id of IMAGE_MODEL_IDS) expect(imageModelName(id)).toBe(IMAGE_MODELS[id].name)
  expect(imageModelName('bria/rmbg-3.0')).toBe('RMBG 3.0')
  for (const id of ['claude-sonnet-5-6', 'toString', '']) expect(imageModelName(id)).toBeUndefined()
})

describe('an edit with a mask', () => {
  const ask = { prompt: 'p', references: ['data:a'], mask: 'data:m' }
  it("goes to FLUX at the first picture's own size, losslessly, and the other models have none", () => {
    expect(IMAGE_MODELS['black-forest-labs/flux-3.1-image'].body(ask, 1)).toEqual({ prompt: 'p', mode: 'fast', images: ['data:a'], mask: 'data:m', aspect_ratio: 'match_first_image', resolution: 'match_first_image', output_format: 'png' })
    expect(Object.values(IMAGE_MODELS).filter(m => m.takes.includes('mask')).map(m => [m.id, m.maxWithMask])).toEqual([['black-forest-labs/flux-3.1-image', 9]])
  })
  // Black Forest Labs' tiers: 1, 2, 4, 8, 12 and 16 megapixels, "billed at the nearest tier (for example, a 5 MP image is billed at the 2K price)".
  it.each([[0.4, 15_000], [1, 15_000], [1.4, 15_000], [1.6, 24_000], [5, 40_000], [7, 66_000], [12, 89_000], [16.8, 110_000]])('%f megapixels cost %i micro-USD', (mp, micro) => {
    expect(IMAGE_MODELS['black-forest-labs/flux-3.1-image'].worstMicro({ prompt: 'p', references: 1, pixels: Math.round(mp * 1_048_576) })).toBe(micro)
  })
})

it("a cut-out is 1.8 cents, and its content checks stay off", () => {
  expect(CUTOUT_MODEL.micro).toBe(18_000)
  expect(CUTOUT_MODEL.body('data:a')).toEqual({ image: 'data:a', visual_input_content_moderation: false })
})
