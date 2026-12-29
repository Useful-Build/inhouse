import { describe, expect, it } from 'vitest'
import { microphoneProblem } from './microphone'

describe('microphoneProblem', () => {
  it.each([
    ['NotAllowedError', /blocked/],
    ['NotFoundError', /Couldn't find a microphone/],
    ['NotReadableError', /in use by another app/],
  ])('says what to do about %s', (name, words) => {
    expect(microphoneProblem(new DOMException('x', name))).toMatch(words)
  })
})
