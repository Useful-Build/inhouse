import { expect, test } from 'vitest'
import { judgeStall } from './judge-stall.js'

test('a fast runner keeps the reference stall ceiling', () => {
  expect(judgeStall(10)).toEqual({ slowness: 1, ceiling: 200 })
})

test('the ceiling scales with the probe through the cap', () => {
  expect(judgeStall(25)).toEqual({ slowness: 2, ceiling: 400 })
  expect(judgeStall(50)).toEqual({ slowness: 4, ceiling: 800 })
})

test('timing is inconclusive only past the cap, even before rounding', () => {
  expect(judgeStall(50.01).ceiling).toBeNull()
  expect(judgeStall(72)).toEqual({ slowness: 5.76, ceiling: null })
})
