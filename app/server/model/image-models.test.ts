// The image model table. Every price and limit is written here from OpenRouter's and the providers' pages (read 2026-12-30), never from the
// table. Ways it can fail, written first:
//  1. a price is under what the provider bills, so the brand's cap lets through more than it says;
//  2. a body has a field the model doesn't list on OpenRouter, or a value it doesn't take (refused, dropped, or it costs more);
//  3. an answer's pictures aren't read in one of the shapes it comes in, junk reads as a picture, or what it billed is
//     misread, so the wrong amount is booked;
//  4. a brand's photos or words go to a provider that may train on them;
//  5. Settings, Models says another name, price, default or daily limit than the one in force.
import { describe, expect, it } from 'vitest'
import { CUTOUT_FACTS, IMAGE_MODEL_FACTS, NO_IMAGE_CHOICES } from '../../shared/image-models.ts'
import { IMAGES_PER_DAY } from '../images/limits.ts'
import { billedMicro, DEFAULT_IMAGE_MODEL, IMAGE_ASPECTS, IMAGE_COUNT_MAX, IMAGE_MODEL_IDS, IMAGE_MODEL_OF, IMAGE_MODELS, IMAGE_QUALITIES, IMAGE_RESOLUTIONS, CUTOUT_MODEL, imageModelName, picturesOf } from './image-models.ts'

const MUSE = IMAGE_MODELS['meta/muse-image-2.0']
const FLUX = IMAGE_MODELS['black-forest-labs/flux-3.1-image']
const GPT = IMAGE_MODELS['openai/gpt-image-2.6-flare']
const SUNBURST = IMAGE_MODELS['openai/gpt-image-2.6-sunburst']
const SUNBURST_25 = IMAGE_MODELS['openai/gpt-image-2.5-sunburst']
const NANO = IMAGE_MODELS['google/nano-banana-3']
const VECTOR = IMAGE_MODELS['recraft/recraft-v4.1-vector']
const REFS = ['data:image/png;base64,AA==', 'data:image/png;base64,AQ==']
const SENT_REFS = REFS.map(url => ({ type: 'image_url', image_url: { url } }))
/** A first reference near 4:5. */
const first = { width: 1000, height: 1240 }

describe('prices (failure 1)', () => {
  it('Muse is 1 cent and FLUX 1.5 cents a picture, whatever is asked', () => {
    for (const references of [0, 10]) {
      expect(MUSE.worstMicro({ prompt: 'a mug', aspect: '16:9', references })).toBe(10_000)
      expect(FLUX.worstMicro({ prompt: 'a mug', aspect: '16:9', references })).toBe(15_000)
    }
  })
  it("GPT holds OpenAI's table for the quality and size, a token a byte of prompt at $5, and 6,821 tokens a reference at $8", () => {
    const hold = (over: object, prompt = 'mug') => GPT.worstMicro({ prompt, references: 0, ...over })
    // Low by default: $0.02472 square, $0.01992 oblong; medium $0.04347 and $0.03396; high $0.05268 and $0.04116.
    expect([hold({}), hold({ aspect: '3:2' }), hold({ aspect: '2:3' })]).toEqual([24_720 + 15, 19_920 + 15, 19_920 + 15])
    expect([hold({ quality: 'medium' }), hold({ quality: 'medium', aspect: '3:2' }), hold({ quality: 'high' }), hold({ quality: 'high', aspect: '2:3' })]).toEqual([43_470 + 15, 33_960 + 15, 52_680 + 15, 41_160 + 15])
    expect(hold({ references: 2 })).toBe(24_720 + 15 + 2 * 54_568)
    // Bytes, not characters: never under the tokens it can come to.
    expect(hold({}, '日本')).toBe(24_720 + 30)
  })
  // OpenAI's table, in US dollars: a 1024 square, then either oblong.
  it.each([
    ['2.6 Flare', GPT, [[0.02472, 0.01992], [0.04347, 0.03396], [0.05268, 0.04116], [0.09366, 0.07377], [0.21072, 0.16464]]],
    ['2.6 Sunburst', SUNBURST, [[0.02472, 0.01992], [0.04347, 0.03396], [0.05268, 0.04116], [0.09366, 0.07377], [0.21072, 0.16464]]],
    ['2.5 Sunburst', SUNBURST_25, [[0.00588, 0.00474], [0.01317, 0.01029], [0.05268, 0.04116], [0.09366, 0.07377], [0.21072, 0.16464]]],
  ] as const)('GPT Image %s holds what OpenAI charges at every quality and shape it offers, up to max', (_name, model, table) => {
    const hold = (over: object) => model.worstMicro({ prompt: 'mug', references: 0, ...over })
    expect(IMAGE_QUALITIES).toHaveLength(table.length)
    IMAGE_QUALITIES.forEach((quality, i) => {
      const [square, oblong] = table[i]!
      expect(model.aspects.map(aspect => hold({ quality, aspect })), quality).toEqual([square, oblong, oblong].map(usd => Math.round(usd * 1e6) + 15))
      expect(hold({ quality }), `${quality}, no shape named`).toBe(hold({ quality, aspect: '1:1' }))
    })
    expect(hold({ quality: 'max', references: 16 })).toBe(210_720 + 15 + 16 * 54_568)
  })
  it("Nano Banana holds Google's table for the resolution, 1,000 tokens of thinking at $7.50, and 1,120 a reference at $1.50", () => {
    const hold = (over: object) => NANO.worstMicro({ prompt: 'mugs', references: 0, ...over })
    expect([hold({}), hold({ resolution: '2K' }), hold({ resolution: '4K' })]).toEqual([33_600 + 7_500 + 6, 50_400 + 7_500 + 6, 113_400 + 7_500 + 6])
    expect(hold({ references: 14 })).toBe(33_600 + 7_500 + 6 + 23_520)
  })
  it('Recraft Vector is 8 cents a picture, whatever is asked', () => {
    for (const over of [{}, { aspect: '2:1' }, { colors: ['#1f4d3a'] }] as const) for (const references of [0, 1]) expect(VECTOR.worstMicro({ prompt: 'a leaf mark', references, ...over })).toBe(80_000)
  })
  it('what is booked is the cost the answer names, in micro-USD and rounded up; none when it names none', () => {
    const billed = (cost: unknown) => billedMicro({ data: [], usage: { prompt_tokens: 0, completion_tokens: 4175, total_tokens: 4175, cost } })
    // The second is what 4,175 tokens at Muse's listed price come to in floats; 0.07 times a million is 70000.00000000001.
    expect([billed(0.01), billed(4175 * 0.00000239520958083832), billed(0.07), billed(0.0112501), billed(0.0000001)]).toEqual([10_000, 10_000, 70_000, 11_251, 1])
    for (const none of [null, undefined, 0, -1, '0.01']) expect(billed(none), String(none)).toBeNull()
    for (const none of [null, {}, { data: [] }, { usage: null }, { usage: { total_tokens: 3 } }]) expect(billedMicro(none), JSON.stringify(none)).toBeNull()
  })
})

// The values each model lists at https://openrouter.ai/api/v1/images/models/<id>/endpoints.
describe('the request bodies (failure 2)', () => {
  it("Muse: one request for all the pictures, in a shape it lists, the nearest to the first reference's for an edit", () => {
    const listed = ['1:1', '1:2', '1:3', '1:4', '2:1', '2:3', '3:1', '2.35:1', '3:2', '3:4', '4:1', '4:3', '4:5', '5:2', '5:4', '5:7', '7:5', '9:16', '16:9', '9:19.5', '19.5:9', '9:20', '20:9', '9:21', '21:9']
    expect(MUSE.body({ prompt: 'p', references: [] }, 4)).toEqual({ model: 'meta/muse-image-2', prompt: 'p', n: 4, aspect_ratio: '1:1', output_format: 'jpeg', response_format: 'url', provider: { data_collection: 'deny' } })
    expect(MUSE.body({ prompt: 'p', references: REFS, first }, 1)).toEqual({ model: 'meta/muse-image-2', prompt: 'p', n: 1, aspect_ratio: '4:5', output_format: 'jpeg', response_format: 'url', provider: { data_collection: 'deny' }, input_references: SENT_REFS })
    expect(MUSE.several).toBe(true)
    expect(MUSE.aspects).toEqual(IMAGE_ASPECTS)
    for (const aspect of IMAGE_ASPECTS) expect(listed).toContain(MUSE.body({ prompt: 'p', aspect, references: REFS, first }, 1).aspect_ratio)
  })
  it("FLUX: the fast mode at 1K, in a shape its schema lists, the first reference's own for an edit", () => {
    const listed = ['21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2', '9:21']
    const plain = { model: 'black-forest-labs/flux-3-1-image', prompt: 'p', quality: 'low', resolution: '1K', output_format: 'jpeg', response_format: 'url', provider: { data_collection: 'deny' } }
    expect(FLUX.body({ prompt: 'p', references: [] }, 1)).toEqual({ ...plain, aspect_ratio: '1:1' })
    expect(FLUX.body({ prompt: 'p', references: REFS, first }, 1)).toEqual({ ...plain, aspect_ratio: '4:5', input_references: SENT_REFS })
    for (const aspect of FLUX.aspects) expect(listed).toContain(FLUX.body({ prompt: 'p', aspect, references: REFS, first }, 1).aspect_ratio)
  })
  it('GPT: low unless asked, at one of the three sizes its price is known for, as PNG, and transparent when asked', () => {
    const plain = { model: 'openai/gpt-image-2.6-flare', prompt: 'p', aspect_ratio: '1:1', output_format: 'png', response_format: 'url', provider: { data_collection: 'deny' } }
    expect(GPT.body({ prompt: 'p', references: [] }, 1)).toEqual({ ...plain, quality: 'low', background: 'auto' })
    expect(GPT.body({ prompt: 'p', references: REFS, first, quality: 'high', background: 'transparent' }, 1)).toEqual({ ...plain, quality: 'high', background: 'transparent', input_references: SENT_REFS })
    expect(GPT.aspects.map(aspect => GPT.body({ prompt: 'p', aspect, references: REFS }, 1).aspect_ratio)).toEqual(['1:1', '3:2', '2:3'])
  })
  it.each([SUNBURST, SUNBURST_25])('$name: the same request as Flare under its own id, at every quality it lists', model => {
    for (const quality of IMAGE_QUALITIES) {
      const ask = { prompt: 'p', references: REFS, first, quality, aspect: '2:3', background: 'transparent' } as const
      expect(['low', 'medium', 'high', 'xhigh', 'max']).toContain(quality)
      expect(model.body(ask, 1)).toEqual({ ...GPT.body(ask, 1), model: model.id })
    }
    expect(model.body({ prompt: 'p', references: [] }, 1)).toMatchObject({ model: model.id, quality: 'low', aspect_ratio: '1:1' })
  })
  it("Nano Banana: 1K unless asked, never 8K, no format it doesn't list, the nearest shape to the first reference's for an edit", () => {
    const listed = ['1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4', '8:1', '9:16', '16:9', '21:9']
    const plain = { model: 'google/gemini-nano-banana-3', prompt: 'p', response_format: 'url', provider: { data_collection: 'deny' } }
    expect(NANO.body({ prompt: 'p', references: [] }, 1)).toEqual({ ...plain, resolution: '1K', aspect_ratio: '1:1', background: 'auto' })
    expect(NANO.body({ prompt: 'p', references: REFS, first, resolution: '4K', background: 'transparent' }, 1)).toEqual({ ...plain, resolution: '4K', aspect_ratio: '4:5', background: 'transparent', input_references: SENT_REFS })
    for (const aspect of NANO.aspects) expect(listed).toContain(NANO.body({ prompt: 'p', aspect, references: [] }, 1).aspect_ratio)
    expect(IMAGE_RESOLUTIONS).toEqual(['1K', '2K', '4K'])
  })
  it("Recraft Vector: an SVG in a shape it lists, the nearest to the first reference's for an edit, and the colors as Recraft's own setting", () => {
    const listed = ['1:1', '2:1', '1:2', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', 'auto']
    const plain = { model: 'recraft/recraft-v4.1-vector', prompt: 'p', output_format: 'svg', response_format: 'url', provider: { data_collection: 'deny' } }
    expect(VECTOR.body({ prompt: 'p', references: [] }, 1)).toEqual({ ...plain, aspect_ratio: '1:1' })
    expect(VECTOR.body({ prompt: 'p', references: [REFS[0]!], first }, 1)).toEqual({ ...plain, aspect_ratio: '4:5', input_references: [SENT_REFS[0]] })
    expect(VECTOR.body({ prompt: 'p', references: [], colors: ['#1F4D3A', '#ff0009'] }, 1)).toEqual({
      ...plain, aspect_ratio: '1:1', provider: { data_collection: 'deny', options: { recraft: { controls: { colors: [{ rgb: [31, 77, 58] }, { rgb: [255, 0, 9] }] } } } },
    })
    for (const aspect of VECTOR.aspects) expect(listed).toContain(VECTOR.body({ prompt: 'p', aspect, references: [] }, 1).aspect_ratio)
    expect(IMAGE_MODEL_IDS.filter(id => IMAGE_MODELS[id].vector)).toEqual([VECTOR.id])
  })
  it('a brand\'s photos and words go only to providers that don\'t train on them: every model, plain, edit and masked, and the cut-out', () => {
    const mask = 'data:image/png;base64,Ag=='
    const bodies = [...Object.values(IMAGE_MODELS).flatMap(m => [{ references: [] }, { references: REFS, first }, { references: REFS, first, mask }].map(ask => m.body({ prompt: 'p', ...ask }, 1))), CUTOUT_MODEL.body(REFS[0]!)]
    expect(bodies).toHaveLength(22)
    for (const body of bodies) expect(body.provider, String(body.model)).toMatchObject({ data_collection: 'deny' })
  })
  it("the counts are the models' own limits, and only the models that have an option take it", () => {
    expect(IMAGE_COUNT_MAX).toBe(10)
    expect(IMAGE_MODEL_IDS.map(id => IMAGE_MODELS[id].maxReferences)).toEqual([10, 16, 16, 16, 14, 10, 1])
    expect(IMAGE_MODEL_IDS.map(id => IMAGE_MODELS[id].takes)).toEqual([['mask'], ['quality', 'background'], ['quality', 'background'], ['quality', 'background'], ['resolution', 'background'], [], ['colors']])
    expect([FLUX.several, GPT.several, SUNBURST.several, SUNBURST_25.several, NANO.several, VECTOR.several]).toEqual([false, false, false, false, false, false])
  })
})

describe('the answers (failure 3)', () => {
  it('reads one picture or several, by address or inline, in order', () => {
    expect(picturesOf({ created: 1, data: [{ url: 'https://a.example/1', media_type: 'image/png' }, { b64_json: 'AA==' }, { url: 'https://a.example/3' }] })).toEqual(['https://a.example/1', 'data:image/png;base64,AA==', 'https://a.example/3'])
    expect(picturesOf({ data: [{ media_type: 'image/png' }] })).toEqual([])
  })
  it('anything else carries no picture', () => {
    for (const junk of [null, undefined, 'x', {}, { data: null }, { data: 'x' }, { data: ['https://a.example/1'] }, { data: [{ url: 7 }] }, { data: [{ url: '' }] }, { image: 'https://a.example/1' }, []]) expect(picturesOf(junk), JSON.stringify(junk)).toBeNull()
  })
})

it('only the listed ids are image models', () => {
  for (const id of IMAGE_MODEL_IDS) expect(imageModelName(id)).toBe(IMAGE_MODELS[id].name)
  expect(imageModelName('recraft/remove-background')).toBe('Recraft Remove Background')
  for (const id of ['claude-sonnet-5-6', 'toString', '']) expect(imageModelName(id)).toBeUndefined()
})

describe('an edit with a mask', () => {
  const ask = { prompt: 'p', references: ['data:a'], mask: 'data:m', first: { width: 4000, height: 2000 } }
  it("goes to FLUX in the first picture's framing at the tier nearest its size, losslessly, and the other models have none", () => {
    expect(FLUX.body(ask, 1)).toEqual({
      model: 'black-forest-labs/flux-3-1-image', prompt: 'p', quality: 'low', aspect_ratio: 'auto', resolution: '2.5K', output_format: 'png', response_format: 'url',
      provider: { data_collection: 'deny', options: { 'black-forest-labs': { mask: 'data:m' } } }, input_references: [{ type: 'image_url', image_url: { url: 'data:a' } }],
    })
    expect(Object.values(IMAGE_MODELS).filter(m => m.takes.includes('mask')).map(m => [m.id, m.maxWithMask])).toEqual([['black-forest-labs/flux-3.1-image', 9]])
  })
  // Black Forest Labs' tiers: 1, 2, 4, 8, 12 and 16 megapixels, "billed at the nearest tier (for example, a 5 MP image is billed at the 2K price)".
  it.each([[0.4, 15_000], [1, 15_000], [1.4, 15_000], [1.6, 24_000], [5, 40_000], [7, 66_000], [12, 89_000], [16.8, 110_000]])('%f megapixels cost %i micro-USD', (mp, micro) => {
    expect(IMAGE_MODELS['black-forest-labs/flux-3.1-image'].worstMicro({ prompt: 'p', references: 1, first: { width: 1024, height: Math.round(mp * 1024) } })).toBe(micro)
  })
})

it('a cut-out is 1 cent, and its request is the picture alone', () => {
  expect(CUTOUT_MODEL.micro).toBe(10_000)
  expect(CUTOUT_MODEL.body('data:a')).toEqual({ model: 'recraft/remove-background', response_format: 'url', provider: { data_collection: 'deny' }, input_references: [{ type: 'image_url', image_url: { url: 'data:a' } }] })
})

describe('what Settings says of them (failure 5)', () => {
  /** A price as Settings writes it, in micro-USD: "$0.01", "from $0.015", "about $0.02". */
  const micro = (price: string) => Math.round(Number(/\$(\d+\.\d+)$/.exec(price)![1]) * 1_000_000)
  /** An "about" price in full, as Settings rounds it: to the cent, or to a tenth of one where it's under two cents. */
  const about = (real: number) => (real < 15_000 ? Math.round(real / 1000) * 1000 : Math.round(real / 10_000) * 10_000)
  const ask = { prompt: 'a mug on a shelf', references: 0 }
  it('names the same models in the same order, and the same one as the default', () => {
    expect(IMAGE_MODEL_FACTS.map(m => [m.id, m.name])).toEqual(IMAGE_MODEL_IDS.map(id => [id, IMAGE_MODELS[id].name]))
    expect(IMAGE_MODEL_FACTS.map(m => IMAGE_MODEL_OF[m.key])).toEqual(IMAGE_MODEL_IDS)
    expect(IMAGE_MODEL_OF[NO_IMAGE_CHOICES.default!]).toBe(DEFAULT_IMAGE_MODEL)
  })
  it('gives the price of a plain picture: to the cent where it says "about", exact where it does not', () => {
    for (const m of IMAGE_MODEL_FACTS) {
      const real = IMAGE_MODELS[m.id as keyof typeof IMAGE_MODELS].worstMicro(ask)
      expect(micro(m.price), `${m.id}: ${m.price}`).toBe(m.price.startsWith('about ') ? about(real) : real)
      expect(m.qualities?.[0]?.price ?? m.price).toBe(m.price)
    }
  })
  it('gives the price at each quality a model can be set to, to the cent, and exactly the qualities it takes', () => {
    const priced = IMAGE_MODEL_FACTS.filter(m => m.qualities)
    expect(priced.map(m => [m.key, m.qualities!.map(q => q.value)])).toEqual([...['gpt', 'sunburst', 'sunburst25'].map(k => [k, ['low', 'medium', 'high', 'xhigh', 'max']]), ['nano', ['1K', '2K', '4K']]])
    for (const m of priced) for (const q of m.qualities!) {
      const real = IMAGE_MODELS[IMAGE_MODEL_OF[m.key]].worstMicro({ ...ask, ...(m.key === 'nano' ? { resolution: q.value as '1K' } : { quality: q.value as 'low' }) })
      expect(micro(q.price), `${m.name} at ${q.label}`).toBe(about(real))
    }
  })
  it("says the cut-out's name and price, and the day's limit, as they are", () => {
    expect(CUTOUT_MODEL.name.startsWith(CUTOUT_FACTS.name)).toBe(true)
    expect(micro(CUTOUT_FACTS.price)).toBe(CUTOUT_MODEL.micro)
    expect(NO_IMAGE_CHOICES.perDay).toBe(IMAGES_PER_DAY)
  })
})
