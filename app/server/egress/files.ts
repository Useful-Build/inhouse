// The files route (p3-design 8.5), the chat always the grant's: `GET /files/` lists the chat's current saved files
// (attachments first; asked with `PROBE_HEADER`, with the hash of each one whose unchanged copy the runner may keep
// without a GET), `GET /files/<path>` reads one (304 for a binary file the runner already holds, named by its own hash),
// `PUT /files/<path>` saves one, only under `outputs/`. A PUT takes
// one of the turn's 50 output slots with a conditional insert, streams the body into R2 (files-io/bytes.ts: its
// declared length, 50 MiB at most; the type by magic bytes from its first bytes; the `x-inhouse-sha256` against the
// bytes, before the last of them is written) with that checksum (R2 verifies and keeps it), and leaves the row `pending`
// until the runner's `file_saved` confirms it. Any refusal after the slot was taken frees the slot in the same `finally`.
// `<path>` arrives with each segment `encodeURIComponent`-encoded. A text-like GET is captured for the fetch leak check
// (taint.ts) before its bytes go back: past 5,000 tokens into the file's own filter; more than a file may hold
// (200,000), or more than the live filters have room for, refuse it (`FILE_TOO_MANY_TOKENS`), and any other capture
// failure refuses it too (fail closed). A PNG, JPEG, GIF or WebP GET is captured the same way for the text it
// carries (files-io/image-text.ts, #913): one past its bounds, or not well formed, is refused as a file it can't read.
// A PUT with `x-inhouse-preview-of` is a saved deck's PDF preview instead (`previewPut`): kept on the deck's row.
import { PROBE_HEADER } from '../../shared/files/probe.ts'
import { PPTX_TYPE, PREVIEW_MAX_BYTES, PREVIEW_OF_HEADER, PREVIEW_TYPE } from '../../shared/files/preview.ts'
import { badFileName } from '../../shared/files/names.ts'
import { FILE_TOO_BIG_TO_CHECK, FILE_TOO_MANY_TOKENS } from '../../shared/protocol/file-refusals.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { declaredLength, streamFile } from '../files-io/bytes.ts'
import type { FileRefusal } from '../files-io/bytes.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES, TOOL_VIDEO_TYPES } from '../files-io/caps.ts'
import { imageText, ImageUnreadable, isImageTextType } from '../files-io/image-text.ts'
import type { EgressDeps } from './deps.ts'
import { jsonAnswer } from './http.ts'
import { isTextLikeContentType, TaintOverflowError, type CaptureTaint } from './taint.ts'
import { safeError } from '../safe-error.ts'

const SHA256 = /^[0-9a-f]{64}$/
const REFUSED_STATUS: Record<FileRefusal, 400 | 413 | 415> = { too_large: 413, length_required: 400, length_mismatch: 400, type_not_allowed: 415, hash: 400 }

/**
 * Whether a run's read of a file of this type is captured for the leak check. Only a file it isn't may be kept by a
 * runner unread (the listing's `sha256`) or answered 304 unread: any other is read here in every run.
 */
const isCaptured = (contentType: string): boolean => isImageTextType(contentType) || isTextLikeContentType(contentType)

/** The path below `/files/`, decoded segment by segment; null when it can't be a chat file's name. */
function filePath(rest: string): string | null {
  let path: string
  try {
    path = rest.split('/').map(decodeURIComponent).join('/')
  } catch {
    return null
  }
  return badFileName(path) || path.length > 1024 ? null : path
}

export async function filesRoute(
  request: Request,
  urlPath: string,
  grant: RunGrant,
  d: EgressDeps,
  captureTaint: CaptureTaint,
): Promise<Response> {
  const chatId = grant.chatId
  if (urlPath === '/files/') {
    if (request.method !== 'GET') return jsonAnswer({ error: 'method' }, 405)
    const files = await d.files.listCurrent(chatId)
    // The runner brings files in in this order until its restore budget is spent. A video is the largest file a chat
    // holds and the one a run can use least, so videos go last: they are what's left out, not a sheet or a picture.
    const video = (f: { contentType: string }) => TOOL_VIDEO_TYPES.includes(f.contentType)
    const ordered = [...files.filter(f => !video(f)), ...files.filter(video)]
    const asked = request.headers.get(PROBE_HEADER) === '1'
    /** The hash to list, if any. A stored value that isn't a hash is left out, so the runner asks for that one file. */
    const hash = (f: { contentType: string; sha256: string }) => {
      if (!asked || isCaptured(f.contentType)) return {}
      if (SHA256.test(f.sha256)) return { sha256: f.sha256 }
      d.log({ event: 'egress_file_hash_malformed', route: 'files', runner: d.runner })
      return {}
    }
    return jsonAnswer({ files: ordered.map(f => ({ path: f.path, bytes: f.bytes, ...hash(f) })) })
  }
  const path = filePath(urlPath.slice('/files/'.length))
  if (path === null) return jsonAnswer({ error: 'bad_name' }, 400)

  if (request.method === 'GET') {
    const f = await d.files.currentAt(chatId, path)
    if (!f) return jsonAnswer({ error: 'not_found' }, 404)
    const held = request.headers.get('x-inhouse-sha256')
    /** Captures what's read for the leak check; a refusal to answer when it can't (fail closed). */
    const captured = async (text: string): Promise<Response | null> => {
      try {
        await Promise.all([
          captureTaint(text, { route: 'files', contentType: f.contentType }),
          // What people and other tools put in the chat, never the agent's own files: those cite the pages it found.
          path.startsWith('inputs/') ? d.recordLinks.capture(chatId, text, { ownLinks: false }) : undefined,
        ])
        return null
      } catch (err) {
        // Too many tokens to track for this file: refused with a plain reason, never served (fail closed).
        if (err instanceof TaintOverflowError) {
          d.log({ event: 'egress_taint_capture_refused', route: 'files', reason: 'too_many_tokens', runner: d.runner })
          return jsonAnswer({ error: FILE_TOO_MANY_TOKENS.error }, FILE_TOO_MANY_TOKENS.status)
        }
        d.log({ event: 'egress_taint_capture_failed', route: 'files', error: safeError(err), runner: d.runner })
        return jsonAnswer({ error: 'internal' }, 500)
      }
    }
    if (isImageTextType(f.contentType)) {
      // An image's text is captured too: walked before any answer about it, 304 for the runner's own
      // copy included (that copy is read in this run). A probe for a copy that isn't this file's reads nothing (204).
      if (request.headers.get(PROBE_HEADER) === '1' && held !== f.sha256) return new Response(null, { status: 204 })
      const scanned = await d.files.readBytes(f)
      if (!scanned) return jsonAnswer({ error: 'not_found' }, 404)
      let text: string
      try {
        text = await imageText(scanned, f.contentType)
      } catch (err) {
        if (!(err instanceof ImageUnreadable)) throw err
        // Past the bounds or not well formed: its text can't be checked, so it's refused with the same answer as a text
        // file too big to check (fail closed).
        d.log({ event: 'egress_taint_capture_refused', route: 'files', reason: 'too_big_to_check', image: err.code, runner: d.runner })
        return jsonAnswer({ error: FILE_TOO_BIG_TO_CHECK.error }, FILE_TOO_BIG_TO_CHECK.status)
      }
      const refused = await captured(text)
      if (refused) return refused
      if (held === f.sha256) return new Response(null, { status: 304 })
      const body = await d.files.readBytes(f)
      if (!body) return jsonAnswer({ error: 'not_found' }, 404)
      return new Response(body, { headers: { 'content-type': f.contentType, 'content-length': String(f.bytes) } })
    }
    // A runner that already holds this file (a warm one's copy from an earlier run) names its bytes' hash in
    // `x-inhouse-sha256`: when the stored file is binary (nothing in it is captured) and the hash is its own, nothing is
    // sent (304). This file's stored type decides, never the runner's look at its copy, and a text file is always served,
    // so each run's read of it is captured for the leak check (review of #916).
    if (held !== null && held === f.sha256 && !isCaptured(f.contentType)) return new Response(null, { status: 304 })
    // A warm runner over its budget only asks whether it may keep its copy: nothing else is read or captured for it.
    if (request.headers.get(PROBE_HEADER) === '1') return new Response(null, { status: 204 })
    const body = await d.files.readBytes(f)
    if (!body) return jsonAnswer({ error: 'not_found' }, 404)
    if (isTextLikeContentType(f.contentType)) {
      // The leak check holds the bytes and their text at once: a Worker can't for a 50 MB file (see TEXT_READ_MAX_BYTES).
      if (f.bytes > TEXT_READ_MAX_BYTES) {
        await body.cancel()
        d.log({ event: 'egress_taint_capture_refused', route: 'files', reason: 'too_big_to_check', runner: d.runner })
        return jsonAnswer({ error: FILE_TOO_BIG_TO_CHECK.error }, FILE_TOO_BIG_TO_CHECK.status)
      }
      const bytes = new Uint8Array(await new Response(body).arrayBuffer())
      const refused = await captured(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
      if (refused) return refused
      return new Response(bytes, { headers: { 'content-type': f.contentType, 'content-length': String(f.bytes) } })
    }
    return new Response(body, { headers: { 'content-type': f.contentType, 'content-length': String(f.bytes) } })
  }
  if (request.method !== 'PUT') return jsonAnswer({ error: 'method' }, 405)
  if (!path.startsWith('outputs/')) return jsonAnswer({ error: 'outputs_only' }, 403)
  const claimed = request.headers.get('x-inhouse-sha256')
  if (claimed === null || !SHA256.test(claimed)) return jsonAnswer({ error: 'hash' }, 400)
  const previewOf = request.headers.get(PREVIEW_OF_HEADER)
  if (previewOf !== null) return previewPut(request, path, grant, d, claimed, previewOf)

  // The declared length is checked before anything is reserved or written: a PUT that can't be kept (no length, one file
  // over the cap, bytes the answer has no room for) never opens its body and never reaches R2.
  const declared = declaredLength(request)
  if (declared === null) return jsonAnswer({ error: 'length_required' }, 400)
  if (declared > FILE_CAPS.maxFileBytes) return jsonAnswer({ error: 'too_large' }, 413)
  const id = d.newFileId()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const r2Key = chatFileKey(chatId, id)
  // The slot and the declared bytes are taken in one conditional insert, so once an answer is full every later PUT is
  // refused here and none of them commits a byte to R2.
  if (!(await d.files.reserveOutput({ id, chatId, turnId: grant.turnId, path, name, r2Key, nowMs: d.now(), bytes: declared }, FILE_CAPS.maxFilesPerTurn, { max: FILE_CAPS.maxAnswerBytes }))) {
    const held = await d.files.turnOutputs(grant.turnId)
    return held.count >= FILE_CAPS.maxFilesPerTurn ? jsonAnswer({ error: 'too_many' }, 409) : jsonAnswer({ error: 'answer_too_large' }, 413)
  }
  let kept = false
  /** R2 accepted the object: from here a failure must not leave it behind. */
  let written = false
  try {
    // `exact`: R2 checks the stored bytes against the runner's hash, and the runner confirms the save by it, so an HTML or
    // SVG file must come already made safe (the runner does it, with the same code) rather than be changed here. So what's
    // kept is the declared length, the bytes this answer reserved above.
    const saved = await streamFile(request, name, { max: FILE_CAPS.maxFileBytes, textMax: TEXT_READ_MAX_BYTES, sha256: claimed, exact: true, put: (body, contentType) => d.files.putBytes(r2Key, body, claimed, contentType) })
    if ('refused' in saved) return jsonAnswer({ error: saved.refused }, REFUSED_STATUS[saved.refused])
    if ('failed' in saved) {
      const e = saved.failed
      d.log({ event: 'egress_file_save_failed', route: 'files', error: e instanceof Error ? e.name : 'unknown' })
      return jsonAnswer({ error: 'save_failed' }, 502)
    }
    written = true
    // No row changed: the slot is gone (the sweep expired it, or a purge deleted it), so nothing could confirm these
    // bytes: the object is deleted below, not left for the orphan sweep. A completion that throws is cleaned up the same way.
    if (!(await d.files.completeOutput(id, { contentType: saved.contentType, bytes: saved.bytes, sha256: saved.sha256 }))) {
      return jsonAnswer({ error: 'conflict' }, 409)
    }
    kept = true
    return jsonAnswer({ path, bytes: saved.bytes, contentType: saved.contentType }, 201)
  } finally {
    if (!kept) {
      // A drop that throws (it may have committed first) is logged on its own; the object is then judged by the row's state.
      try {
        await d.files.dropOutput(id)
      } catch (e) {
        d.log({ event: 'egress_file_drop_failed', route: 'files', error: e instanceof Error ? e.name : 'unknown' })
      }
      if (written) await discardObject(d, id, r2Key)
    }
  }
}

class NotAPreview extends Error {}

/**
 * A deck's PDF preview (`PREVIEW_OF_HEADER`): kept beside the deck this turn saved at `path` with that hash, never as a
 * file of its own (no slot of the turn's 50, no Library row), its bytes counted toward the answer's total from the
 * reservation on. A PDF only, of its declared length, under the one-file cap and PREVIEW_MAX_BYTES (the side panel opens no larger), checked against its claimed hash as any
 * output is; a deck with a preview already, or none at that path and hash, refuses it (409). The runner's
 * `file_preview` confirms it; a refusal after the reservation lets it go in the same `finally`.
 */
async function previewPut(request: Request, path: string, grant: RunGrant, d: EgressDeps, claimed: string, previewOf: string): Promise<Response> {
  if (!SHA256.test(previewOf)) return jsonAnswer({ error: 'hash' }, 400)
  const declared = declaredLength(request)
  if (declared === null) return jsonAnswer({ error: 'length_required' }, 400)
  if (declared > Math.min(FILE_CAPS.maxFileBytes, PREVIEW_MAX_BYTES)) return jsonAnswer({ error: 'too_large' }, 413)
  const slot = await d.files.reservePreview(
    { chatId: grant.chatId, turnId: grant.turnId, path, sha256: previewOf, contentType: PPTX_TYPE, bytes: declared },
    { max: FILE_CAPS.maxAnswerBytes },
  )
  if (slot === null) return jsonAnswer({ error: 'preview_refused' }, 409)
  let kept = false
  try {
    const saved = await streamFile(request, 'preview.pdf', {
      max: Math.min(FILE_CAPS.maxFileBytes, PREVIEW_MAX_BYTES), textMax: TEXT_READ_MAX_BYTES, sha256: claimed, exact: true,
      // Async, so a refusal is the put's rejection (streamFile's `failed`), never a throw out of streamFile.
      put: async (body, contentType) => {
        if (contentType !== PREVIEW_TYPE) throw new NotAPreview()
        return d.files.putBytes(slot.r2Key, body, claimed, contentType)
      },
    })
    if ('refused' in saved) return jsonAnswer({ error: saved.refused }, REFUSED_STATUS[saved.refused])
    if ('failed' in saved) {
      if (saved.failed instanceof NotAPreview) return jsonAnswer({ error: 'type_not_allowed' }, 415)
      d.log({ event: 'egress_preview_save_failed', route: 'files', error: saved.failed instanceof Error ? saved.failed.name : 'unknown' })
      return jsonAnswer({ error: 'save_failed' }, 502)
    }
    kept = true
    return jsonAnswer({ path, bytes: saved.bytes, contentType: saved.contentType }, 201)
  } finally {
    if (!kept) {
      // The reservation goes first, then whatever R2 may hold under the key (deleting a key that has nothing is fine).
      try {
        await d.files.dropPreview(slot.id)
        await d.files.deleteBytes(slot.r2Key)
      } catch (e) {
        d.log({ event: 'egress_preview_drop_failed', route: 'files', error: e instanceof Error ? e.name : 'unknown' })
      }
    }
  }
}

/**
 * Deletes the object of an output that wasn't kept, once the ledger confirms its row is gone (a row still there, saved or
 * pending, keeps its object: the sweep or the confirmation owns it). A cleanup that fails is
 * logged and the object is left to the orphan sweep: the answer to the PUT is already the failure that got us here.
 */
async function discardObject(d: EgressDeps, id: string, r2Key: string): Promise<void> {
  try {
    if ((await d.files.outputState(id)) !== null) return
    await d.files.deleteBytes(r2Key)
  } catch (e) {
    d.log({ event: 'egress_file_cleanup_failed', route: 'files', error: e instanceof Error ? e.name : 'unknown' })
  }
}
