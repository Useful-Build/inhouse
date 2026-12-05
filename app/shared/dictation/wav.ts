// The clip a dictation uploads: 16 kHz, mono, 16-bit PCM in a WAV file. The browser decodes what MediaRecorder made (Chrome
// and Firefox record WebM, Safari MP4) and writes this one format, so the Worker never guesses at a codec and can read the
// clip's true length from its header, not from anything the client says.

export const DICTATION_SAMPLE_RATE = 16_000
/** The longest clip: the client stops recording here and the Worker refuses anything longer. */
export const DICTATION_MAX_SECONDS = 60
const HEADER_BYTES = 44
const BYTES_PER_SECOND = DICTATION_SAMPLE_RATE * 2
/** A full 60 seconds plus the header: the biggest clip that is accepted. */
export const DICTATION_MAX_BYTES = DICTATION_MAX_SECONDS * BYTES_PER_SECOND + HEADER_BYTES
/** The most the route reads (90 seconds' worth), so a clip a little over the cap is told it is too long; anything bigger is refused unread. */
export const DICTATION_READ_CAP_BYTES = 90 * BYTES_PER_SECOND + HEADER_BYTES
/** Clips shorter than this (a stray tap) hold no speech. */
export const DICTATION_MIN_SECONDS = 0.3

/** A mono float signal at `DICTATION_SAMPLE_RATE` (-1 to 1) as a WAV file. */
export function encodeWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(HEADER_BYTES + samples.length * 2)
  const v = new DataView(out.buffer)
  const tag = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)) }
  tag(0, 'RIFF'); v.setUint32(4, out.length - 8, true); tag(8, 'WAVE'); tag(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, DICTATION_SAMPLE_RATE, true); v.setUint32(28, BYTES_PER_SECOND, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  tag(36, 'data'); v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    v.setInt16(HEADER_BYTES + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true)
  }
  return out
}

export type WavRead = { ok: true; seconds: number } | { ok: false; reason: 'bad_type' | 'too_long' | 'empty' }

/** Checks the bytes are exactly this format (the 44-byte header `encodeWav` writes, a data size that matches the file) and says how long they play. */
export function readWav(bytes: Uint8Array): WavRead {
  if (bytes.length < HEADER_BYTES) return { ok: false, reason: 'bad_type' }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3))
  const dataBytes = v.getUint32(40, true)
  const exact = tag(0) === 'RIFF' && tag(8) === 'WAVE' && tag(12) === 'fmt ' && tag(36) === 'data'
    && v.getUint32(16, true) === 16 && v.getUint16(20, true) === 1 && v.getUint16(22, true) === 1
    && v.getUint32(24, true) === DICTATION_SAMPLE_RATE && v.getUint16(34, true) === 16
    && dataBytes === bytes.length - HEADER_BYTES && dataBytes % 2 === 0
  if (!exact) return { ok: false, reason: 'bad_type' }
  const seconds = dataBytes / BYTES_PER_SECOND
  if (seconds > DICTATION_MAX_SECONDS) return { ok: false, reason: 'too_long' }
  if (seconds < DICTATION_MIN_SECONDS) return { ok: false, reason: 'empty' }
  return { ok: true, seconds }
}
