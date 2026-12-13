import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { EDGE_LAP_MS, edgeLightDelay } from './chat-row-state'

const ms = (d: string) => {
  const m = /^(-?\d+)ms$/.exec(d)
  if (!m) throw new Error(`not a delay in ms: ${d}`)
  return Number(m[1])
}

test.prop([fc.string()], { numRuns: runs('default') })('an edge light starts at the same place in its lap for the same task, within one lap', id => {
  const d = ms(edgeLightDelay(id))
  expect(edgeLightDelay(id)).toBe(edgeLightDelay(id))
  expect(d).toBeLessThanOrEqual(0)
  expect(d).toBeGreaterThan(-EDGE_LAP_MS)
})

test('working rows with different task ids start their lights at different places', () => {
  const ids = ['chat-refunds', 'chat-returns', 'chat-black-friday', 'chat-inventory', 'chat-ads', 'chat-q4']
  expect(new Set(ids.map(edgeLightDelay)).size).toBe(ids.length)
})
