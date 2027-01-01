// `make_image`, for a new picture or an edit of one, `remove_background`, which takes no prompt and no choice of model, and
// `show_images`, which says which of an answer's pictures are its results. The work is server/images/make.ts's and
// server/images/choose.ts's; this is each call's shape and the words the agent reads. Both answer text only: a picture in a
// result would be read back into every later step's prompt, and the agent can open the file it needs.
import { z } from 'zod'
import { FileIdSchema } from '../../../../shared/contract/chat-ids.ts'
import { CALL_IMAGES_MAX, type ImageNotMade } from '../../../../shared/contract/images.ts'
import type { PixelSize } from '../../../images/size.ts'
import { formatSize, kindOf } from '../../../files/kinds.ts'
import { FILE_CAPS } from '../../../files-io/caps.ts'
import { GPT_IMAGE_KEYS, type ImageModelKey } from '../../../../shared/contract/settings-table.ts'
import { IMAGE_MODEL_FACTS, NO_IMAGE_CHOICES, type ImageChoices } from '../../../../shared/image-models.ts'
import { REFERENCES_MAX_BYTES } from '../../../images/limits.ts'
import type { ChoiceRefused } from '../../../images/choose.ts'
import type { ImageFailure, ImagesMade, ImagesRefused } from '../../../images/make.ts'
import { CUTOUT_MODEL, IMAGE_ASPECTS, IMAGE_BACKGROUNDS, IMAGE_COUNT_MAX, IMAGE_MODEL_IDS, IMAGE_MODEL_OF, IMAGE_MODELS, IMAGE_QUALITIES, IMAGE_RESOLUTIONS } from '../../../model/image-models.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { ImageScope, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'

const MOST_REFERENCES = Math.max(...Object.values(IMAGE_MODELS).map(m => m.maxReferences))

const MODEL_WORDS = 'Which model makes it. The tool\'s description says what each is best at.'
/** A model's own values with what each costs in cents, as Settings prices them: the brand's own first, as what a call that says nothing gets. */
const valuesWords = (key: ImageModelKey, own: string) => {
  const cents = new Map(IMAGE_MODEL_FACTS.find(m => m.key === key)!.qualities!.map(q => [q.value, Number((Number(q.price.replace('about $', '')) * 100).toFixed(1))]))
  const others = [...cents].filter(([v]) => v !== own).map(([v, n]) => `${v} (${n})`)
  return `${own} unless you say (about ${cents.get(own)} cents), ${others.slice(0, -1).join(', ')} or ${others.at(-1)}`
}
const gptOn = (c: ImageChoices) => GPT_IMAGE_KEYS.filter(k => c.on.includes(k))
const qualityWords = (c: ImageChoices) => `GPT Image only, each model with its own. ${gptOn(c).map(k => `${IMAGE_MODELS[IMAGE_MODEL_OF[k]].short}: ${valuesWords(k, c.quality[k])}.`).join(' ')}`
const resolutionWords = (c: ImageChoices) => `Nano Banana only: ${valuesWords('nano', c.resolution)}, for print or a very large screen.`

const aspectWords = (c: ImageChoices) => ['The shape, width to height. Leave it out for a square, or for the nearest shape to an edited picture\'s own.',
  ...(c.on.includes('flux') ? ['FLUX makes no 3:1, 4:1 or 1:4.'] : []), ...(gptOn(c).length > 0 ? ['GPT Image makes 1:1, 3:2 and 2:3 only.'] : [])].join(' ')

/** A picture to work from. An `outputs/` path is a file the agent wrote in this answer: the runner sends it just before the call. */
const PictureSchema = z.union([FileIdSchema, z.string().regex(/^outputs\/[^\\#]+$/).max(1024)])
const PICTURE_WORDS = 'each a `file_id` (from library_search or an earlier picture; an attachment\'s starts its name in `inputs/`: `f_` and 22 characters) or the `outputs/` path of a picture you wrote in this answer. A file passed by its `outputs/` path is a working file: it isn\'t saved as one of your answer\'s files. PNG, JPEG or WebP.'

/** What the pictures are for: the chat draws the answer's own pictures, and only the file of those made for one. */
const FOR_FILE = z.boolean().optional()
  .describe('true only when the pictures are material for a file you make in this same answer (a page, a PDF, a deck): the chat then shows that file and not the pictures (it shows them after all if you save no file). Leave it out when a picture is itself what the person asked for.')
/** The call's scope with what it said its pictures are for. */
const scoped = (scope: ToolScope, forFile: boolean | undefined): ImageScope => (forFile === true ? { ...scope, forFile: true } : scope)

/** What a call may say. Which model makes it when it names none, and the quality, are the brand's (`imageChoices`), so neither is filled in here. */
export const MakeImageInputSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(4000)
    .describe('What to make or change: subject, setting, light, camera and mood, in plain sentences. Put words that must appear in the picture in quotes. Name references by their order: @Image1 for Muse, image 1 for the others.'),
  model: z.enum(IMAGE_MODEL_IDS).optional().describe(MODEL_WORDS),
  count: z.int().min(1).max(IMAGE_COUNT_MAX).default(1).describe(`How many pictures of this prompt, 1 to ${IMAGE_COUNT_MAX}. Different scenes are different calls.`),
  references: z.array(PictureSchema).max(MOST_REFERENCES).default([]).describe(`Pictures to work from, in the order the prompt names them, ${PICTURE_WORDS}`),
  mask: PictureSchema.optional().describe('FLUX only: a black and white PNG the size of the first reference. White is what may change; black is kept as it is, so paint the product black. Write it to `outputs/` with Python (from a cut-out\'s alpha, say) and pass that path. Leave `aspect` out: the picture comes back in the first reference\'s framing, at the nearest size FLUX makes.'),
  aspect: z.enum(IMAGE_ASPECTS).optional().describe(aspectWords(NO_IMAGE_CHOICES)),
  quality: z.enum(IMAGE_QUALITIES).optional().describe(qualityWords(NO_IMAGE_CHOICES)),
  resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe(resolutionWords(NO_IMAGE_CHOICES)),
  background: z.enum(IMAGE_BACKGROUNDS).optional().describe('GPT Image and Nano Banana only: transparent for a made object with nothing behind it. To cut out a real product, use remove_background.'),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(1).max(10).optional().describe('Recraft Vector only: the colors to draw it in, 1 to 10 as hex ("#1F4D3A"). Pass the brand\'s own here: named only in the prompt, they come out near and not exact.'),
  for_file: FOR_FILE,
})

/** The options only some models take. */
const OPTIONS = ['quality', 'resolution', 'background', 'mask', 'colors'] as const
const modelsOn = (c: ImageChoices) => c.on.map(k => IMAGE_MODELS[IMAGE_MODEL_OF[k]])

/** `make_image`'s input as the agent reads it: the models that are on, the brand's default and quality, and no option that none of those models takes. */
export function makeImageInput(c: ImageChoices): z.ZodType {
  const on = modelsOn(c)
  const unused = OPTIONS.filter(o => !on.some(m => m.takes.includes(o)))
  const shape = {
    ...MakeImageInputSchema.shape,
    model: z.enum(on.map(m => m.id)).default(IMAGE_MODEL_OF[c.default!]).describe(MODEL_WORDS),
    aspect: MakeImageInputSchema.shape.aspect.describe(aspectWords(c)),
    quality: MakeImageInputSchema.shape.quality.describe(qualityWords(c)),
    resolution: MakeImageInputSchema.shape.resolution.describe(resolutionWords(c)),
  }
  return z.strictObject(Object.fromEntries(Object.entries(shape).filter(([name]) => !(unused as readonly string[]).includes(name))))
}

export const RemoveBackgroundInputSchema = z.strictObject({
  images: z.array(PictureSchema).min(1).max(CALL_IMAGES_MAX).describe(`The pictures to cut out, 1 to ${CALL_IMAGES_MAX}, ${PICTURE_WORDS}`),
  for_file: FOR_FILE,
})

export const ShowImagesInputSchema = z.strictObject({
  images: z.array(PictureSchema).min(1).max(FILE_CAPS.maxFilesPerTurn)
    .describe('The results, in the order the person should see them: each a `file_id` make_image or remove_background gave you in this answer, or the `outputs/` path of a picture you saved in this answer. Every result, each once.'),
})

export const OFF_TEXT = 'No picture was made: an Admin has turned off making images in Settings, Models. Tell the person, and carry on without one.'
const NOTHING = 'No picture was made'
const LESS = 'Fewer, smaller or cheaper pictures may still fit: tell the person, and offer those.'
/** A cut-out has one price, whatever its size, so only the number can come down. */
const lessCutOuts = (count: number) => (count === 1 ? 'Tell the person.' : 'Fewer may still fit: tell the person, and offer that.')
const sizeWords = (s: PixelSize | null) => (s === null ? 'a size that can\'t be read' : `${s.width}x${s.height}`)
const ids = (l: readonly string[]) => l.map(id => `"${id}"`).join(', ')

/** Why nothing was tried, and what to do. `less`: what may still fit when the price didn't. */
function refusedWords(r: ImagesRefused, count: number, less: string): ToolResult {
  switch (r.refused) {
    case 'reference_not_found': return refusal(r.refused, `${NOTHING}: ${ids(r.fileIds)} ${r.fileIds.length === 1 ? "isn't a file" : "aren't files"} in the Library, attached to this chat or in outputs/. Find the picture with library_search and use the file_id it returns.`)
    case 'reference_type': return refusal(r.refused, `${NOTHING}: ${ids(r.fileIds)} ${r.fileIds.length === 1 ? "isn't" : "aren't"} PNG, JPEG or WebP. Convert it in outputs/ first, or use another picture.`)
    case 'references_too_large': return refusal(r.refused, `${NOTHING}: ${r.fileIds === undefined ? `the pictures to work from are over ${formatSize(REFERENCES_MAX_BYTES)} together` : `${ids(r.fileIds)} ${r.fileIds.length === 1 ? 'is' : 'are'} over ${formatSize(REFERENCES_MAX_BYTES)}`}. Make smaller copies in outputs/ (2,000 pixels on the long side is plenty) and pass those${r.fileIds === undefined ? ', or use fewer' : ''}.`)
    case 'reference_turned': return refusal(r.refused, `${NOTHING}: ${ids(r.fileIds)} ${r.fileIds.length === 1 ? 'is stored' : 'are stored'} sideways, with a note to turn ${r.fileIds.length === 1 ? 'it' : 'them'} that the model may not follow. Write an upright copy to outputs/ (Pillow's ImageOps.exif_transpose, saved with the photo's own icc_profile) and pass that.`)
    case 'reference_size': return refusal(r.refused, `${NOTHING}: this model takes pictures of at least ${r.takes.minEdge} pixels on each side and at most ${Math.floor(r.takes.maxPixels / 1e5) / 10} megapixels, and ${ids(r.fileIds)} ${r.fileIds.length === 1 ? "isn't" : "aren't"}. Write a copy that fits to outputs/ (2,000 pixels on the long side is plenty; a mask must be the same size as its picture) and pass that, or use another model.`)
    case 'too_slow': return refusal(r.refused, `${NOTHING}: at this quality the model is slow, and one call has time for ${r.most} pictures at most, not ${count}. Make them in smaller calls, or at a lower quality.`)
    case 'mask_type': return refusal(r.refused, `${NOTHING}: the mask isn't a PNG. Save it as one.`)
    case 'mask_size': return refusal(r.refused, `${NOTHING}: the mask is ${sizeWords(r.mask)} and the first reference ${sizeWords(r.picture)}. Make the mask exactly the first reference's size.`)
    case 'day_limit': return refusal(r.refused, `${NOTHING}: this brand can make ${r.perDay} pictures a day, and ${r.left === 0 ? "today's are used up" : `${r.left} ${r.left === 1 ? 'is' : 'are'} left today, not ${count}`}. More can be made after midnight, Berlin time. Tell the person.`)
    case 'answer_full': return refusal(r.refused, `${NOTHING}: this answer already holds as many files as one answer can. Finish it, and make the rest in your next one.`)
    case 'spending_limit': return refusal(r.refused, `${NOTHING}: it would pass the brand's monthly spending limit. ${less} An Admin can raise the limit in Settings.`)
    // No `less` here: with no limit set, nothing smaller or cheaper fits either.
    case 'no_limit': return refusal(r.refused, `${NOTHING}: no monthly spending limit is set, so none can be until an Admin sets one in Settings > Spending. Tell the person.`)
    case 'answer_limit': return refusal(r.refused, `${NOTHING}: it would pass the spending limit for one answer. ${less} Your next answer has a limit of its own.`)
    case 'job_limit': return refusal(r.refused, `${NOTHING}: it would pass this background job's spending limit. ${less} This job's limit can't be raised: a new limit for one background job in Settings counts for jobs started after it.`)
    case 'money_held': return refusal(r.refused, `${NOTHING}: other work that's still running holds the rest of the spending limit. ${less} Some of it may be free again once that work ends.`)
    case 'busy': return refusal(r.refused, `${NOTHING}: several calls of this answer are running. Try once more; if it fails again, tell the person.`)
    case 'stopped': return refusal(r.refused, `${NOTHING}: the task was stopped.`)
    case 'model_not_set_up': return refusal(r.refused, `${NOTHING}: ${r.model} isn't set up on this account. Make it with another of the models, and tell the person that ${r.model} isn't set up yet.`)
  }
}

const FAILED: Record<ImageNotMade, string> = {
  policy: "the model's content policy refused it. Don't send it again or try to get round it: tell the person plainly, and offer something else",
  rejected: "the model couldn't take this request. Change the prompt, the shape or the references before you try again",
  late: 'the model took too long. You can try once more',
  service: "the model failed. You can try once more, or with another of the models",
  busy: 'the model has too many requests right now. Try another of the models',
  setup: "Image making isn't set up for this workspace yet. Don't try again, or with another model: tell the person just that",
  key: 'its own key was refused',
  unsaved: "it was made and paid for, but couldn't be saved, and it can't be fetched again. Making it again costs again: tell the person, and make it again only if they ask",
  stopped: 'the task was stopped',
}
/**
 * One that couldn't be saved, by what stands of it (images/make.ts). `owed`: the model was paid, and the same call
 * fetches that picture again. `again`: this call only tried to fetch it, so it charged nothing, which the agent must be
 * able to tell the person. A stopped or late one that is owed is fetched the same way, should the person ask again.
 */
const SAME_CALL = 'with nothing else changed (the same prompt, pictures and settings, and only as many as are missing)'
const UNSAVED: Record<'new' | 'again', Record<'owed' | 'lost', string>> = {
  new: {
    owed: `it was made and paid for, but couldn't be saved. It is kept for some hours: asking for it again ${SAME_CALL} fetches this picture and isn't paid for twice. Ask once more now`,
    lost: FAILED.unsaved,
  },
  again: {
    owed: `it is a picture an earlier call made and paid for, and fetching it failed again. This call charged nothing. It is still kept: don't try again in this answer, and tell the person that asking again later ${SAME_CALL} fetches it`,
    lost: "it is a picture an earlier call made and paid for, and it can't be fetched any more. This call charged nothing, but making a new one costs again: tell the person, and make one only if they ask",
  },
}
const wordsOf = (f: ImageFailure): string => (f.why === 'unsaved' ? UNSAVED[f.again === true ? 'again' : 'new'][f.owed === true ? 'owed' : 'lost'] : FAILED[f.why])

/**
 * `key`: a model's own key was refused (egress/gateway.ts `imageUpstream`), so the models on the gateway still work, and
 * the agent is sent to them.
 */
const ownKeyWords = (name: string) => `${name} isn't working on this account right now (its own key was refused or has reached its limit). Make it with another of the models, and tell the person`

/** The pictures that failed, each by the name Retry gives, and why. An account that can't pay is one sentence for all. */
function failedWords(failed: readonly ImageFailure[], asked: number, model: { name: string }): string {
  const why = [...new Set(failed.map(wordsOf))].map(w => (w === FAILED.setup || w === FAILED.key ? `${w === FAILED.key ? ownKeyWords(model.name) : FAILED.setup}.`
    : `${failed.filter(f => wordsOf(f) === w).map(f => `"${f.name}" (${f.n} of ${asked}${f.input === undefined ? '' : `, from "${f.input}"`})`).join(', ')}: ${w}.`))
  const again = failed.every(f => f.why === 'setup' || f.why === 'key' || f.why === 'stopped') ? []
    : [`If the person asks for one again by its name, do only that one: the same call with ${failed[0]!.input === undefined ? '`count` 1' : 'only its picture'}.`]
  return [...why, ...again].join(' ')
}

/**
 * What came of a call: the files made, and plainly which of the pictures failed and why. `did`: what it does to a picture.
 * `forFile`: the call said they go in a file, so the chat draws none of them.
 */
function madeWords(r: ImagesMade, model: { id: string; name: string }, did: string, forFile: boolean): ToolResult {
  const why = failedWords(r.failed, r.made.length + r.failed.length, model)
  if (r.made.length === 0) return refusal(r.failed[0]!.why, `${NOTHING}. ${why}`)
  const images = r.made.map(m => ({ file_id: m.fileId, name: m.name, path: `inputs/${m.name}`, type: kindOf(m.contentType).type, bytes: m.bytes, size: formatSize(m.bytes) }))
  const one = images.length === 1
  const again = r.made.filter(m => m.again === true)
  // Said so the agent doesn't tell the person a new picture was made, or paid for, when one was only fetched. It keeps
  // the name its place had when it couldn't be saved, so a later Retry of that name isn't taken as a wish for one more.
  const fetched = again.length === 0 ? '' : ` ${again.map(m => `"${m.name}"`).join(', ')} ${again.length === 1 ? 'is a picture' : 'are pictures'} an earlier call made and paid for and couldn't save: fetched now under the same name, with nothing new charged. If the person asks for ${again.length === 1 ? 'it' : 'one of them'} again by that name, it is already ${forFile ? 'made' : 'here'}: say so, and make another only if they want a new one.`
  return answer(
    `${did} ${one ? '1 picture' : `${images.length} pictures`} with ${model.name}. `
    + (forFile
      ? `${one ? "It's" : "They're"} kept with this task, and the chat shows the file you put ${one ? 'it' : 'them'} in, not ${one ? 'the picture' : 'the pictures'}: don't link or list the ${one ? 'file' : 'files'}, and don't copy ${one ? 'it' : 'them'} to outputs/. Open ${one ? 'it' : 'them'} in inputs/ to use in the file.`
      : `${one ? "It's" : "They're"} saved, and the person sees ${one ? 'it' : 'them'} under your answer: don't link or list the ${one ? 'file' : 'files'}, and don't copy ${one ? 'it' : 'them'} to outputs/. `
        + `If not every picture of this answer is one you're delivering, name the results with show_images once the last one is there, before your final text. `
        + `To look at one, or to use it in a deck, a PDF or a page, open it in inputs/ in this answer (in outputs/ from the next one).`)
    + fetched
    + `${r.failed.length === 0 ? '' : ` Not made: ${why} Say which.`}\n${images.map(i => `- ${i.path} (file_id: ${i.file_id}, ${i.type}, ${i.size})`).join('\n')}`,
    { model: model.id, images, ...(r.failed.length > 0 ? { not_made: r.failed } : {}) },
  )
}

export const makeImage: ToolHandler = tool({
  input: MakeImageInputSchema,
  async call(args, scope, deps) {
    // The egress always passes it; a server built without it is a wiring bug, never a quiet refusal.
    if (deps.images === undefined) throw new Error('make_image: no image models in the MCP deps')
    const choices = await deps.images.choices()
    if (choices === null || choices.default === undefined) return refusal('switched_off', OFF_TEXT)
    const model = IMAGE_MODELS[args.model ?? IMAGE_MODEL_OF[choices.default]]
    const on = modelsOn(choices)
    if (!on.includes(model)) {
      return refusal('model_off', `${NOTHING}: an Admin has turned off ${model.name} in Settings, Models. Use ${on.map(m => m.id).join(' or ')} instead, if one can do it; if not, tell the person.`)
    }
    const { aspect } = args
    if (aspect !== undefined && !model.aspects.includes(aspect)) {
      const able = on.filter(m => m.aspects.includes(aspect)).map(m => m.id)
      return refusal('invalid_arguments', `${NOTHING}: ${model.id} makes ${model.aspects.join(', ')}, not ${aspect}. Pick one of those${able.length === 0 ? `: no model that's on makes ${aspect}` : `, or a model that makes ${aspect}: ${able.join(' or ')}`}.`)
    }
    const { model: _id, for_file: forFile, ...ask } = args
    for (const option of OPTIONS) {
      if (ask[option] !== undefined && !model.takes.includes(option)) {
        const others = on.filter(m => m.takes.includes(option)).map(m => m.id)
        return refusal('invalid_arguments', others.length === 0 ? `${NOTHING}: ${model.id} has no ${option}, and no model that's on does. Leave it out.`
          : `${NOTHING}: ${model.id} has no ${option}, only ${others.join(' and ')} ${others.length > 1 ? 'do' : 'does'}. Leave it out, or use that model.`)
      }
    }
    const most = ask.mask === undefined ? model.maxReferences : model.maxWithMask ?? model.maxReferences
    if (ask.references.length > most) {
      return refusal('invalid_arguments', `${NOTHING}: ${model.id} takes up to ${most} references${ask.mask === undefined ? '' : ' with a mask'}, not ${ask.references.length}. Use fewer, or another model.`)
    }
    if (ask.mask !== undefined && ask.references.length === 0) return refusal('invalid_arguments', `${NOTHING}: a mask says what may change in a picture. Pass that picture as the first of the references.`)
    if (ask.mask !== undefined && ask.aspect !== undefined) return refusal('invalid_arguments', `${NOTHING}: an edit with a mask keeps the first reference's own shape. Leave aspect out.`)
    const gpt = GPT_IMAGE_KEYS.find(k => IMAGE_MODEL_OF[k] === model.id)
    const r = await deps.images.make(scoped(scope, forFile), {
      ...ask, model,
      ...(gpt !== undefined ? { quality: ask.quality ?? choices.quality[gpt] } : {}),
      ...(model.takes.includes('resolution') ? { resolution: ask.resolution ?? choices.resolution } : {}),
    }, choices)
    return 'refused' in r ? refusedWords(r, args.count, LESS) : madeWords(r, model, 'Made', forFile === true)
  },
})

export const removeBackground: ToolHandler = tool({
  input: RemoveBackgroundInputSchema,
  async call(args, scope, deps) {
    if (deps.images === undefined) throw new Error('remove_background: no image models in the MCP deps')
    const choices = await deps.images.choices()
    if (choices === null) return refusal('switched_off', OFF_TEXT)
    const r = await deps.images.cutOut(scoped(scope, args.for_file), args.images, choices)
    return 'refused' in r ? refusedWords(r, args.images.length, lessCutOuts(args.images.length)) : madeWords(r, CUTOUT_MODEL, 'Cut out', args.for_file === true)
  },
})

const NOT_CHOSEN = 'Nothing was chosen'
function choiceRefused(r: ChoiceRefused): ToolResult {
  if (r.refused === 'stopped') return refusal(r.refused, `${NOT_CHOSEN}: the task was stopped.`)
  const one = r.images.length === 1
  switch (r.refused) {
    case 'not_found': return refusal(r.refused, `${NOT_CHOSEN}: ${ids(r.images)} ${one ? "isn't a picture" : "aren't pictures"} of this answer. Name only pictures you made or saved in this answer: the file_id the image tool gave you, or the outputs/ path. One from an earlier answer already shows there: leave it out, or if they asked for it again in this answer, save a copy under a new name in outputs/ and name that.`)
    case 'not_a_picture': return refusal(r.refused, `${NOT_CHOSEN}: ${ids(r.images)} ${one ? "isn't a picture" : "aren't pictures"}. Leave ${one ? 'it' : 'them'} out: the person sees your other files anyway.`)
    case 'twice': return refusal(r.refused, `${NOT_CHOSEN}: ${ids(r.images)} ${one ? 'is' : 'are'} in the list twice (a file's id and its path are the same picture). Name each picture once.`)
  }
}

export const showImages: ToolHandler = tool({
  input: ShowImagesInputSchema,
  // Not held back by the switch for making images: the agent's own pictures are results too.
  async call({ images }, scope, deps) {
    if (deps.images === undefined) throw new Error('show_images: no image models in the MCP deps')
    const r = await deps.images.choose(scope, images)
    if ('refused' in r) return choiceRefused(r)
    const one = r.results.length === 1
    return answer(
      `The person sees ${one ? 'this picture' : `these ${r.results.length} pictures, in this order,`} as your ${one ? 'result' : 'results'}${r.drafts === 0 ? '' : `. The ${r.drafts === 1 ? 'other one is kept as a draft' : `other ${r.drafts} are kept as drafts`} they can open`}. Any other picture you saved in outputs/ in this answer shows after ${one ? 'it' : 'them'}: delete the ones you aren't delivering. Then write your answer, and don't link or list the files. If you still make or change a picture, call show_images again with the whole list.`,
      { results: r.results.map(f => ({ file_id: f.id, name: f.name })), drafts: r.drafts },
    )
  },
})
