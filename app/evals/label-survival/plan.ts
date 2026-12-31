// What a run asks for: every case on every arm, and the most each picture can cost. An arm is one of the product's image
// models at one setting, read from the product's own list, so a model added there is in the next run.
import { readFileSync } from 'node:fs'
import { pixelSize } from '../../server/images/size.ts'
import { IMAGE_MODEL_IDS, IMAGE_MODELS, type ImageAsk, type ImageModel } from '../../server/model/image-models.ts'
import { maskOf, photoOf, type LabelCase } from './cases.ts'

export interface Arm { id: string; name: string; model: ImageModel; quality?: 'low' | 'high'; resolution?: '1K' | '2K' }

/** Each model at its usual setting, and at one higher where it has one. A model that takes no photo can't be asked to keep one, and a vector model draws marks, not photos. */
export const ARMS: readonly Arm[] = IMAGE_MODEL_IDS.map(id => IMAGE_MODELS[id]).filter(m => m.maxReferences > 0 && m.vector !== true).flatMap((model): Arm[] => {
  const key = model.id.split('/')[1]!
  if (model.takes.includes('quality')) return (['low', 'high'] as const).map(quality => ({ id: `${key}-${quality}`, name: `${model.name}, ${quality}`, model, quality }))
  if (model.takes.includes('resolution')) return (['1K', '2K'] as const).map(resolution => ({ id: `${key}-${resolution}`, name: `${model.name}, ${resolution}`, model, resolution }))
  return [{ id: key, name: model.name, model }]
})

export interface Item { id: string; arm: Arm; case: LabelCase; rep: number; worstMicro: number }

const address = (path: string, type: string): string => `data:${type};base64,${readFileSync(path).toString('base64')}`
/** The request as `make_image` would build it. */
export function askOf(item: Pick<Item, 'arm' | 'case'>): ImageAsk {
  const { arm, case: c } = item
  const photos = c.products.map(photoOf)
  const first = pixelSize(readFileSync(photos[0]!))
  if (first === null) throw new Error(`${photos[0]} has no size`)
  return {
    prompt: c.prompt, references: photos.map(p => address(p, 'image/jpeg')), first,
    ...(c.job === 'mask' ? { mask: address(maskOf(c.products[0]!), 'image/png') } : {}),
    ...(c.aspect ? { aspect: c.aspect } : {}), ...(arm.quality ? { quality: arm.quality } : {}), ...(arm.resolution ? { resolution: arm.resolution } : {}),
  }
}

export function planOf(arms: readonly Arm[], cases: readonly LabelCase[], reps: number): Item[] {
  return arms.flatMap(arm => cases.filter(c => (c.job !== 'mask' || arm.model.takes.includes('mask')) && c.products.length <= arm.model.maxReferences).flatMap(c => {
    const { references, first, mask, ...asked } = askOf({ arm, case: c })
    // The size changes the price of a masked edit alone, as in server/images/make.ts.
    const worstMicro = arm.model.worstMicro({ ...asked, references: references.length, ...(mask === undefined ? {} : { first }) })
    return Array.from({ length: reps }, (_, i) => ({ id: `${arm.id}_${c.id}_r${i + 1}`, arm, case: c, rep: i + 1, worstMicro }))
  }))
}

export const usd = (micro: number): number => micro / 1_000_000
export const worstOf = (items: readonly Item[]): number => items.reduce((sum, i) => sum + i.worstMicro, 0)
