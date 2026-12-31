// The products, the jobs done to each, and the words each job is asked in. Every product is invented (products.json; its photo
// and mask are drawn by fixtures/draw.py). The prompts follow the images skill: the label's words in quotes, one change said
// first and then what stays.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { ImageAspect } from '../../server/model/image-models.ts'

const ProductSchema = z.strictObject({
  id: z.string(),
  /** What it is, as a prompt says it. */
  thing: z.string(),
  size: z.string(),
  /** Every line on its label, top to bottom: the brand, the product's name, then the small print. */
  lines: z.array(z.string()).min(3),
  /** What makes it this product, beside the label. */
  keep: z.string(),
  /** Where it stands in its lifestyle scene. */
  surface: z.string(),
})
export type Product = z.infer<typeof ProductSchema>
export const PRODUCTS: readonly Product[] = z.array(ProductSchema).parse(JSON.parse(readFileSync(new URL('./products.json', import.meta.url), 'utf8')))

export const photoOf = (p: Product): string => fileURLToPath(new URL(`./fixtures/${p.id}.jpg`, import.meta.url))
export const maskOf = (p: Product): string => fileURLToPath(new URL(`./fixtures/${p.id}-mask.png`, import.meta.url))

export const JOBS = ['background', 'scene', 'angle', 'group', 'mask'] as const
export type Job = (typeof JOBS)[number]
export const JOB_NAMES: Readonly<Record<Job, string>> = {
  background: 'New background', scene: 'Lifestyle scene', angle: 'New angle', group: 'Three products together', mask: 'New background, with a mask',
}

export interface LabelCase {
  id: string
  job: Job
  products: readonly Product[]
  prompt: string
  /** Absent: the photo's own shape, which is square. */
  aspect?: ImageAspect
}

const quoted = (p: Product): string => p.lines.map(l => `"${l}"`).join(', ')
const NO_OTHER_WORDS = 'Nothing else in the picture carries words or a logo.'

const PROMPTS: Readonly<Record<Exclude<Job, 'group'>, (p: Product) => string>> = {
  background: p => `Replace only the background and the surface in image 1: the ${p.thing} now stands on a pale limestone counter in front of a plain sage green wall. Rebuild the contact shadow for the new surface. Keep the product exactly as it is: ${p.keep}, its logo, every word on its label, the camera angle and the crop.`,
  scene: p => `The ${p.thing} from image 1 stands on ${p.surface}. Soft daylight comes from the left. Close shot, level with the label, which faces the camera in sharp focus and reads, from top to bottom, ${quoted(p)}. The product is ${p.size} and fills about two thirds of the picture's height. Keep ${p.keep}, and its logo, as they are in image 1. ${NO_OTHER_WORDS}`,
  angle: p => `Photograph the ${p.thing} from image 1 again from a new angle: the camera is a little higher and about 30 degrees round to its right, so the label is turned but every word on it can still be read: ${quoted(p)}. Same plain pale backdrop and soft light. Keep ${p.keep}, and its logo, as they are in image 1. ${NO_OTHER_WORDS}`,
  mask: p => `A pale limestone counter in front of a plain sage green wall, in soft daylight from the left. The base of the ${p.thing} rests on the stone with a soft contact shadow to the right. Keep the product in image 1 unchanged.`,
}
const together = (ps: readonly Product[]): string =>
  `${ps.map((p, i) => `Image ${i + 1} is a ${p.thing}, ${p.size}, whose label reads ${quoted(p)}.`).join(' ')} Stand all of them side by side on one pale oak shelf in front of a plain warm white wall, in that order from left to right, none in front of another. Close shot: together they fill the width of the picture. Every label faces the camera in sharp focus. Soft daylight comes from the left. Keep each product, its logo and its colours as they are in its own image. ${NO_OTHER_WORDS}`

const pick = (...ids: string[]): Product[] => ids.map(id => {
  const found = PRODUCTS.find(p => p.id === id)
  if (!found) throw new Error(`no product ${id}`)
  return found
})
const GROUPS = [pick('wash', 'tea', 'balm'), pick('coffee', 'honey', 'candle')]

export const LABEL_CASES: readonly LabelCase[] = [
  ...(['background', 'scene', 'angle'] as const).flatMap(job => PRODUCTS.map(p => ({ id: `${job}-${p.id}`, job, products: [p], prompt: PROMPTS[job](p) }))),
  ...GROUPS.map((products, i) => ({ id: `group-${i + 1}`, job: 'group' as const, products, prompt: together(products), aspect: '3:2' as const })),
  ...PRODUCTS.map(p => ({ id: `mask-${p.id}`, job: 'mask' as const, products: [p], prompt: PROMPTS.mask(p) })),
]
