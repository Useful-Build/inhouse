// `make_image`'s handler: what a call may ask, and what the agent reads back. Ways it can fail, written first:
//  - it runs with the Admin's switch off, or the switch isn't read again on each call;
//  - an option a model doesn't have is dropped in silence, so the picture isn't what was asked and still costs;
//  - the result carries a picture, an address, or a path the agent can't open; a failed picture isn't named;
//  - a refusal reads as a picture made, or leaves the agent with nothing to tell the person;
//  - a refused prompt is offered as one to try again.
import { describe, expect, it } from 'vitest'
import type { ImageNotMade } from '../../../../shared/contract/images.ts'
import type { ImagesAsk, ImagesMade, ImagesRefused } from '../../../images/make.ts'
import { dataOf } from '../../server/test-support.ts'
import type { ToolDeps, ToolScope } from '../../server/tool.ts'
import { makeImage, MakeImageInputSchema, removeBackground, RemoveBackgroundInputSchema } from './index.ts'

const SCOPE: ToolScope = { memberId: 'm_sam', chatId: 'c_1', runId: 'r_1', turnId: 't_1', nowMs: 1, requestId: 'req-1' }
const REF = `f_${'A'.repeat(22)}`
const FLUX = 'black-forest-labs/flux-3.1-image'
const failed = (n: number, why: ImageNotMade, input?: string) => ({ n, name: `mug-abc123-${n}`, why, ...(input === undefined ? {} : { input }) })
const made = (n: number) => ({ fileId: `f_${n}`, name: `mug-abc123-${n}.jpg`, bytes: 204_800, contentType: 'image/jpeg' })

function door(result: ImagesMade | ImagesRefused = { made: [made(1)], failed: [] }, on = true) {
  const asks: { scope: ToolScope; ask: ImagesAsk }[] = []
  const cuts: (readonly string[])[] = []
  const deps = {
    db: {} as D1Database,
    images: { on: async () => on, make: async (scope: ToolScope, ask: ImagesAsk) => (asks.push({ scope, ask }), result), cutOut: async (_scope: ToolScope, images: readonly string[]) => (cuts.push(images), result) },
  } satisfies ToolDeps
  return {
    asks, cuts, call: (args: Record<string, unknown>) => makeImage.call(MakeImageInputSchema.parse(args), SCOPE, deps),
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
    [{ quality: 'high' }, /black-forest-labs\/flux-3\.1-image has no quality, only openai\/gpt-image-2\.6-flare does/],
    [{ background: 'transparent' }, /has no background, only openai\/gpt-image-2\.6-flare and google\/nano-banana-3 do/],
    [{ model: 'black-forest-labs/flux-3.1-image', resolution: '2K' }, /has no resolution, only google\/nano-banana-3 does/],
    [{ model: 'openai/gpt-image-2.6-flare', aspect: '16:9' }, /makes 1:1, 3:2, 2:3, not 16:9/],
    [{ aspect: '4:1' }, /not 4:1\. Pick one of those, or a model that makes 4:1: meta\/muse-image-2\.0 or google\/nano-banana-3\.$/],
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
  it('the schema takes 1 to 10 pictures, 16 references and the four models, and nothing it does not know', () => {
    const ok = (args: object) => MakeImageInputSchema.safeParse({ prompt: 'p', ...args }).success
    expect([ok({ count: 10 }), ok({ references: Array(16).fill(REF) })]).toEqual([true, true])
    for (const bad of [{ prompt: ' ' }, { count: 0 }, { count: 11 }, { count: 1.5 }, { references: Array(17).fill(REF) }, { references: ['https://x.example/a.png'] }, { references: ['inputs/a.png'] }, { references: ['outputs/'] }, { mask: '/work/mask.png' }, { model: 'openai/gpt-image-2.6-sunburst' }, { resolution: '8K' }, { quality: 'max' }, { aspect: '7:3' }, { seed: 4 }]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false)
    }
  })
  it("with the Admin's switch off nothing is made, and the person is told who can turn it on", async () => {
    const d = door(undefined, false)
    const r = await d.call({ prompt: 'p' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'switched_off' } })
    expect(r.content[0]!.text).toMatch(/Admin has turned off making images in Settings/)
    expect(d.asks).toEqual([])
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
  it('the ones that came and, by reason, the ones that did not', async () => {
    const r = await door({ made: [made(3)], failed: [failed(1, 'late'), failed(2, 'service'), failed(4, 'late')] }).call({ prompt: 'p', count: 4 })
    expect(r.isError).toBeUndefined()
    expect(dataOf(r)).toMatchObject({ not_made: [{ n: 1, name: 'mug-abc123-1', why: 'late' }, { n: 2, why: 'service' }, { n: 4, why: 'late' }] })
    expect(r.content[0]!.text).toMatch(/Not made: "mug-abc123-1" \(1 of 4\), "mug-abc123-4" \(4 of 4\): the model took too long\..* "mug-abc123-2" \(2 of 4\): the model failed\..*asks for one again by its name, do only that one: the same call with `count` 1\. Say which\./)
  })
  it('a refused prompt is a plain refusal, not to be sent again', async () => {
    const r = await door({ made: [], failed: [failed(1, 'policy')] }).call({ prompt: 'p' })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'policy' } })
    expect(r.content[0]!.text).toBe("No picture was made. \"mug-abc123-1\" (1 of 1): the model's content policy refused it. Don't send it again or try to get round it: tell the person plainly, and offer something else. If the person asks for one again by its name, do only that one: the same call with `count` 1.")
  })
  it("a workspace whose account can't pay for images gets one plain sentence, not to be tried again", async () => {
    const r = await door({ made: [], failed: [failed(1, 'setup'), failed(2, 'setup')] }).call({ prompt: 'p', count: 2 })
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'setup' } })
    expect(r.content[0]!.text).toBe("No picture was made. Image making isn't set up for this workspace yet. Don't try again, or with another model: tell the person just that.")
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
  ] as [ImagesRefused, RegExp][])('%j says no picture was made, and why', async (refused, words) => {
    const r = await door(refused).call({ prompt: 'p', count: 3 })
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
    const off = door(undefined, false)
    expect(await off.cut({ images: [REF] })).toMatchObject({ isError: true, structuredContent: { error: 'switched_off' } })
    expect(off.cuts).toEqual([])
    expect((await door({ refused: 'day_limit', left: 1 }).cut({ images: [REF, REF] })).content[0]!.text).toMatch(/1 is left today, not 2/)
  })
  it('a price that does not fit offers only fewer cut-outs, and nothing for a single one: they have one price', async () => {
    const d = door({ refused: 'spending_limit' })
    expect((await d.cut({ images: [REF, REF] })).content[0]!.text).toBe("No picture was made: it would pass the brand's monthly spending limit. Fewer may still fit: tell the person, and offer that. An Admin can raise the limit in Settings.")
    expect((await d.cut({ images: [REF] })).content[0]!.text).toBe("No picture was made: it would pass the brand's monthly spending limit. Tell the person. An Admin can raise the limit in Settings.")
  })
})
