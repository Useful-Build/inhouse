import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentError } from '../agent/types'
import { dictationErrorText, startRecording } from './dictation-recorder'

afterEach(() => vi.unstubAllGlobals())

/** A stream with tracks that remember being stopped, and a MediaRecorder that can be made to throw. */
function setup(o: { construct?: boolean; start?: boolean; noRecorder?: boolean; noMedia?: boolean } = {}) {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  const getUserMedia = vi.fn(async () => ({ getTracks: () => tracks }))
  vi.stubGlobal('navigator', o.noMedia ? {} : { mediaDevices: { getUserMedia } })
  if (!o.noRecorder) {
    vi.stubGlobal('MediaRecorder', class {
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: unknown = null
      onstop: (() => void) | null = null
      constructor() { if (o.construct) throw new DOMException('bad stream', 'NotSupportedError') }
      start() { if (o.start) throw new DOMException('cannot start', 'InvalidStateError'); this.state = 'recording' }
      stop() { this.state = 'inactive'; this.onstop?.() }
    })
  }
  return { tracks, getUserMedia }
}

describe('startRecording releases the microphone on every failure', () => {
  it('stops every track when the MediaRecorder cannot be made', async () => {
    const { tracks } = setup({ construct: true })
    await expect(startRecording()).rejects.toThrow('bad stream')
    for (const t of tracks) expect(t.stop).toHaveBeenCalledTimes(1)
  })
  it('stops every track when start() throws', async () => {
    const { tracks } = setup({ start: true })
    await expect(startRecording()).rejects.toThrow('cannot start')
    for (const t of tracks) expect(t.stop).toHaveBeenCalledTimes(1)
  })
  it('cancel stops the tracks and drops the clip', async () => {
    const { tracks } = setup()
    const r = await startRecording()
    r.cancel()
    for (const t of tracks) expect(t.stop).toHaveBeenCalledTimes(1)
  })
  it('says NotSupportedError, without asking for the microphone, where there is no MediaRecorder or no getUserMedia', async () => {
    const a = setup({ noRecorder: true })
    await expect(startRecording()).rejects.toMatchObject({ name: 'NotSupportedError' })
    expect(a.getUserMedia).not.toHaveBeenCalled()
    setup({ noMedia: true })
    await expect(startRecording()).rejects.toMatchObject({ name: 'NotSupportedError' })
  })
})

describe('dictationErrorText', () => {
  it('names a blocked microphone, a missing one, an unsupported browser and the server refusals', () => {
    expect(dictationErrorText(new DOMException('x', 'NotAllowedError'))).toMatch(/blocked/)
    expect(dictationErrorText(new DOMException('x', 'NotFoundError'))).toMatch(/microphone/)
    expect(dictationErrorText(new DOMException('x', 'NotReadableError'))).toBe('The microphone is in use by another app. Close that app and try again.')
    expect(dictationErrorText(new DOMException('x', 'NotSupportedError'))).toBe("This browser can't record audio. Use a current Chrome, Edge, Firefox or Safari.")
    expect(dictationErrorText(new AgentError('invalid', 'x', { reason: 'too_long' }))).toMatch(/over a minute/)
    expect(dictationErrorText(new AgentError('invalid', 'x', { reason: 'empty' }))).toBe('That recording was too short. Speak a little longer.')
    expect(dictationErrorText(new AgentError('rate_limited', 'x', { reason: 'daily_limit' }))).toBe("You've used today's hour of dictation. It resets over the next day.")
    expect(dictationErrorText(new AgentError('rate_limited', 'x'))).toBe('Too many recordings in a row. Wait a moment and try again.')
    expect(dictationErrorText(new AgentError('unavailable', 'x'))).toMatch(/Couldn't turn that into text/)
    expect(dictationErrorText(new Error('boom'))).toMatch(/Couldn't turn that into text/)
  })
  it('has no em dash', () => {
    for (const e of [new DOMException('x', 'NotAllowedError'), new AgentError('invalid', 'x', { reason: 'empty' }), new Error('x')]) expect(dictationErrorText(e)).not.toContain('—')
  })
})
