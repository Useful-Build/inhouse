// One file's body, streamed into R2 with its checks: its declared length (the cap, and the bytes must
// match it), its type from its first bytes (the shared sniffer, never the name or a header), on the allowed list, and
// its SHA-256 counted as it streams. Both the egress's PUT and route 39 use it.
//
// Peak memory is a bounded prefix (`SNIFF_PREFIX_BYTES`) plus a chunk or two, never the file. The bytes go to R2 through
// a `FixedLengthStream` of the declared length (R2's `put` takes a stream only when its length is known). The last chunk
// is held back until the body has ended and every check passed. So a refused body never has its declared length written:
// the guarantee rests on that hold-back and on the documented `FixedLengthStream` error when too few bytes go through it.
// A refusal also aborts the stream, which (observed on the local R2, not documented) fails the put at once.
//
// HTML and SVG are the exception: they're read whole (`MARKUP_MAX_BYTES` at most, under `textMax`) and made safe
// (shared/files/safe-markup.ts), and what's written, hashed and answered is the safe text, never the bytes as sent.
import { MARKUP_TYPES, safeMarkup } from '../../shared/files/safe-markup.ts'
import { SNIFF_PREFIX_BYTES, sniffPrefix, sniffType } from '../../shared/files/sniff.ts'
import { MARKUP_MAX_BYTES, typeAllowed } from './caps.ts'

export { SNIFF_PREFIX_BYTES }

/** The types the sniffer gives a text body: a longer one is checked as text to its end as it streams. */
const TEXT_TYPES = new Set(['text/plain', 'text/csv', 'text/markdown', 'application/json'])

export type FileRefusal = 'too_large' | 'length_required' | 'length_mismatch' | 'type_not_allowed' | 'hash'

/** Writes the body (a stream of known length) to R2 as this type. */
export type FilePut = (body: ReadableStream<Uint8Array>, contentType: string) => Promise<unknown>

export interface StreamedFile {
  contentType: string
  sha256: string
  bytes: number
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')

/** The length a request declares (`Content-Length`, decimal digits only), or null when it declares none usable. */
export function declaredLength(request: Pick<Request, 'headers'>): number | null {
  const declared = request.headers.get('content-length')
  return declared === null || !/^\d{1,12}$/.test(declared) ? null : Number(declared)
}

/**
 * Streams a request's body to `put` with the checks above; `sha256` (hex) is the hash the sender claims, if any. Answers
 * the file as kept, a refusal (nothing committed in R2), or `failed` with the error `put` threw. `max` bounds any file,
 * `textMax` a text one (by its sniffed type). The length must be declared (browsers and the runner's fetch both send it).
 * `exact`: an HTML or SVG body must already be safe (the runner makes it so before it hashes it, and confirms the save
 * by that hash), else it's refused rather than changed. `types`: the types this caller keeps, in place of the list a
 * person's or the agent's file is held to (the server's own save of a tool's media, egress/media.ts). The body may be a
 * fetched response's as well as a request's: only its declared length and its bytes are read.
 */
export async function streamFile(request: Pick<Request, 'headers' | 'body'>, name: string, o: { max: number; textMax: number; sha256?: string; exact?: boolean; types?: readonly string[]; put: FilePut }): Promise<StreamedFile | { refused: FileRefusal } | { failed: unknown }> {
  const length = declaredLength(request)
  if (length === null) return { refused: 'length_required' }
  if (length > o.max) return { refused: 'too_large' }
  const reader = request.body?.getReader() ?? null
  const next = async (): Promise<Uint8Array | null> => {
    for (;;) {
      if (!reader) return null
      const r = await reader.read()
      if (r.done) return null
      if (r.value.byteLength > 0) return r.value
    }
  }
  const refuse = async (refused: FileRefusal) => {
    await reader?.cancel()
    return { refused }
  }

  // 1. The prefix, then the type from it (before anything is written).
  const prefixLength = Math.min(length, SNIFF_PREFIX_BYTES)
  const prefix = new Uint8Array(prefixLength)
  let read = 0
  let carry: Uint8Array | null = null
  while (read < prefixLength) {
    const c = await next()
    if (!c) return refuse('length_mismatch')
    const take = Math.min(c.byteLength, prefixLength - read)
    prefix.set(c.subarray(0, take), read)
    read += take
    if (take < c.byteLength) carry = c.subarray(take)
  }
  const whole = length === prefixLength
  // An Office file can name `[Content_Types].xml` last (openpyxl does): when the prefix's walk saw an Office folder and
  // ran out of bytes before that entry, the walk goes on as the body streams, and the body is refused at its end
  // (before its last chunk) if the entry never comes.
  const { contentType, zip, gif } = sniffPrefix(prefix, name, length)
  if (!(o.types ? o.types.includes(contentType) : typeAllowed(contentType))) return refuse('type_not_allowed')
  // HTML and SVG go whole through their own path (never streamed as sent): `MARKUP_MAX_BYTES` is at most `textMax`.
  if (MARKUP_TYPES.includes(contentType)) {
    if (length > Math.min(MARKUP_MAX_BYTES, o.textMax)) return refuse('too_large')
    return markupFile({ prefix, carry, length, contentType, name, next, refuse, ...o })
  }
  // A text body over `textMax` is refused before anything is written: the leak check can't read a bigger one back
  // (files-io/caps.ts `TEXT_READ_MAX_BYTES`), so a file kept would be left out of every restore. Only the prefix was read.
  if (TEXT_TYPES.has(contentType) && length > o.textMax) return refuse('too_large')
  // A longer body named `.json` keeps the JSON label once it passes the text check below (a label only: every download is
  // an attachment with nosniff and the sandbox CSP); otherwise it's plain text (`sniffPrefix`).
  // A longer text body stays text to its end: no NUL byte, valid UTF-8 (the sniffer's own rule, over every byte).
  const text = !whole && TEXT_TYPES.has(contentType) ? new TextDecoder('utf-8', { fatal: true }) : null
  const isText = (c: Uint8Array | null) => {
    if (!text) return true
    if (c?.includes(0)) return false
    try {
      text.decode(c ?? undefined, { stream: c !== null })
      return true
    } catch {
      return false
    }
  }

  // 2. The stream to R2, its hash beside it.
  // `crypto.DigestStream` (Workers docs); typed through the Workers class, as the DOM lib's `Crypto` in this build hides it.
  const digest = new (crypto as unknown as { DigestStream: typeof DigestStream }).DigestStream('SHA-256')
  const hashing = digest.getWriter()
  const fixed = new FixedLengthStream(length)
  const out = fixed.writable.getWriter()
  // Both writers error when a body is refused (that's the point): their `closed` promises and the digest then reject
  // unread.
  out.closed.catch(() => undefined)
  hashing.closed.catch(() => undefined)
  digest.digest.catch(() => undefined)
  const putDone: Promise<{ ok: true } | { ok: false; e: unknown }> = o.put(fixed.readable, contentType).then(
    () => ({ ok: true }),
    (e: unknown) => ({ ok: false, e }),
  )
  const stop = async (refused: FileRefusal | null) => {
    // The declared length was never written (the last chunk is held), so the put can't complete; aborting the writer
    // also fails it at once (observed, not documented). The writer is already errored when the put failed first; its
    // abort then has nothing left to do.
    await out.abort(new Error(refused ?? 'put_failed')).catch(() => undefined)
    await hashing.abort()
    const put = await putDone
    await reader?.cancel()
    if (refused) return { refused }
    return { failed: put.ok ? new Error('put ended before its body') : put.e }
  }
  const feed = async (c: Uint8Array) => {
    if (!isText(c)) return false
    await hashing.write(c)
    return true
  }
  // A chunk is written while the put still reads; a put that ended (failed, or done too early) or a refused write stops it.
  const send = (c: Uint8Array) => Promise.race([
    out.ready.then(() => out.write(c)).then(() => true, () => false),
    putDone.then(() => false),
  ])

  try {
    let held: Uint8Array | null = prefixLength > 0 ? prefix : null
    if (held && !(await feed(held))) return await stop('type_not_allowed')
    for (;;) {
      const c = carry ?? (await next())
      carry = null
      if (!c) break
      if (read + c.byteLength > length) return await stop('length_mismatch')
      if (!(await feed(c))) return await stop('type_not_allowed')
      zip?.push(c)
      gif?.push(c)
      // A GIF walk that went wrong is refused at once; one that ends short of its trailer, below.
      if (gif?.bad) return await stop('type_not_allowed')
      read += c.byteLength
      if (held && !(await send(held))) return await stop(null)
      held = c
    }
    if (read !== length) return await stop('length_mismatch')
    if (!isText(null)) return await stop('type_not_allowed')
    if (zip && !zip.contentTypes) return await stop('type_not_allowed')
    if (gif && !gif.finish()) return await stop('type_not_allowed')
    await hashing.close()
    const sha256 = hex(await digest.digest)
    if (o.sha256 !== undefined && sha256 !== o.sha256) return await stop('hash')
    if (held && !(await send(held))) return await stop(null)
    // A close that fails means the put failed too: its error is the one to answer.
    await Promise.race([out.close().catch(() => undefined), putDone])
    const put = await putDone
    if (!put.ok) return { failed: put.e }
    return { contentType, sha256, bytes: length }
  } catch (e) {
    // The body's read failed (a client that went away): stop the put too, so it doesn't stay open, then rethrow. The
    // stop's own cleanup can fail on the same broken body; the read's error is the one that matters.
    await stop(null).catch(() => undefined)
    throw e
  }
}

/**
 * An HTML or SVG body (at most `MARKUP_MAX_BYTES`, its prefix already read): the rest read in, the whole checked as
 * text (no NUL, valid UTF-8) and against the claimed hash, made safe, and the safe text written and answered. The put
 * starts only once every check passed, so a refusal writes nothing.
 */
async function markupFile(m: {
  prefix: Uint8Array; carry: Uint8Array | null; length: number; contentType: string; name: string; sha256?: string; exact?: boolean; put: FilePut; max: number; textMax: number
  next: () => Promise<Uint8Array | null>; refuse: (r: FileRefusal) => Promise<{ refused: FileRefusal }>
}): Promise<StreamedFile | { refused: FileRefusal } | { failed: unknown }> {
  const body = new Uint8Array(m.length)
  body.set(m.prefix)
  let read = m.prefix.length
  for (let c = m.carry ?? (await m.next()); c !== null; c = await m.next()) {
    if (read + c.byteLength > m.length) return m.refuse('length_mismatch')
    body.set(c, read)
    read += c.byteLength
  }
  if (read !== m.length) return { refused: 'length_mismatch' }
  if (m.sha256 !== undefined && hex(await crypto.subtle.digest('SHA-256', body)) !== m.sha256) return { refused: 'hash' }
  if (body.includes(0)) return { refused: 'type_not_allowed' }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return { refused: 'type_not_allowed' }
  }
  const safe = safeMarkup(m.contentType, text)
  if (safe === null) return { refused: 'type_not_allowed' }
  const out = new TextEncoder().encode(safe)
  // `exact` compares the bytes, never the decoded text: the decoder drops a UTF-8 BOM, so a body with one equals its text
  // and would be kept three bytes short of the length and hash it was sent under (R2 then refuses the save).
  if (m.exact && (safe !== text || out.length !== body.length || out.some((b, i) => b !== body[i]))) return { refused: 'type_not_allowed' }
  // The cap holds for what's kept, too: escaped again, an SVG of `&` grows five times, and a stamp takes HTML at the cap
  // past it. The smallest of the caps counts: a configured one below `MARKUP_MAX_BYTES` can be passed by that growth.
  if (out.length > Math.min(MARKUP_MAX_BYTES, m.textMax, m.max)) return { refused: 'too_large' }
  // The safe text is still its type (safe-markup.ts promises it); a file that would change type on its next save isn't kept.
  if (sniffType(out, m.name) !== m.contentType) throw new Error(`markupFile: the safe ${m.contentType} no longer sniffs as itself`)
  const sha256 = hex(await crypto.subtle.digest('SHA-256', out))
  const fixed = new FixedLengthStream(out.length)
  const writer = fixed.writable.getWriter()
  writer.closed.catch(() => undefined)
  const putDone: Promise<{ ok: true } | { ok: false; e: unknown }> = m.put(fixed.readable, m.contentType).then(
    () => ({ ok: true }),
    (e: unknown) => ({ ok: false, e }),
  )
  // As `send` above: the body is written while the put still reads; a put that ended first (failed, or done without it) fails the save.
  const wrote = await Promise.race([writer.write(out).then(() => writer.close()).then(() => true, () => false), putDone.then(() => false)])
  if (!wrote) await writer.abort(new Error('put_failed')).catch(() => undefined)
  const put = await putDone
  if (!put.ok) return { failed: put.e }
  if (!wrote) return { failed: new Error('put ended before its body') }
  return { contentType: m.contentType, sha256, bytes: out.length }
}

/** A chat file id: `f_` + 128 random bits, base64url (FileIdSchema). */
export function newFileId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  return `f_${btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}
