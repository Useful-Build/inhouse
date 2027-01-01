// `make_image`'s handler: what a call may ask, and what the agent reads back. Ways it can fail, written first:
//  - it runs with the Admin's switch off, or the switch isn't read again on each call;
//  - an option a model doesn't have is dropped in silence, so the picture isn't what was asked and still costs;
//  - the result carries a picture, an address, or a path the agent can't open; a failed picture isn't named;
//  - a refusal reads as a picture made, or leaves the agent with nothing to tell the person;
//  - a model an Admin turned off is used, or another takes its place in silence; the brand's default or quality is lost, or
//    overrides what the call asked for;
//  - the list offers a model or an option nobody can use, or a brand that chose nothing reads other words than before;
//  - a refused prompt is offered as one to try again.
// And `show_images`': an empty list or an unknown word is taken; a refusal reads as a choice made, or doesn't say which picture;
// the switch for making images holds back a choice among the agent's own pictures.
import { describe, expect, it } from 'vitest'
import type { ImageNotMade } from '../../../../shared/contract/images.ts'
import type { ImagesChosen } from '../../../do/brand-agent/ports.ts'
import type { ChoiceRefused } from '../../../images/choose.ts'
import type { ImagesAsk, ImagesMade, ImagesRefused } from '../../../images/make.ts'
import { dataOf } from '../../server/test-support.ts'
import type { ImageScope, ToolDeps, ToolScope } from '../../server/tool.ts'
import { z } from 'zod'
import { IMAGE_MODEL_KEYS } from '../../../../shared/contract/settings-table.ts'
import { NO_IMAGE_CHOICES, imageChoices, type ImageChoices } from '../../../../shared/image-models.ts'
import { INHOUSE_TOOLS, makeImageWords } from '../../registry.ts'
import { makeImage, makeImageInput, MakeImageInputSchema, removeBackground, RemoveBackgroundInputSchema, showImages, ShowImagesInputSchema } from './index.ts'

const SCOPE: ToolScope = { memberId: 'm_sam', chatId: 'c_1', runId: 'r_1', turnId: 't_1', nowMs: 1, requestId: 'req-1' }
const REF = `f_${'A'.repeat(22)}`
const FLUX = 'black-forest-labs/flux-3.1-image'
const failed = (n: number, why: ImageNotMade, input?: string) => ({ n, name: `mug-abc123-${n}`, why, ...(input === undefined ? {} : { input }) })
const made = (n: number) => ({ fileId: `f_${n}`, name: `mug-abc123-${n}.jpg`, bytes: 204_800, contentType: 'image/jpeg' })

function door(result: ImagesMade | ImagesRefused = { made: [made(1)], failed: [] }, choices: ImageChoices | null = NO_IMAGE_CHOICES) {
  const asks: { scope: ImageScope; ask: ImagesAsk }[] = []
  const cuts: (readonly string[])[] = []
  const cutScopes: ImageScope[] = []
  const deps = {
    db: {} as D1Database,
    images: { choices: async () => choices, make: async (scope: ImageScope, ask: ImagesAsk) => (asks.push({ scope, ask }), result), cutOut: async (scope: ImageScope, images: readonly string[]) => (cutScopes.push(scope), cuts.push(images), result), choose: async () => { throw new Error('not asked') } },
  } satisfies ToolDeps
  return {
    asks, cuts, cutScopes, call: (args: Record<string, unknown>) => makeImage.call(MakeImageInputSchema.parse(args), SCOPE, deps),
    cut: (args: Record<string, unknown>) => removeBackground.call(RemoveBackgroundInputSchema.parse(args), SCOPE, deps),
  }
}

describe('the call', () => {
  it('a prompt alone is one picture from FLUX', async () => {
    const d = door()
    await d.call({ prompt: '  A mug on slate ' })
    expect(d.asks).toHaveLength(1)
    expect(d.asks[0]!.scope).toBe(SCOPE)
    expect(d.asks[0]!.ask).toMatchObject({ prompt: 'A mug on slate', count: 1, references: [], model: { id: FLUX } })
  })
  it('every option reaches the model that has it', async () => {
    const d = door()
    await d.call({ prompt: 'p', model: 'openai/gpt-image-2.6-flare', count: 10, aspect: '3:2', quality: 'high', background: 'transparent', references: [REF] })
    expect(d.asks[0]!.ask).toMatchObject({ model: { id: 'openai/gpt-image-2.6-flare' }, count: 10, aspect: '3:2', quality: 'high', background: 'transparent', references: [REF] })
    await d.call({ prompt: 'p', model: 'google/nano-banana-3', resolution: '4K' })
    expect(d.asks[1]!.ask).toMatchObject({ model: { id: 'google/nano-banana-3' }, resolution: '4K' })
    await d.call({ prompt: 'p', model: FLUX, references: [REF, 'outputs/crop.png'], mask: 'outputs/masks/bottle.png' })
    expect(d.asks[2]!.ask).toMatchObject({ references: [REF, 'outputs/crop.png'], mask: 'outputs/masks/bottle.png' })
  })
  it.each([
    [{ quality: 'high' }, /black-forest-labs\/flux-3\.1-image has no quality, only openai\/gpt-image-2\.6-flare and openai\/gpt-image-2\.6-sunburst and openai\/gpt-image-2\.5-sunburst do/],
    [{ background: 'transparent' }, /has no background, only openai\/gpt-image-2\.6-flare and openai\/gpt-image-2\.6-sunburst and openai\/gpt-image-2\.5-sunburst and google\/nano-banana-3 do/],
    [{ model: 'black-forest-labs/flux-3.1-image', resolution: '2K' }, /has no resolution, only google\/nano-banana-3 does/],
    [{ model: 'openai/gpt-image-2.6-flare', aspect: '16:9' }, /makes 1:1, 3:2, 2:3, not 16:9/],
    [{ aspect: '4:1' }, /not 4:1\. Pick one of those, or a model that makes 4:1: google\/nano-banana-3 or meta\/muse-image-2\.0\.$/],
    [{ references: Array(11).fill(REF) }, /takes up to 10 references, not 11/],
    [{ model: 'google/nano-banana-3', references: Array(15).fill(REF) }, /takes up to 14 references, not 15/],
    [{ model: 'meta/muse-image-2.0', references: [REF], mask: 'outputs/mask.png' }, /meta\/muse-image-2\.0 has no mask, only black-forest-labs\/flux-3\.1-image does/],
    [{ model: FLUX, mask: 'outputs/mask.png' }, /Pass that picture as the first of the references/],
    [{ model: FLUX, references: [REF], mask: 'outputs/mask.png', aspect: '1:1' }, /Leave aspect out/],
    [{ model: FLUX, references: Array(10).fill(REF), mask: 'outputs/mask.png' }, /takes up to 9 references with a mask, not 10/],
  ])('%j is refused before anything is made, and says what to do', async (args, words) => {
    const d = door()
    const r = await d.call({ prompt: 'p', ...args })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toMatch(words)
    expect(d.asks).toEqual([])
  })
  it('the schema takes 1 to 10 pictures, 16 references and the listed models, and nothing it does not know', () => {
    const ok = (args: object) => MakeImageInputSchema.safeParse({ prompt: 'p', ...args }).success
    expect([ok({ count: 10 }), ok({ references: Array(16).fill(REF) })]).toEqual([true, true])
    for (const bad of [{ prompt: ' ' }, { count: 0 }, { count: 11 }, { count: 1.5 }, { references: Array(17).fill(REF) }, { references: ['https://x.example/a.png'] }, { references: ['inputs/a.png'] }, { references: ['outputs/'] }, { mask: '/work/mask.png' }, { model: 'openai/gpt-image-2.5-flare' }, { resolution: '8K' }, { quality: 'auto' }, { aspect: '7:3' }, { seed: 4 }, { colors: [] }, { colors: ['green'] }, { colors: ['#1F4'] }, { colors: Array(11).fill('#1F4D3A') }]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false)
    }
  })
  it("with the Admin's switch off nothing is made, and the person is told who can turn it on", async () => {
    const d = door(undefined, null)
    const r = await d.call({ prompt: 'p' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'switched_off' } })
    expect(r.content[0]!.text).toMatch(/Admin has turned off making images in Settings/)
    expect(d.asks).toEqual([])
  })
})

describe("what the brand's Admins chose", () => {
  const NO_SUNBURST = { 'im:sunburst:on': 'off', 'im:sunburst25:on': 'off' }
  const GPT = 'openai/gpt-image-2.6-flare'
  const [SUNBURST, SUNBURST_25] = ['openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.5-sunburst']
  const NANO = 'google/nano-banana-3'
  it('a call that names no model gets the default, and a quality it leaves out is theirs; what it does name stands', async () => {
    const d = door(undefined, imageChoices({ 'im:default': 'gpt', 'im:gpt:quality': 'high', 'im:nano:quality': '2K' }))
    for (const args of [{}, { quality: 'low' }, { model: NANO }, { model: NANO, resolution: '4K' }, { model: 'meta/muse-image-2.0' }]) await d.call({ prompt: 'p', ...args })
    expect(d.asks.map(({ ask }) => [ask.model.id, ask.quality, ask.resolution])).toEqual([
      [GPT, 'high', undefined], [GPT, 'low', undefined], [NANO, undefined, '2K'], [NANO, undefined, '4K'], ['meta/muse-image-2.0', undefined, undefined],
    ])
  })
  it("each GPT Image model has its own quality: one's is never another's", async () => {
    const d = door(undefined, imageChoices({ 'im:gpt:quality': 'medium', 'im:sunburst:quality': 'max' }))
    for (const model of [GPT, SUNBURST, SUNBURST_25]) await d.call({ prompt: 'p', model })
    await d.call({ prompt: 'p', model: SUNBURST_25, quality: 'xhigh' })
    expect(d.asks.map(({ ask }) => [ask.model.id, ask.quality])).toEqual([[GPT, 'medium'], [SUNBURST, 'max'], [SUNBURST_25, 'low'], [SUNBURST_25, 'xhigh']])
  })
  it("2.5 Sunburst's words stand alone: with 2.6 Sunburst off they still say it's slow, and its own price", () => {
    const words = makeImageWords(imageChoices({ 'im:sunburst:on': 'off' }))
    expect(words).toMatch(/`openai\/gpt-image-2\.5-sunburst` is about 0\.6 cents at low quality[^`]*; slow, up to 4 minutes at xhigh or max;/)
  })
  it('a model that is off is refused by name with the ones that are on, and none of them takes its place', async () => {
    const d = door(undefined, imageChoices({ 'im:flux:on': 'off', 'im:nano:on': 'off', ...NO_SUNBURST }))
    const r = await d.call({ prompt: 'p', model: FLUX, references: [REF], mask: 'outputs/mask.png' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'model_off' } })
    expect(r.content[0]!.text).toContain(`an Admin has turned off FLUX 3.1 in Settings, Models. Use ${GPT} or meta/muse-image-2.0 instead`)
    // An option only a model that's off takes names no model to go to.
    expect((await d.call({ prompt: 'p', references: [REF], mask: 'outputs/mask.png' })).content[0]!.text).toMatch(/has no mask, and no model that's on does\. Leave it out/)
    expect((await d.call({ prompt: 'p', model: 'meta/muse-image-2.0', background: 'transparent' })).content[0]!.text).toMatch(new RegExp(`only ${GPT} does`))
    expect(d.asks).toEqual([])
  })
  it('a shape the model lacks names only the models that are on and make it, or says none does', async () => {
    const says = async (off: Record<string, string>) => (await door(undefined, imageChoices(off)).call({ prompt: 'p', aspect: '4:1' })).content[0]!.text
    expect(await says({ 'im:muse:on': 'off' })).toMatch(/Pick one of those, or a model that makes 4:1: google\/nano-banana-3\.$/)
    expect(await says({ 'im:muse:on': 'off', 'im:nano:on': 'off' })).toMatch(/Pick one of those: no model that's on makes 4:1\.$/)
  })
  it('Recraft Vector is in the list, with its colors and its price, only once an Admin turned it on, and refused by name before', async () => {
    const VECTOR = 'recraft/recraft-v4.1-vector'
    const mark = { prompt: 'A leaf mark', model: VECTOR, colors: ['#1F4D3A'] }
    const listed = (c: ImageChoices) => (z.toJSONSchema(makeImageInput(c), { io: 'input' }) as { properties: Record<string, { enum?: string[] }> }).properties
    const off = door()
    expect(await off.call(mark)).toMatchObject({ isError: true, structuredContent: { error: 'model_off' } })
    expect(off.asks).toEqual([])
    expect(makeImageWords(NO_IMAGE_CHOICES)).not.toMatch(/[Rr]ecraft|SVG/)
    expect(listed(NO_IMAGE_CHOICES).model!.enum).not.toContain(VECTOR)

    const c = imageChoices({ 'im:vector:on': 'on' })
    const on = door(undefined, c)
    await on.call(mark)
    expect(on.asks[0]!.ask).toMatchObject({ model: { id: VECTOR }, colors: ['#1F4D3A'] })
    expect(makeImageWords(c)).toContain(`\`${VECTOR}\` is about 8 cents a picture: logos, icons and simple marks as an SVG file`)
    // Said before the list of models, so tool search finds it by these words and the default isn't taken for a logo.
    expect(makeImageWords(c).split("Each model's strengths")[0]).toContain(`For a new logo, icon or simple mark (an SVG or vector too), name \`${VECTOR}\` in \`model\` instead of drawing it in code.`)
    expect(listed(c).model!.enum!.at(-1)).toBe(VECTOR)
    expect(listed(c)).toHaveProperty('colors')
    expect((await on.call({ prompt: 'p', colors: ['#1F4D3A'] })).content[0]!.text).toContain(`${FLUX} has no colors, only ${VECTOR} does`)
  })
  it('with no spending limit set, neither picture tool says a smaller try may fit', async () => {
    const d = door({ refused: 'no_limit' })
    for (const r of [await d.call({ prompt: 'p', count: 2 }), await d.cut({ images: [REF, REF] })]) {
      expect(r.content[0]!.text).toBe('No picture was made: no monthly spending limit is set, so none can be until an Admin sets one in Settings > Spending. Tell the person.')
    }
  })
  it('with every model off nothing is made, and a cut-out, which has a model of its own, still is', async () => {
    const d = door(undefined, imageChoices(Object.fromEntries(IMAGE_MODEL_KEYS.map(k => [`im:${k}:on`, 'off']))))
    expect(await d.call({ prompt: 'p' })).toMatchObject({ isError: true, structuredContent: { error: 'switched_off' } })
    await d.cut({ images: [REF] })
    expect([d.asks, d.cuts]).toEqual([[], [[REF]]])
  })
  it('the list: a brand that chose nothing reads the same words as ever; another reads its default, its quality and only what is on', () => {
    expect(makeImageWords(NO_IMAGE_CHOICES)).toBe(INHOUSE_TOOLS.find(t => t.name === 'make_image')!.description)
    const listed = (c: ImageChoices) => z.toJSONSchema(makeImageInput(c), { io: 'input' }) as { properties: Record<string, { enum?: string[]; default?: string; description?: string }>; additionalProperties?: boolean; required?: string[] }
    const usual = listed(NO_IMAGE_CHOICES)
    // `colors` is only a model's that is off until an Admin turns it on.
    expect(Object.keys(usual.properties)).toEqual(Object.keys(MakeImageInputSchema.shape).filter(k => k !== 'colors'))
    expect(usual.properties.model).toMatchObject({ default: FLUX, enum: [FLUX, GPT, SUNBURST, SUNBURST_25, NANO, 'meta/muse-image-2.0'] })
    expect(usual.properties.quality!.description).toBe('GPT Image only, each model with its own. GPT Image 2.6 Flare: low unless you say (about 2 cents), medium (4), high (5), xhigh (9) or max (21). '
      + 'GPT Image 2.6 Sunburst: low unless you say (about 2 cents), medium (4), high (5), xhigh (9) or max (21). GPT Image 2.5 Sunburst: low unless you say (about 0.6 cents), medium (1.3), high (5), xhigh (9) or max (21).')
    expect(usual.properties.resolution!.description).toBe('Nano Banana only: 1K unless you say (about 4 cents), 2K (6) or 4K (12), for print or a very large screen.')

    expect(usual.properties.aspect!.description).toMatch(/FLUX makes no 3:1, 4:1 or 1:4\. GPT Image makes 1:1, 3:2 and 2:3 only\.$/)

    const c = imageChoices({ 'im:default': 'gpt', 'im:gpt:quality': 'medium', 'im:flux:on': 'off', 'im:nano:on': 'off', ...NO_SUNBURST })
    const own = listed(c)
    expect(own.properties.model).toMatchObject({ default: GPT, enum: [GPT, 'meta/muse-image-2.0'] })
    expect(own.properties.quality!.description).toBe('GPT Image only, each model with its own. GPT Image 2.6 Flare: medium unless you say (about 4 cents), low (2), high (5), xhigh (9) or max (21).')
    expect(own.properties.aspect!.description).not.toMatch(/FLUX/)
    expect(own.properties).not.toHaveProperty('mask')
    expect(own.properties).not.toHaveProperty('resolution')
    expect(own.properties).toHaveProperty('background')
    expect([own.additionalProperties, own.required]).toEqual([usual.additionalProperties, usual.required])
    const words = makeImageWords(c)
    expect(words).toContain(`Leave \`model\` out for the brand's default. Each model's strengths: \`${GPT}\` is the default, about 2 cents`)
    expect(words).toContain('; `meta/muse-image-2.0` is about 1 cent a picture')
    expect(words).not.toMatch(/FLUX|flux|nano|[Ss]unburst/)
  })
})

describe('what the agent reads', () => {
  it('each file by id, name, size and where it is now, the model, and no picture', async () => {
    const r = await door({ made: [made(1), made(2)], failed: [] }).call({ prompt: 'p', count: 2 })
    expect(r.isError).toBeUndefined()
    expect(dataOf(r)).toEqual({
      model: FLUX,
      images: [1, 2].map(n => ({ file_id: `f_${n}`, name: `mug-abc123-${n}.jpg`, path: `inputs/mug-abc123-${n}.jpg`, type: 'JPG', bytes: 204_800, size: '200 KB' })),
    })
    expect(r.content.every(c => c.type === 'text')).toBe(true)
    expect(r.content[0]!.text).toContain('Made 2 pictures with FLUX 3.1.')
    expect(r.content[0]!.text).toContain('- inputs/mug-abc123-1.jpg (file_id: f_1, JPG, 200 KB)')
    expect(JSON.stringify(r)).not.toMatch(/base64|https:/)
  })
  it('pictures for a file: the call says so to what makes them, and reads that the chat shows the file and not the pictures', async () => {
    const d = door({ made: [made(1), made(2)], failed: [] })
    const [forFile, own] = [await d.call({ prompt: 'p', count: 2, for_file: true }), await d.call({ prompt: 'p', count: 2, for_file: false })]
    expect(d.asks.map(a => a.scope)).toEqual([{ ...SCOPE, forFile: true }, SCOPE])
    for (const a of d.asks) expect(a.ask).not.toHaveProperty('for_file')
    expect(forFile.content[0]!.text).toContain("Made 2 pictures with FLUX 3.1. They're kept with this task, and the chat shows the file you put them in, not the pictures: don't link or list the files, and don't copy them to outputs/. Open them in inputs/ to use in the file.\n- inputs/mug-abc123-1.jpg")
    expect(own.content[0]!.text).toContain("They're saved, and the person sees them under your answer: don't link")
    expect(own.content[0]!.text).toContain('name the results with show_images once the last one is there')
    expect(forFile.content[0]!.text).not.toContain('show_images')
    expect(dataOf(forFile)).toEqual(dataOf(own))
    const one = door()
    expect((await one.cut({ images: [REF], for_file: true })).content[0]!.text).toContain("Cut out 1 picture with")
    expect((await one.cut({ images: [REF], for_file: true })).content[0]!.text).toContain("It's kept with this task, and the chat shows the file you put it in, not the picture:")
    await one.cut({ images: [REF] })
    expect(one.cutScopes).toEqual([{ ...SCOPE, forFile: true }, { ...SCOPE, forFile: true }, SCOPE])
    expect(RemoveBackgroundInputSchema.safeParse({ images: [REF], for_file: 'yes' }).success).toBe(false)
  })
  it('the ones that came and, by reason, the ones that did not', async () => {
    const r = await door({ made: [made(3)], failed: [failed(1, 'late'), failed(2, 'service'), failed(4, 'late')] }).call({ prompt: 'p', count: 4 })
    expect(r.isError).toBeUndefined()
    expect(dataOf(r)).toMatchObject({ not_made: [{ n: 1, name: 'mug-abc123-1', why: 'late' }, { n: 2, why: 'service' }, { n: 4, why: 'late' }] })
    expect(r.content[0]!.text).toMatch(/Not made: "mug-abc123-1" \(1 of 4\), "mug-abc123-4" \(4 of 4\): the model took too long\..* "mug-abc123-2" \(2 of 4\): the model failed\..*asks for one again by its name, do only that one: the same call with `count` 1\. Say which\./)
  })
  it('one that was paid for and not saved says so: while it is kept the same call fetches it, and after that a new one costs again', async () => {
    const same = 'with nothing else changed (the same prompt, pictures and settings, and only as many as are missing)'
    const owed = await door({ made: [made(2)], failed: [{ ...failed(1, 'unsaved'), owed: true }] }).call({ prompt: 'p', count: 2 })
    expect(owed.content[0]!.text).toContain(`Not made: "mug-abc123-1" (1 of 2): it was made and paid for, but couldn't be saved. It is kept for some hours: asking for it again ${same} fetches this picture and isn't paid for twice. Ask once more now. If the person asks`)
    expect(dataOf(owed)).toMatchObject({ not_made: [{ n: 1, why: 'unsaved', owed: true }] })
    const lost = await door({ made: [], failed: [failed(1, 'unsaved')] }).call({ prompt: 'p' })
    expect(lost.content[0]!.text).toBe("No picture was made. \"mug-abc123-1\" (1 of 1): it was made and paid for, but couldn't be saved, and it can't be fetched again. Making it again costs again: tell the person, and make it again only if they ask. If the person asks for one again by its name, do only that one: the same call with `count` 1.")
  })
  it('a call that only tried to fetch one says it charged nothing, whether the picture is still kept or given up', async () => {
    const kept = await door({ made: [], failed: [{ ...failed(1, 'unsaved'), owed: true, again: true }] }).call({ prompt: 'p' })
    expect(kept.content[0]!.text).toContain("\"mug-abc123-1\" (1 of 1): it is a picture an earlier call made and paid for, and fetching it failed again. This call charged nothing. It is still kept: don't try again in this answer, and tell the person that asking again later with nothing else changed")
    const gone = await door({ made: [], failed: [{ ...failed(1, 'unsaved'), again: true }] }).call({ prompt: 'p' })
    expect(gone.content[0]!.text).toContain("\"mug-abc123-1\" (1 of 1): it is a picture an earlier call made and paid for, and it can't be fetched any more. This call charged nothing, but making a new one costs again: tell the person, and make one only if they ask.")
  })
  it('a picture that was only fetched is said so, under the name it keeps, so no new one is said to be made, paid for or wanted', async () => {
    const one = await door({ made: [{ ...made(1), again: true }], failed: [] }).call({ prompt: 'p' })
    expect(one.content[0]!.text).toContain("in outputs/ from the next one). \"mug-abc123-1.jpg\" is a picture an earlier call made and paid for and couldn't save: fetched now under the same name, with nothing new charged. If the person asks for it again by that name, it is already here: say so, and make another only if they want a new one.\n- inputs/")
    const some = await door({ made: [{ ...made(1), again: true }, made(2), { ...made(3), again: true }], failed: [] }).call({ prompt: 'p', count: 3 })
    expect(some.content[0]!.text).toContain("\"mug-abc123-1.jpg\", \"mug-abc123-3.jpg\" are pictures an earlier call made and paid for")
    expect(some.content[0]!.text).toContain('asks for one of them again by that name, it is already here')
    // Made for a file, it is said after those words too: the charge is the same whatever the picture is for.
    const forFile = await door({ made: [{ ...made(1), again: true }], failed: [] }).call({ prompt: 'p', for_file: true })
    expect(forFile.content[0]!.text).toContain("Open it in inputs/ to use in the file. \"mug-abc123-1.jpg\" is a picture an earlier call made and paid for and couldn't save: fetched now under the same name, with nothing new charged. If the person asks for it again by that name, it is already made: say so, and make another only if they want a new one.\n- inputs/")
    expect((await door().call({ prompt: 'p' })).content[0]!.text).not.toContain('earlier call')
  })
  it('a refused prompt is a plain refusal, not to be sent again', async () => {
    const r = await door({ made: [], failed: [failed(1, 'policy')] }).call({ prompt: 'p' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'policy' } })
    expect(r.content[0]!.text).toBe("No picture was made. \"mug-abc123-1\" (1 of 1): the model's content policy refused it. Don't send it again or try to get round it: tell the person plainly, and offer something else. If the person asks for one again by its name, do only that one: the same call with `count` 1.")
  })
  it("a workspace whose account can't pay for images gets one plain sentence, not to be tried again", async () => {
    const r = await door({ made: [], failed: [failed(1, 'setup'), failed(2, 'setup')] }).call({ prompt: 'p', count: 2, model: 'black-forest-labs/flux-3.1-image' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'setup' } })
    expect(r.content[0]!.text).toBe("No picture was made. Image making isn't set up for this workspace yet. Don't try again, or with another model: tell the person just that.")
  })
  it("Muse, whose key is its own, says only that Muse isn't working, and sends the agent to another model", async () => {
    const none = await door({ made: [], failed: [failed(1, 'key'), failed(2, 'key')] }).call({ prompt: 'p', count: 2, model: 'meta/muse-image-2.0' })
    expect(none).toMatchObject({ isError: true, structuredContent: { error: 'key' } })
    expect(none.content[0]!.text).toBe("No picture was made. Muse Image 2.0 isn't working on this account right now (its own key was refused or has reached its limit). Make it with another of the models, and tell the person.")
    // The gateway's own models and the cut-out keep the sentence for an account that can't pay.
    const cut = await door({ made: [], failed: [failed(1, 'setup')] }).cut({ images: [REF] })
    expect(cut.content[0]!.text).toMatch(/Image making isn't set up for this workspace yet\. Don't try again, or with another model/)
  })
  it.each([
    [{ refused: 'day_limit', left: 0 }, /200 pictures a day, and today's are used up\. More can be made after midnight, Berlin time/],
    [{ refused: 'day_limit', left: 1 }, /and 1 is left today, not 3/],
    [{ refused: 'spending_limit' }, /would pass the brand's monthly spending limit\. Fewer, smaller or cheaper pictures may still fit: tell the person, and offer those\. An Admin can raise the limit in Settings\.$/],
    [{ refused: 'answer_limit' }, /would pass the spending limit for one answer\. Fewer, smaller or cheaper .*offer those\. Your next answer has a limit of its own\.$/],
    [{ refused: 'job_limit' }, /would pass this background job's spending limit\. Fewer, smaller or cheaper .*This job's limit can't be raised: a new limit for one background job in Settings counts for jobs started after it\.$/],
    [{ refused: 'money_held' }, /other work that's still running holds the rest of the spending limit\. Fewer, smaller or cheaper/],
    [{ refused: 'busy' }, /Try once more/],
    [{ refused: 'answer_full' }, /as many files as one answer can/],
    [{ refused: 'reference_not_found', fileIds: ['f_1', 'f_2'] }, /"f_1", "f_2" aren't files in the Library, attached to this chat or in outputs\//],
    [{ refused: 'reference_type', fileIds: ['f_1'] }, /"f_1" isn't PNG, JPEG or WebP/],
    [{ refused: 'references_too_large' }, /over 12 MB together/],
    [{ refused: 'references_too_large', fileIds: ['f_1'] }, /"f_1" is over 12 MB\. Make smaller copies/],
    [{ refused: 'reference_turned', fileIds: ['f_1'] }, /"f_1" is stored sideways.*exif_transpose/],
    [{ refused: 'mask_type' }, /the mask isn't a PNG/],
    [{ refused: 'mask_size', mask: { width: 800, height: 600 }, picture: { width: 1000, height: 750 } }, /the mask is 800x600 and the first reference 1000x750/],
    [{ refused: 'reference_size', fileIds: ['f_1'], takes: { minEdge: 256, maxPixels: 16_777_216 } }, /at least 256 pixels on each side and at most 16\.7 megapixels, and "f_1" isn't\. Write a copy that fits to outputs\//],
    [{ refused: 'mask_size', mask: null, picture: null }, /a size that can't be read/],
    [{ refused: 'stopped' }, /the task was stopped/],
    [{ refused: 'model_not_set_up', model: 'Muse Image 2.0' }, /Muse Image 2\.0 isn't set up on this account\. Make it with another of the models/],
  ] as [ImagesRefused | { refused: 'day_limit'; left: number }, RegExp][])('%j says no picture was made, and why', async (refused, words) => {
    const r = await door(refused.refused === 'day_limit' ? { ...refused, perDay: 200 } : refused).call({ prompt: 'p', count: 3 })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: refused.refused } })
    expect(r.content[0]!.text).toMatch(/^No picture was made/)
    expect(r.content[0]!.text).toMatch(words)
  })
})

describe('remove_background', () => {
  it('takes 1 to 10 pictures and nothing else', async () => {
    const d = door({ made: [made(1), made(2)], failed: [] })
    const r = await d.cut({ images: [REF, 'outputs/shot.jpg'] })
    expect(d.cuts).toEqual([[REF, 'outputs/shot.jpg']])
    expect(dataOf(r)).toMatchObject({ model: 'recraft/remove-background', images: [{ path: 'inputs/mug-abc123-1.jpg' }, {}] })
    expect(r.content[0]!.text).toContain('Cut out 2 pictures with Recraft Remove Background.')
    for (const bad of [{ images: [] }, { images: Array(11).fill(REF) }, { images: [REF], prompt: 'p' }, {}]) expect(RemoveBackgroundInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
  })
  it('a cut-out that failed says which picture it was of', async () => {
    const r = await door({ made: [made(1)], failed: [failed(2, 'late', REF)] }).cut({ images: ['outputs/shot.jpg', REF] })
    expect(dataOf(r)).toMatchObject({ not_made: [{ n: 2, input: REF }] })
    expect(r.content[0]!.text).toContain(`"mug-abc123-2" (2 of 2, from "${REF}"): the model took too long.`)
    expect(r.content[0]!.text).toContain('the same call with only its picture.')
  })
  it("answers to the same switch and says a refusal the same way", async () => {
    const off = door(undefined, null)
    expect(await off.cut({ images: [REF] })).toMatchObject({ isError: true, structuredContent: { error: 'switched_off' } })
    expect(off.cuts).toEqual([])
    expect((await door({ refused: 'day_limit', perDay: 200, left: 1 }).cut({ images: [REF, REF] })).content[0]!.text).toMatch(/1 is left today, not 2/)
  })
  it('a price that does not fit offers only fewer cut-outs, and nothing for a single one: they have one price', async () => {
    const d = door({ refused: 'spending_limit' })
    expect((await d.cut({ images: [REF, REF] })).content[0]!.text).toBe("No picture was made: it would pass the brand's monthly spending limit. Fewer may still fit: tell the person, and offer that. An Admin can raise the limit in Settings.")
    expect((await d.cut({ images: [REF] })).content[0]!.text).toBe("No picture was made: it would pass the brand's monthly spending limit. Tell the person. An Admin can raise the limit in Settings.")
  })
})

describe('show_images', () => {
  const choosing = (r: ImagesChosen | ChoiceRefused, choices: ImageChoices | null = NO_IMAGE_CHOICES) => {
    const asked: { scope: ImageScope; images: readonly string[] }[] = []
    const none = async () => { throw new Error('not asked') }
    const deps = { db: {} as D1Database, images: { choices: async () => choices, make: none, cutOut: none, choose: async (scope: ImageScope, images: readonly string[]) => (asked.push({ scope, images }), r) } } satisfies ToolDeps
    return { asked, call: (args: unknown) => showImages.call(ShowImagesInputSchema.parse(args), SCOPE, deps) }
  }
  const result = (i: number) => ({ id: `f_${i}`, name: `final-${i}.png` })

  it('takes file ids and outputs/ paths, in the order given, and says what the person sees', async () => {
    const d = choosing({ results: [result(2), result(1)], drafts: 3 })
    const r = await d.call({ images: ['outputs/final-2.png', REF] })
    expect(d.asked).toEqual([{ scope: SCOPE, images: ['outputs/final-2.png', REF] }])
    expect(dataOf(r)).toEqual({ results: [{ file_id: 'f_2', name: 'final-2.png' }, { file_id: 'f_1', name: 'final-1.png' }], drafts: 3 })
    expect(r.content[0]!.text).toMatch(/^The person sees these 2 pictures, in this order, as your results\. The other 3 are kept as drafts they can open\. Any other picture you saved in outputs\/ in this answer shows after them: delete the ones you aren't delivering\. Then write your answer/)
    expect((await choosing({ results: [result(1)], drafts: 1 }).call({ images: [REF] })).content[0]!.text).toMatch(/^The person sees this picture as your result\. The other one is kept as a draft they can open\./)
    expect((await choosing({ results: [result(1)], drafts: 0 }).call({ images: [REF] })).content[0]!.text).not.toContain('draft')
  })
  it.each([[{}], [{ images: [] }], [{ images: ['inputs/mug.png'] }], [{ images: ['f_1'] }], [{ images: [REF], caption: 'x' }], [{ images: Array(201).fill(REF) }]])('%j is not a call', args => {
    expect(ShowImagesInputSchema.safeParse(args).success).toBe(false)
  })
  it.each<[ChoiceRefused, RegExp]>([
    [{ refused: 'not_found', images: [REF, 'outputs/a.png'] }, /: "f_A{22}", "outputs\/a\.png" aren't pictures of this answer\. Name only pictures you made or saved in this answer/],
    [{ refused: 'not_a_picture', images: ['outputs/a.pdf'] }, /: "outputs\/a\.pdf" isn't a picture\. Leave it out/],
    [{ refused: 'twice', images: [REF] }, /: "f_A{22}" is in the list twice .*Name each picture once/],
    [{ refused: 'stopped' }, /: the task was stopped\.$/],
  ])('%j says nothing was chosen, and which picture is the trouble', async (refused, words) => {
    const r = await choosing(refused).call({ images: [REF] })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: refused.refused } })
    expect(r.content[0]!.text).toMatch(/^Nothing was chosen/)
    expect(r.content[0]!.text).toMatch(words)
  })
  it("works with making images turned off: the agent's own pictures are results too", async () => {
    expect((await choosing({ results: [result(1)], drafts: 0 }, null).call({ images: ['outputs/final-1.png'] })).isError).toBeUndefined()
  })
})
