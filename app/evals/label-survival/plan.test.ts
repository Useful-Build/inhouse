import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { pixelSize } from '../../server/images/size.ts'
import { IMAGE_MODEL_IDS, IMAGE_MODELS } from '../../server/model/image-models.ts'
import { LABEL_CASES, maskOf, photoOf, PRODUCTS } from './cases.ts'
import { promptOf, verdictOf } from './judge.ts'
import { ARMS, askOf, planOf } from './plan.ts'

it('tries every image model that takes a photo, and only one with a mask on the masked edits', () => {
  expect(new Set(ARMS.map(a => a.model.id))).toEqual(new Set(IMAGE_MODEL_IDS.filter(id => IMAGE_MODELS[id].vector !== true)))
  const plan = planOf(ARMS, LABEL_CASES, 1)
  expect(new Set(plan.map(i => i.id)).size).toBe(plan.length)
  expect(plan.filter(i => i.case.job === 'mask').every(i => i.arm.model.takes.includes('mask'))).toBe(true)
  expect(plan.filter(i => i.case.job === 'mask')).toHaveLength(PRODUCTS.length)
})

it('sends each product a photo and a mask that fit each other and the models', () => {
  for (const p of PRODUCTS) {
    const size = pixelSize(readFileSync(photoOf(p)))
    expect(size, p.id).toEqual({ width: 1200, height: 1200 })
    expect(pixelSize(readFileSync(maskOf(p))), p.id).toEqual(size)
  }
})

it('sends the pictures of a group in the order its prompt names them', () => {
  const group = LABEL_CASES.find(c => c.job === 'group')!
  const { references } = askOf({ arm: ARMS[0]!, case: group })
  expect(references.map(r => Buffer.from(r.split(',')[1]!, 'base64'))).toEqual(group.products.map(p => readFileSync(photoOf(p))))
  group.products.forEach((p, i) => { expect(group.prompt).toContain(`Image ${i + 1} is a ${p.thing}`) })
})

it("tells the judge neither which side is the photo nor what a label should say, and takes only a whole verdict", () => {
  const prompt = promptOf({ A: ['picture-1.jpg'], B: ['picture-1.png'] }, 1)
  expect(prompt).not.toMatch(/original|generated|edited|\bAI\b/i)
  for (const line of PRODUCTS.flatMap(p => p.lines)) expect(prompt).not.toContain(line)
  const whole = { words: 'same', logo: 'changed', colours: 'same', shape: 'hidden', why: 'Two waves, not three.' }
  expect(verdictOf(`Here:\n${JSON.stringify(whole)}`)).toEqual(whole)
  expect(() => verdictOf('{"words": "same", "logo": "same", "colours": "same", "why": ""}')).toThrow()
  expect(() => verdictOf('They look the same.')).toThrow('no JSON')
})
