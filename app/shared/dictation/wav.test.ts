import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { DICTATION_MAX_BYTES, DICTATION_MAX_SECONDS, DICTATION_SAMPLE_RATE, encodeWav, readWav } from './wav.ts'

const secs = (s: number) => encodeWav(new Float32Array(Math.round(s * DICTATION_SAMPLE_RATE)))

describe('encodeWav', () => {
  it('clips to the 16-bit range', () => {
    const wav = encodeWav(Float32Array.of(0, 1, -1, 2, -2))
    const v = new DataView(wav.buffer)
    expect([0, 1, 2, 3, 4].map(i => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768])
  })
})

describe('readWav', () => {
  it('reads the length from the header', () => {
    const r = readWav(secs(2))
    expect(r.ok && r.seconds).toBeCloseTo(2, 5)
  })
  it('accepts exactly the cap and refuses a sample over it', () => {
    expect(readWav(secs(DICTATION_MAX_SECONDS)).ok).toBe(true)
    expect(secs(DICTATION_MAX_SECONDS).length).toBe(DICTATION_MAX_BYTES)
    expect(readWav(encodeWav(new Float32Array(DICTATION_MAX_SECONDS * DICTATION_SAMPLE_RATE + 1)))).toEqual({ ok: false, reason: 'too_long' })
  })
  it('refuses a clip too short to hold speech', () => {
    expect(readWav(secs(0.1))).toEqual({ ok: false, reason: 'empty' })
    expect(readWav(secs(0))).toEqual({ ok: false, reason: 'empty' })
  })
  it('refuses anything that is not this exact format', () => {
    const good = secs(1)
    const bad = (edit: (b: Uint8Array) => void) => { const b = good.slice(); edit(b); return readWav(b) }
    expect(readWav(new Uint8Array(10))).toEqual({ ok: false, reason: 'bad_type' })
    expect(readWav(new TextEncoder().encode('not audio at all, just some text that is long enough to have a header....'))).toEqual({ ok: false, reason: 'bad_type' })
    expect(bad(b => { b[0] = 0 })).toEqual({ ok: false, reason: 'bad_type' })
    expect(bad(b => { b[22] = 2 })).toEqual({ ok: false, reason: 'bad_type' }) // stereo
    expect(bad(b => { b[24] = 0x44; b[25] = 0xac; b[26] = 0 })).toEqual({ ok: false, reason: 'bad_type' }) // 44.1 kHz
    // A header that claims a short clip over a long body, or a long clip over a short body, is refused.
    expect(readWav(good.subarray(0, good.length - 2))).toEqual({ ok: false, reason: 'bad_type' })
    expect(readWav(new Uint8Array([...good, 0, 0]))).toEqual({ ok: false, reason: 'bad_type' })
  })
  test.prop([fc.integer({ min: 5000, max: 200_000 })])('what encodeWav writes, readWav reads back with the same length', n => {
    const r = readWav(encodeWav(new Float32Array(n)))
    expect(r.ok && r.seconds).toBeCloseTo(n / DICTATION_SAMPLE_RATE, 9)
  })
})
