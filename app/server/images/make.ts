// One `make_image` or `remove_background` call, run here on the server: the agent's container has no way out to a model or
// a file host. Both go one way (`produce`), so they share the limits, the money and what happens on a failure. In order:
//  1. the pictures to work from are read (the Library's files, this chat's own attachments and what this turn's agent wrote
//     to `outputs/`, nobody else's);
//  2. a place is taken for every picture before any is paid for (files-io/store.ts `reserveImages`): the turn's file
//     limits and the brand's day limit, in one insert, so calls at the same moment can't pass a limit together;
//  3. the spend gate admits the call as it does a model call (do/brand-agent/gate.ts), at its most expensive outcome, so
//     its price counts toward the month's cap under the image model's own name;
//  4. the pictures are made, and each is saved to the chat the moment it's in, so one that fails costs the others nothing;
//  5. the gate gets what was spent: what the answer says was billed, else the picture's price; a request the service refused
//     is free, one that went out and never answered counts whole (it may have been billed), one never sent is free.
// A picture the model made and that didn't reach the chat (its download or its save failed, or the task was stopped first)
// is paid for all the same. Its place is kept as owed, with the address the answer gave for it, and the same call made
// again in that chat fetches that picture: nothing is asked of the model and nothing goes to the gate (steps 2, then 4).
// It keeps the name its place first had through every try, so each place it left empty asks for the picture that came.
// It is given up, and the agent told that a new one costs again, once its address says no for good or fetching it again
// has failed `OWED_TRIES` times.
// A Stop closes the agent's request, which ends the work here: requests out are dropped, and a picture that lands after
// its turn is over is deleted.
import { z } from 'zod'
import type { ImageAsk, ImageModel, ImageRoute, ReferenceSize } from '../model/image-models.ts'
import { billedMicro, CUTOUT_MODEL, IMAGE_MODEL_OF, picturesOf } from '../model/image-models.ts'
import type { AdmitAnswer, ModelCallUsage } from '../do/brand-agent/ports.ts'
import type { EgressRpc } from '../egress/deps.ts'
import { IMAGE_CALL_MS, PreSendError, type CallMeta, type ImageUpstream } from '../egress/gateway.ts'
import { endsWith, fetchChecked, PICTURE_TYPES, type MediaDeps } from '../egress/media.ts'
import { readCapped } from '../db/handler-kit.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import { downloadName, FILE_CAPS } from '../files-io/caps.ts'
import type { FileStore } from '../files-io/store.ts'
import type { LibraryStore } from '../files/store.ts'
import { safeError } from '../safe-error.ts'
import type { ImageChoices } from '../../shared/image-models.ts'
import { dayFrom } from './day.ts'
import { OWED_MS, OWED_TRIES, REFERENCES_MAX_BYTES } from './limits.ts'
import { isTurned, pixelSize, svgShape, type PixelSize } from './size.ts'
import type { ImageNotMade, ImageRefusal } from '../../shared/contract/images.ts'
import { cleanSvg, MARKUP_MAX_BYTES } from '../../shared/files/safe-markup.ts'
import { sniffType } from '../../shared/files/sniff.ts'

/** What each picture is counted at toward the answer's file total until its size is known: the total's share of one file. */
export const IMAGE_HOLD_BYTES = FILE_CAPS.maxAnswerBytes / FILE_CAPS.maxFilesPerTurn
/** The same for a picture over 1K, which can be a file many times as large. */
export const LARGE_IMAGE_HOLD_BYTES = 4 * IMAGE_HOLD_BYTES
/** The largest picture kept: a 4K PNG is about 20 MB. Each is held whole, so fewer large ones are made at once. */
export const IMAGE_MAX_BYTES = 32 * 1024 * 1024
/** The types every image model reads. */
const REFERENCE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
/** Requests out at once; fewer when each carries heavy references or brings back a large picture. */
const AT_ONCE = 5
const AT_ONCE_HEAVY = 3
/** The same for large pictures to cut out: each one's bytes are held with its cut-out's. */
const CUTOUTS_AT_ONCE_HEAVY = 2
const HEAVY_REFERENCES_BYTES = 4 * 1024 * 1024
/** The gate's answer, all the requests, then one download: together under what the agent waits for (`INHOUSE_CALL_MS`, runner/src/session/call-ms.ts). */
export const ADMIT_MS = 20_000
export const WORK_MS = 300_000
export const DOWNLOAD_MS = 20_000
/** The call's lease at the gate is 60 seconds. */
const RENEW_EVERY_MS = 20_000
/** An answer's addresses; a picture sent inline is base64. */
const ANSWER_MAX_BYTES = 48 * 1024 * 1024

/** Whose turn it is. `signal` aborts when the agent's request is closed (a Stop). */
export interface ImageRun {
  chatId: string; turnId: string; requestId?: string; signal?: AbortSignal
  /** The call said its pictures are material for a file of this answer: the chat is told so, and holds no place for them. */
  forFile?: true
}
/**
 * `references` and `mask`: a Library file's id, an attachment's, or the `outputs/` path of a file this turn's agent wrote
 * (the runner sends that file just before the call, runner/src/session/make-image.ts).
 */
export interface ImagesAsk extends ImageAsk { model: ImageModel; count: number }

/** `again`: an earlier call paid for it, and this one only fetched it, under the name its place had then. */
export interface MadeImage { fileId: string; name: string; bytes: number; contentType: string; again?: true }
/**
 * One that isn't there: its place among the call's, the name the chat's Retry asks for it by, and for a cut-out the picture
 * it was of. `owed`: the model made it and was paid, and the same call made again fetches it without paying again.
 * `again`: an earlier call paid for it, and this one only tried to fetch it, so nothing new was charged for it.
 */
export interface ImageFailure { n: number; name: string; why: ImageNotMade; input?: string; owed?: true; again?: true }
export type ImagesRefused =
  /** `reference_turned`: its pixels lie on their side or upside down, with a note to turn them (`isTurned`). */
  | { refused: 'reference_not_found' | 'reference_type' | 'reference_turned'; fileIds: string[] }
  /** Smaller or larger than the model takes (`ImageModel.referenceSize`). */
  | { refused: 'reference_size'; fileIds: string[]; takes: ReferenceSize }
  /** `fileIds`: each of these alone; absent: all of them together. */
  | { refused: 'references_too_large'; fileIds?: string[] }
  | { refused: 'mask_type' }
  /** More pictures than can all be made in time at this quality; `most` can. */
  | { refused: 'too_slow'; most: number }
  /** The mask isn't the size of the first reference; null for a size that can't be read. */
  | { refused: 'mask_size'; mask: PixelSize | null; picture: PixelSize | null }
  | { refused: 'day_limit'; perDay: number; left: number }
  | { refused: 'answer_full' | MoneyRefusal | 'busy' | 'stopped' }
  /** The model's own route isn't set up on this account (`model`: its name): the other models still work. */
  | { refused: 'model_not_set_up'; model: string }
/** Which limit the call's price would pass: the brand's month, one answer's, the background job's, or what other running work leaves of them. */
type MoneyRefusal = 'spending_limit' | 'no_limit' | 'answer_limit' | 'job_limit' | 'money_held'
export type ImagesMade = { made: MadeImage[]; failed: ImageFailure[] }

export interface ImageDeps extends Pick<MediaDeps, 'fetch' | 'ownHosts' | 'record' | 'timeout' | 'newFileId' | 'now' | 'log'> {
  files: Pick<FileStore, 'inputsOf' | 'turnFileAt' | 'readBytes' | 'reserveImages' | 'imagesMadeSince' | 'putBytes' | 'completeOutput' | 'confirm' | 'dropOutput' | 'outputState' | 'deleteBytes' | 'oweImage' | 'takeOwed'>
  library: Pick<LibraryStore, 'live' | 'readObject'>
  rpc: Pick<EgressRpc, 'admitModelCall' | 'giveUpModelCall' | 'renewModelCall' | 'releaseModelCall' | 'emitTurnFile' | 'imagesNoted'>
  upstream: ImageUpstream
  /** Whether a model on the `direct` route can be called here (egress/gateway.ts `hasDirectRoute`). */
  directReady: boolean
  /** What the brand's Admins chose: how many pictures a day, and the model most of them come from. */
  choices: Pick<ImageChoices, 'perDay' | 'default'>
  /** Keeps why the provider refuses every picture, or that it no longer does (null). */
  noteRefusal(refusal: ImageRefusal | null): Promise<void>
  newCallId(): string
  setInterval(fn: () => void, ms: number): ReturnType<typeof setInterval>
  clearInterval(t: ReturnType<typeof setInterval>): void
}

/** Its name and path have no ending until its bytes say what type it is (`keep`): a provider may answer another than it was asked for. */
type Place = { id: string; name: string; path: string; r2Key: string }
/** A picture a model made that isn't in a chat yet: where it can be fetched, when it was made, and how often fetching it again has failed. */
type Owed = { source: string; sinceMs: number; tries: number }

/** A file's name, less its ending, from the prompt's first words, so the Library's search finds it, and a mark of the call's own. */
export function pictureName(prompt: string, mark: string, n: number): string {
  const words = prompt.normalize('NFKD').toLowerCase().match(/[a-z0-9]+/g) ?? []
  return [...words.slice(0, 5).join('-').slice(0, 40).split('-').filter(w => w !== ''), mark, n].join('-')
}

const base64 = (b: Uint8Array): string => {
  let out = ''
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(out)
}

interface Found { ref: string; type: string; bytes: number; read(): Promise<ReadableStream | null> }

/** The pictures these name, in order, each its own size at most: only files this person's team or this chat holds, and only pictures. */
async function lookUp(run: ImageRun, refs: readonly string[], d: ImageDeps): Promise<Found[] | ImagesRefused> {
  const found: Found[] = []
  const missing: string[] = []
  for (const ref of refs) {
    const f = ref.startsWith('outputs/') ? await d.files.turnFileAt(run.chatId, run.turnId, ref) : null
    // As this chat's own task: a picture it made that the Library's list leaves out is still its own to work on.
    const row = f === null ? await d.library.live(ref, { chat: run.chatId }) : null
    const own = f === null && row === null ? await d.files.inputsOf(run.chatId, [ref]) : null
    const mine = f ?? (own !== null && 'ok' in own ? own.files[0]! : null)
    if (row !== null) found.push({ ref, type: row.content_type, bytes: row.bytes, read: async () => (await d.library.readObject(row))?.body ?? null })
    else if (mine !== null) found.push({ ref, type: mine.contentType, bytes: mine.bytes, read: () => d.files.readBytes(mine) })
    else missing.push(ref)
  }
  if (missing.length > 0) return { refused: 'reference_not_found', fileIds: missing }
  const wrong = found.filter(f => !REFERENCE_TYPES.includes(f.type))
  return wrong.length > 0 ? { refused: 'reference_type', fileIds: wrong.map(f => f.ref) } : found
}

/** A found picture's bytes, or null when they're gone. */
async function bytesOfFound(f: Found): Promise<Uint8Array | null> {
  const body = await f.read()
  return body === null ? null : new Uint8Array(await new Response(body).arrayBuffer())
}
const dataAddress = (f: Found, bytes: Uint8Array) => `data:${f.type};base64,${base64(bytes)}`

/**
 * An error as OpenRouter words it (openrouter.ai/docs/api_reference/errors-and-debugging, read 2026-12-30), with the parts of
 * its `metadata` that say why. One that comes up while the picture is made can arrive under a 200. The gateway's own errors
 * have another shape: a list, each with its code.
 */
const OpenRouterErrorSchema = z.object({
  error: z.object({
    code: z.unknown(),
    metadata: z.object({ error_type: z.unknown(), limit_source: z.unknown(), flagged_input: z.unknown(), provider_name: z.unknown(), provider_code: z.unknown(), raw: z.unknown() }).partial().nullish().catch(null),
  }),
})
type OpenRouterError = z.infer<typeof OpenRouterErrorSchema>['error']

/**
 * The gateway's own codes for an account that can't pay (developers.cloudflare.com/ai-gateway/reference/troubleshooting/,
 * read 2026-12-30): no stored key and no credits to fall back on, a key the provider turned down, or a gateway that's off.
 * One of them is a plain 400, so the status isn't enough. Its rate limit (2018) and a short outage (7005) aren't here:
 * those pass by themselves.
 */
const CANT_PAY_CODE = /"(?:code|internalCode)"\s*:\s*"?(2009|2021|2036|2042|2044|2049|2052)\b/
const REFUSAL_OF_CODE: Record<string, ImageRefusal> = { 2009: 'login', 2021: 'credits', 2036: 'access', 2042: 'access', 2044: 'login', 2049: 'access', 2052: 'credits' }
const REFUSAL_OF_STATUS: Record<number, ImageRefusal> = { 401: 'login', 402: 'credits', 403: 'access' }
/** "Quota" alone isn't one of these: Google's limit per minute says it too, down to "check your plan and billing details". */
const CANT_PAY_WORDS = /insufficient[\w ]{0,40}(?:balance|credit|funds)|insufficient_quota/i
/** The gateway's "Failed to get response from provider", a plain 400. */
const NO_ANSWER_CODE = /"(?:code|internalCode)"\s*:\s*"?2005\b/

const POLICY_TYPES: readonly unknown[] = ['content_policy_violation', 'refusal']
const POLICY_WORDS = /content[_ ]policy|moderat|safety|flagged|request blocked/i
/** Whether OpenRouter says it was this request's words or pictures. */
const flagged = (error: OpenRouterError | null): boolean => POLICY_TYPES.includes(error?.metadata?.error_type) || error?.metadata?.flagged_input !== undefined
/** OpenRouter's 403 for a model its maker doesn't serve where the request came from: the others still work. */
const REGION_WORDS = /not available in your region/i

/** Why the account itself is refused, or null when this answer is only about this request. */
function refusalOf(status: number, body: string, error: OpenRouterError | null): ImageRefusal | null {
  const said = error?.metadata
  // First, as it quotes the prompt, whose words could be any of those below.
  if (flagged(error)) return null
  // Too much going on at once for the balance: free again once the requests that are out are paid for.
  if (said?.limit_source === 'openrouter_in_flight_budget') return null
  // Any other limit that isn't on how often: the balance, the key's own cap or a budget set on the account.
  if (said?.limit_source !== undefined && status !== 429) return 'credits'
  // The words next: "insufficient balance" also comes under the code for billing that isn't allowed.
  if (CANT_PAY_WORDS.test(body)) return 'credits'
  const code = CANT_PAY_CODE.exec(body)?.[1]
  if (code !== undefined) return REFUSAL_OF_CODE[code]!
  return POLICY_WORDS.test(body) || REGION_WORDS.test(body) ? null : REFUSAL_OF_STATUS[status] ?? null
}

/**
 * Refusals that hold for every model on the gateway: the gateway or its billing is off (2036, 2042, 2049), it has no key
 * stored (2044), or the balance they all share is too low (2052, and 2021 in those words); and OpenRouter's own of the
 * gateway's key or its credits, which each of them is paid from, but not one it passes on from a provider. Any other can
 * be one model's alone. A model on the direct route is paid from a key of its own, so none of this is read from its answers
 * (`spend`).
 */
const EVERY_MODEL_CODE = /"(?:code|internalCode)"\s*:\s*"?(?:2036|2042|2044|2049|2052)\b/
const SHARED_BALANCE_WORDS = /insufficient balance; add money to your gateway/i
/** Whether an error is OpenRouter's own word on our key or credits: one passed on from a provider carries that provider's detail. */
const ownWord = ({ metadata }: OpenRouterError): boolean =>
  metadata?.limit_source !== undefined || (metadata?.provider_name === undefined && metadata?.provider_code === undefined && metadata?.raw === undefined)
const refusesEveryModel = (refusal: ImageRefusal, body: string, error: OpenRouterError | null): boolean =>
  EVERY_MODEL_CODE.test(body) || SHARED_BALANCE_WORDS.test(body) || (error !== null && refusal !== 'access' && ownWord(error))

/** What an error answer means. The body is only searched for a refusal by policy or for payment, never logged or passed on. */
function failureOf(status: number, body: string, error: OpenRouterError | null): ImageNotMade {
  if (refusalOf(status, body, error) !== null) return 'setup'
  if (flagged(error) || POLICY_WORDS.test(body)) return 'policy'
  // A limit that isn't a refusal of the account is one that passes by itself.
  if (status === 429 || status === 529 || error?.metadata?.limit_source !== undefined) return 'busy'
  if (LATE.includes(status)) return 'late'
  if (NO_ANSWER_CODE.test(body) || REGION_WORDS.test(body)) return 'service'
  return status >= 400 && status < 500 ? 'rejected' : 'service'
}

/** Timed out on the way: at OpenRouter, at the gateway, or between the two (524). */
const LATE = [408, 504, 524]
/** Whether the request reached the provider and only its answer is missing. */
const wentUnanswered = (status: number, body: string): boolean => LATE.includes(status) || NO_ANSWER_CODE.test(body)

const hex = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map(x => x.toString(16).padStart(2, '0')).join('')
/**
 * What stands for a picture in the hash of a request: its type and the hash of its bytes. Its `data:` address, which the
 * request itself carries, is a third longer than the picture, and hashing the whole request would copy it twice more.
 */
const markOf = async (f: Found, bytes: Uint8Array): Promise<string> => `${f.type}:${await hex(bytes)}`
/**
 * What one picture is asked for, as a hash: the model, the way its request goes out, and the request for one picture
 * with each picture it carries named by its `markOf`.
 */
const askOf = (model: string, route: ImageRoute, body: Record<string, unknown>): Promise<string> =>
  hex(new TextEncoder().encode(JSON.stringify([model, route, body])))

const usageOf = (micro: number): ModelCallUsage => ({ inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro })

const aborted = (signal: AbortSignal) => new Promise<null>(resolve => {
  if (signal.aborted) resolve(null)
  signal.addEventListener('abort', () => resolve(null), { once: true })
})

/** What one call makes, and what each picture may cost. */
interface Work {
  /** The model, as the gate, the file rows and the Usage page know it. */
  model: string
  /** The most one picture costs, and its price when the answer names none. */
  price: number
  /** Their shape, for the places the chat holds for them. */
  shape: PixelSize
  /** Each picture's file name, less its ending. */
  names: readonly string[]
  /** What is asked for each picture, as a hash: two places with the same one are the same request to the same model. */
  asks: readonly string[]
  /** For a cut-out, what each is of, as the agent named it. */
  inputs?: readonly string[]
  /** The files can be many times a usual picture's size. */
  large: boolean
  /** Requests out at once. */
  lanes: number
  /** How long each may take. */
  callMs: number
  /** One request makes all of them. */
  several: boolean
  /** They come as SVG files (`ImageModel.vector`). */
  vector: boolean
  /** The way its requests go out. */
  route: ImageRoute
  /** All are of one prompt: once it's refused, it isn't sent again. */
  onePrompt: boolean
  /** The body of the request for these pictures (by their place in `names`). Throws when it can't be made: nothing is sent. */
  body(these: readonly number[]): Promise<Record<string, unknown>>
}

export async function makeImages(run: ImageRun, ask: ImagesAsk, d: ImageDeps): Promise<ImagesMade | ImagesRefused> {
  const { model, count } = ask
  // Before a place or any money is held: a call that can't be sent costs nothing and counts toward no limit.
  if (model.route === 'direct' && !d.directReady) return { refused: 'model_not_set_up', model: model.name }
  const found = await lookUp(run, [...ask.references, ...(ask.mask === undefined ? [] : [ask.mask])], d)
  if ('refused' in found) return found
  const total = found.reduce((sum, f) => sum + f.bytes, 0)
  if (total > REFERENCES_MAX_BYTES) return { refused: 'references_too_large' }
  const bytes: Uint8Array[] = []
  for (const f of found) {
    const b = await bytesOfFound(f)
    if (b === null) return { refused: 'reference_not_found', fileIds: [f.ref] }
    bytes.push(b)
  }
  const first = bytes[0] === undefined ? null : pixelSize(bytes[0])
  // Its size and a mask are both read off the pixels one way up: a model that turns the photo first would be asked for the
  // wrong shape, or keep the wrong pixels.
  if (bytes[0] !== undefined && (ask.mask !== undefined || (ask.aspect === undefined && model.keepsShape)) && isTurned(bytes[0])) {
    return { refused: 'reference_turned', fileIds: [found[0]!.ref] }
  }
  if (ask.mask !== undefined) {
    if (found.at(-1)!.type !== 'image/png') return { refused: 'mask_type' }
    const mask = pixelSize(bytes.at(-1)!)
    if (first === null || mask === null || first.width !== mask.width || first.height !== mask.height) return { refused: 'mask_size', mask, picture: first }
  }
  const takes = model.referenceSize
  if (takes !== undefined) {
    const unfit = ask.references.filter((_, i) => {
      const size = pixelSize(bytes[i]!)
      return size !== null && (Math.min(size.width, size.height) < takes.minEdge || size.width * size.height > takes.maxPixels)
    })
    if (unfit.length > 0) return { refused: 'reference_size', fileIds: unfit, takes }
  }
  const data = found.map((f, i) => dataAddress(f, bytes[i]!))
  const { mask, ...asked } = ask
  const rest = first === null ? asked : { ...asked, first }
  const sent: ImageAsk = mask === undefined ? { ...rest, references: data } : { ...rest, references: data.slice(0, -1), mask: data.at(-1)! }
  const large = (ask.resolution ?? '1K') !== '1K' || mask !== undefined
  const lanes = large || total > HEAVY_REFERENCES_BYTES ? AT_ONCE_HEAVY : AT_ONCE
  const callMs = model.requestMs?.[ask.quality ?? 'low'] ?? IMAGE_CALL_MS
  // One still out when the time is up is paid for and lost, so a call that may not finish isn't started. A lane saves each
  // picture before it asks for its next; the last one's save has its own time after the work's.
  const most = model.several ? count : Math.floor((WORK_MS + DOWNLOAD_MS) / (callMs + DOWNLOAD_MS)) * lanes
  if (count > most) return { refused: 'too_slow', most }
  const mark = newMark()
  const [w, h] = (ask.aspect ?? '1:1').split(':').map(Number) as [number, number]
  const kept = ask.aspect === undefined && ask.references.length > 0 && model.keepsShape ? first : null
  const marks = await Promise.all(found.map((f, i) => markOf(f, bytes[i]!)))
  const asked1 = await askOf(model.id, model.route, model.body(mask === undefined ? { ...rest, references: marks } : { ...rest, references: marks.slice(0, -1), mask: marks.at(-1)! }, 1))
  return produce(run, {
    shape: kept ?? { width: w, height: h }, model: model.id, price: model.worstMicro({ ...asked, references: ask.references.length, ...(mask === undefined || first === null ? {} : { first }) }),
    names: Array.from({ length: count }, (_, i) => pictureName(ask.prompt, mark, i + 1)),
    asks: Array.from({ length: count }, () => asked1),
    large, lanes, callMs, several: model.several, vector: model.vector === true, route: model.route, onePrompt: true,
    body: async these => model.body(sent, these.length),
  }, d)
}

/** A `remove_background` call: a cut-out of each of these pictures (named as `ImagesAsk`'s references are). */
export async function removeBackgrounds(run: ImageRun, refs: readonly string[], d: ImageDeps): Promise<ImagesMade | ImagesRefused> {
  const found = await lookUp(run, refs, d)
  if ('refused' in found) return found
  const over = found.filter(f => f.bytes > REFERENCES_MAX_BYTES)
  if (over.length > 0) return { refused: 'references_too_large', fileIds: over.map(f => f.ref) }
  // A cut-out is a new file: one that lost the photo's note to turn it would come back on its side.
  const turned: string[] = []
  const asks: string[] = []
  let first: Uint8Array | null = null
  for (const f of found) {
    const bytes = await bytesOfFound(f)
    if (bytes === null) return { refused: 'reference_not_found', fileIds: [f.ref] }
    if (isTurned(bytes)) turned.push(f.ref)
    asks.push(await askOf(CUTOUT_MODEL.id, CUTOUT_MODEL.route, CUTOUT_MODEL.body(await markOf(f, bytes))))
    first ??= bytes
  }
  if (turned.length > 0) return { refused: 'reference_turned', fileIds: turned }
  const mark = newMark()
  return produce(run, {
    shape: pixelSize(first!) ?? { width: 1, height: 1 }, model: CUTOUT_MODEL.id, price: CUTOUT_MODEL.micro,
    names: found.map((_, i) => pictureName('cut-out', mark, i + 1)), asks, inputs: refs,
    large: true, lanes: found.some(f => f.bytes > HEAVY_REFERENCES_BYTES) ? CUTOUTS_AT_ONCE_HEAVY : AT_ONCE, callMs: IMAGE_CALL_MS, several: false, vector: false, route: CUTOUT_MODEL.route, onePrompt: false,
    body: async ([i]) => {
      const f = found[i!]!
      const bytes = await bytesOfFound(f)
      if (bytes === null) throw new Error('a picture to cut out has no bytes')
      return CUTOUT_MODEL.body(dataAddress(f, bytes))
    },
  }, d)
}

const newMark = () => crypto.randomUUID().slice(0, 6)

/** Takes the places, pays, makes and saves: the pictures that came, and why each of the others didn't. */
async function produce(run: ImageRun, work: Work, d: ImageDeps): Promise<ImagesMade | ImagesRefused> {
  const nowMs = d.now()
  const callId = d.newCallId()
  const places: Place[] = work.names.map(name => {
    const id = d.newFileId()
    return { id, name, path: `outputs/${name}`, r2Key: chatFileKey(run.chatId, id) }
  })
  const today = dayFrom(nowMs)
  const slots = places.map(p => ({ ...p, chatId: run.chatId, turnId: run.turnId, nowMs, bytes: work.large ? LARGE_IMAGE_HOLD_BYTES : IMAGE_HOLD_BYTES }))
  if (!(await d.files.reserveImages(slots, { model: work.model, call: callId, draft: run.forFile === true }, { perTurn: FILE_CAPS.maxFilesPerTurn, answerBytes: FILE_CAPS.maxAnswerBytes, perDay: d.choices.perDay, dayFrom: today }))) {
    const { perDay } = d.choices
    const left = Math.max(0, perDay - await d.files.imagesMadeSince(today))
    return left < places.length ? { refused: 'day_limit', perDay, left } : { refused: 'answer_full' }
  }

  const made = new Map<Place, MadeImage>()
  const failed = new Map<Place, ImageNotMade>()
  /** The places whose bytes reached R2: one that isn't kept has them deleted. */
  const written = new Set<Place>()
  /** The places that hold a picture taken from an earlier call. */
  const owed = new Map<Place, Owed>()
  /** The places kept as owed. */
  const keptOwed = new Set<Place>()
  /** The places this call only fetches for. */
  let taken: ReadonlySet<Place> = new Set()
  const oweNow = async (p: Place, o: Owed) => {
    if (await owe(p, o, work.asks[places.indexOf(p)]!, written.has(p), d)) keptOwed.add(p)
  }
  try {
    // After the places, so a call the limits refuse takes nothing; before the money, so what is owed isn't bought again.
    for (const [i, p] of places.entries()) {
      const o = await d.files.takeOwed(run.chatId, work.asks[i]!, nowMs - OWED_MS, p.id)
      if (o === null) continue
      // Its place took the name the picture's place had: whatever comes of it is said under the name the person saw.
      Object.assign(p, { name: o.name, path: o.path })
      owed.set(p, { source: o.source, sinceMs: o.sinceMs, tries: o.tries })
    }
    taken = new Set(owed.keys())
    const refused = await spend(run, work, callId, places, { made, failed, written, owed, nowMs, owe: oweNow }, d)
    if (refused !== null) return refused
  } finally {
    for (const p of places) {
      if (made.has(p) || keptOwed.has(p)) continue
      // Taken and never tried (the call was refused its money, or ended first): owed as it was.
      const o = owed.get(p)
      if (o !== undefined) await oweNow(p, o)
      if (!keptOwed.has(p)) await drop(p, written.has(p), d)
    }
  }
  return {
    made: places.flatMap(p => made.get(p) ?? []),
    failed: notMadeOf(places, failed).map(f => ({
      ...f, ...(work.inputs === undefined ? {} : { input: work.inputs[f.n - 1]! }),
      ...(keptOwed.has(places[f.n - 1]!) ? { owed: true as const } : {}), ...(taken.has(places[f.n - 1]!) ? { again: true as const } : {}),
    })),
  }
}

/** The places that stay empty, each by its name: only the same picture, fetched by a later call, ever has it too. */
const notMadeOf = (places: readonly Place[], failed: ReadonlyMap<Place, ImageNotMade>) =>
  places.flatMap((p, i) => (failed.has(p) ? [{ n: i + 1, name: p.name, why: failed.get(p)! }] : []))

/** Frees a place with no picture kept in it. The object goes only once its row has: a row the turn's own confirm saved keeps it. */
async function drop(p: Place, written: boolean, d: ImageDeps): Promise<void> {
  try {
    await d.files.dropOutput(p.id)
    if (written && (await d.files.outputState(p.id)) === null) await d.files.deleteBytes(p.r2Key)
  } catch (e) {
    d.log({ event: 'image_cleanup_failed', error: safeError(e) })
  }
}

/**
 * Keeps the place of a picture that was made and isn't in the chat as owed; what was written of it goes, as the next
 * call fetches it whole. False when it couldn't be kept so: the place is then freed as any other.
 */
async function owe(p: Place, o: Owed, ask: string, written: boolean, d: ImageDeps): Promise<boolean> {
  try {
    if (!(await d.files.oweImage(p.id, { source: o.source, sinceMs: o.sinceMs, tries: o.tries, ask, name: p.name, path: p.path }))) return false
  } catch (e) {
    d.log({ event: 'image_owe_failed', error: safeError(e) })
    return false
  }
  // By itself: the picture is owed whether or not this works, and bytes left behind go with the row, by the sweep.
  if (written) await d.files.deleteBytes(p.r2Key).catch((e: unknown) => d.log({ event: 'image_owed_bytes_left', error: safeError(e) }))
  return true
}

const MONEY_REFUSED: Record<Extract<AdmitAnswer, { refused: string }>['refused'], MoneyRefusal> = {
  cap_reached: 'spending_limit', no_limit: 'no_limit', turn_budget: 'answer_limit', job_budget: 'job_limit', budget_busy: 'money_held',
}

type Outcome = {
  made: Map<Place, MadeImage>; failed: Map<Place, ImageNotMade>; written: Set<Place>; owed: Map<Place, Owed>; nowMs: number
  /** Keeps a place as owed, now: the call may run for minutes more, and its Worker may not see it end. */
  owe: (p: Place, o: Owed) => Promise<void>
}

/**
 * The part that costs: from the gate's word to its close. Null once the pictures were tried. The gate is asked only for
 * the pictures to buy: one that is owed was paid for by the call that made it, and a call of only those never goes there.
 */
async function spend(run: ImageRun, work: Work, callId: string, places: Place[], out: Outcome, d: ImageDeps): Promise<ImagesRefused | null> {
  const { model, price, route } = work
  const isDefault = d.choices.default !== undefined && model === IMAGE_MODEL_OF[d.choices.default]
  const { turnId } = run
  const stop = new AbortController()
  const gone = () => stop.abort()
  if (run.signal?.aborted) gone()
  run.signal?.addEventListener('abort', gone, { once: true })
  /** The pictures to fetch again, and the ones to buy. */
  const again = places.filter(p => out.owed.has(p))
  const buy = places.filter(p => !out.owed.has(p))
  try {
    if (buy.length > 0) {
      const answer = await Promise.race([
        d.rpc.admitModelCall(turnId, callId, { model, inputTokens: 0, maxTokens: 0, modifiers: {}, micro: price * buy.length, tool: true }),
        aborted(AbortSignal.any([stop.signal, d.timeout(ADMIT_MS)])),
      ])
      // Left waiting for money, it would hold up every later call of the turn. A lost word is only logged: the gate's own bound ends it.
      const waitedForMoney = answer === null && await d.rpc.giveUpModelCall(turnId, callId).catch((e: unknown) => {
        d.log({ event: 'image_give_up_failed', error: safeError(e) })
        return false
      })
      if (stop.signal.aborted) return { refused: 'stopped' }
      if (waitedForMoney) return { refused: 'money_held' }
      if (answer === null || 'busy' in answer) return { refused: 'busy' }
      if ('refused' in answer) return { refused: MONEY_REFUSED[answer.refused] }
      if ('gone' in await d.rpc.renewModelCall(turnId, callId, usageOf(0))) return { refused: 'busy' }
    } else if (stop.signal.aborted) return { refused: 'stopped' }

    /** What the call has cost so far, each request counted whole from the moment it goes out. */
    let spent = 0
    const renew = buy.length === 0 ? null : d.setInterval(() => {
      d.rpc.renewModelCall(turnId, callId, usageOf(spent)).then(a => {
        if ('gone' in a) stop.abort()
      }, (e: unknown) => d.log({ event: 'image_renew_failed', error: safeError(e) }))
    }, RENEW_EVERY_MS)
    const ending = AbortSignal.any([stop.signal, d.timeout(WORK_MS)])
    const meta: CallMeta = { turnId, ...(run.requestId !== undefined ? { requestId: run.requestId } : {}) }
    /** Tells the chat how the call's pictures stand, one word after another. The pictures don't depend on it. */
    const note = () => {
      const notMade = notMadeOf(places, out.failed)
      noted = noted.then(() => d.rpc.imagesNoted(turnId, { call: callId, count: places.length, ...work.shape, notMade, ...(run.forFile === true ? { forFile: true as const } : {}) }))
        .catch((e: unknown) => d.log({ event: 'image_note_failed', error: safeError(e) }))
      return noted
    }
    let noted: Promise<void> = Promise.resolve()
    // Before any picture, so each has a place to come to.
    await note()
    const fail = (these: readonly Place[], why: ImageNotMade) => {
      these.forEach(p => out.failed.set(p, why))
      void note()
    }
    /** Why the call's other requests aren't sent: they'd be answered the same. */
    let halt: ImageNotMade | null = null
    /** What the answers said of image making as a whole: refused, or good for a picture. */
    const account: { refusal: ImageRefusal | null; works: boolean } = { refusal: null, works: false }
    // Only the gateway's key says anything of it: the direct route's key is one model's own, so its refusal is that
    // model's alone, and a picture it made doesn't show the gateway's key is good again.
    const shared = route === 'gateway'

    /**
     * Saves the picture at this address in its place. One that isn't kept and can still be fetched (an https address
     * whose bytes never got as far as the turn) is owed from here on; `sinceMs` is when it was made. Each time fetching
     * it again fails counts, up to `OWED_TRIES`. A Stop is no try: what it cut off is as fetchable as it was.
     */
    const save = async (p: Place, at: string, sinceMs: number) => {
      const taken = out.owed.get(p)
      const kept = await keep(run, p, at, work.vector, out.written, d)
      if ('fileId' in kept) return void out.made.set(p, taken === undefined ? kept : { ...kept, again: true })
      out.owed.delete(p)
      const tries = (taken?.tries ?? 0) + (taken !== undefined && kept.why === 'unsaved' ? 1 : 0)
      if (kept.fetchable && at.startsWith('https://') && tries < OWED_TRIES) await out.owe(p, { source: at, sinceMs, tries })
      fail([p], kept.why)
    }
    const fetchAgain = async (p: Place) => {
      if (ending.aborted) return fail([p], stop.signal.aborted ? 'stopped' : 'late')
      const { source, sinceMs } = out.owed.get(p)!
      d.log({ event: 'image_fetched_again', model })
      await save(p, source, sinceMs)
    }

    const request = async (these: Place[]) => {
      if (halt !== null) return fail(these, halt)
      if (ending.aborted) return fail(these, stop.signal.aborted ? 'stopped' : 'late')
      const cost = price * these.length
      const since = d.now()
      let pictures: string[] | null
      let sent = false
      try {
        const input = await work.body(these.map(p => places.indexOf(p)))
        const signal = AbortSignal.any([ending, d.timeout(work.callMs)])
        spent += cost
        sent = true
        const res = await d.upstream(input, { signal, meta, route, timeoutMs: work.callMs })
        const body = res.body === null ? new Uint8Array() : await readCapped(new Response(endsWith(signal, res.body)) as unknown as Request, ANSWER_MAX_BYTES)
        const text = body === null ? '' : new TextDecoder().decode(body)
        const answer = parsed(text)
        const error = OpenRouterErrorSchema.safeParse(answer).data?.error ?? null
        if (!res.ok || error !== null) {
          const status = !res.ok ? res.status : typeof error?.code === 'number' ? error.code : 502
          // One that went out and got no answer may have been billed: it stays counted whole, as one that timed out here is.
          if (!wentUnanswered(status, text)) spent -= cost
          const failed = failureOf(status, text, error)
          // A direct model's account is a key of its own: set up, only refused. What a provider or a block page on the way says isn't about that key.
          const why = route === 'direct' && failed === 'setup' ? (error !== null && ownWord(error) ? 'key' : 'service') : failed
          const refusal = refusalOf(status, text, error)
          // One model's own refusal says nothing of the others; the default's does, as it makes most pictures.
          if (shared && refusal !== null && (isDefault || refusesEveryModel(refusal, text, error))) account.refusal ??= refusal
          if (why === 'setup' || why === 'key' || (why === 'policy' && work.onePrompt)) halt = why
          d.log({ event: 'image_call_refused', model, route, status, why, ms: d.now() - since })
          return fail(these, why)
        }
        pictures = picturesOf(answer)
        if (shared && pictures !== null && pictures.length > 0) account.works = true
        const told = billedMicro(answer)
        if (told !== null) spent += told - cost
        // Only a picture that was made is billed: one the model left out isn't.
        else if (pictures !== null) spent -= price * Math.max(0, these.length - pictures.length)
        d.log({ event: 'image_call', model, route, asked: these.length, made: pictures?.length ?? 0, billed: told !== null, ms: d.now() - since })
      } catch (e) {
        if (sent && e instanceof PreSendError) spent -= cost
        d.log({ event: 'image_call_failed', model, route, error: safeError(e), ms: d.now() - since })
        const late = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
        return fail(these, stop.signal.aborted ? 'stopped' : e instanceof PreSendError ? 'setup' : late ? 'late' : 'service')
      }
      await Promise.all(these.map(async (p, i) => {
        const at = pictures?.[i]
        if (at === undefined) return fail([p], 'service')
        await save(p, at, out.nowMs)
      }))
    }

    try {
      // The owed ones first: they cost nothing, and a Stop or the time running out should find them in the chat.
      const jobs = [...again.map(p => () => fetchAgain(p)), ...(work.several ? (buy.length > 0 ? [buy] : []) : buy.map(p => [p])).map(these => () => request(these))]
      await Promise.all(Array.from({ length: work.lanes }, async () => {
        for (let next = jobs.shift(); next !== undefined; next = jobs.shift()) await next()
      }))
    } finally {
      if (renew !== null) d.clearInterval(renew)
      await noted
      // Not a cut: a cut is booked at the call's worst case, and what was spent is known here.
      // The pictures are already in the chat, so a lost close doesn't fail the call: its lease ends and it's booked whole.
      if (buy.length > 0) {
        await d.rpc.releaseModelCall(turnId, callId, { usage: usageOf(spent), cut: false })
          .catch((e: unknown) => d.log({ event: 'image_close_failed', error: safeError(e) }))
      }
    }
    // A refusal beside pictures that came (the credits ran out halfway) is the one that stands. Losing it costs no picture.
    if (account.refusal !== null || account.works) {
      await d.noteRefusal(account.refusal).catch((e: unknown) => d.log({ event: 'image_refusal_note_failed', error: safeError(e) }))
    }
    return null
  } finally {
    run.signal?.removeEventListener('abort', gone)
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** An answer of the address's own that asking again won't change: not one that says to come back later. */
const saysNoForGood = (status: number): boolean => status >= 400 && status < 500 && ![408, 425, 429].includes(status)

/**
 * One picture's bytes, from the address the answer gives (OpenRouter's store, for a day) or from the answer itself. `lost`:
 * they didn't come this time. `never`: asking again would end the same, as the address is one that isn't fetched here, it
 * says the picture isn't there (any more), or what came is more than a picture kept here may be.
 */
async function bytesOf(address: string, d: ImageDeps): Promise<Uint8Array<ArrayBuffer> | 'lost' | 'never'> {
  const inline = /^data:image\/[a-z+]+;base64,/.exec(address)
  if (inline !== null) {
    // A plain loop: a 4K picture is tens of millions of characters, and `Uint8Array.from` would list them all first.
    const text = atob(address.slice(inline[0].length))
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    return bytes
  }
  const signal = d.timeout(DOWNLOAD_MS)
  const url = new URL(address)
  // Which host OpenRouter serves its pictures from isn't promised, and its address hands the download on to its store, so
  // every hop is held to the rules every fetch here is (https, a public host by name, never one of Inhouse's own) and recorded.
  const res = await fetchChecked(url, null, signal, d)
  if (typeof res === 'string' || !res.ok || res.body === null) {
    d.log({ event: 'image_download_refused', why: typeof res === 'string' ? res : res.status })
    if (typeof res !== 'string') await res.body?.cancel()
    return res === 'address' || (typeof res !== 'string' && saysNoForGood(res.status)) ? 'never' : 'lost'
  }
  return (await readCapped(new Response(endsWith(signal, res.body)) as unknown as Request, IMAGE_MAX_BYTES)) ?? 'never'
}

/** A picture that isn't kept. `fetchable`: its address may still give it, so it can be owed. */
type NotKept = { why: 'unsaved' | 'stopped'; fetchable: boolean }

const SVG_TYPE = 'image/svg+xml'
/** An SVG with nothing in it that runs or reaches out, and its size; null when it can't be made so, or is over what a kept one may be. */
function safeSvg(bytes: Uint8Array): { bytes: Uint8Array<ArrayBuffer>; size: PixelSize | null } | null {
  if (bytes.length > MARKUP_MAX_BYTES) return null
  const text = cleanSvg(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (text === null) return null
  const clean = new TextEncoder().encode(text)
  // Escaped again, it can be longer than it came.
  return clean.length > MARKUP_MAX_BYTES ? null : { bytes: clean, size: svgShape(text) }
}

/**
 * Saves one picture in its place and shows it in the chat; or why it isn't kept. An SVG is markup, which can carry a
 * script: only a vector model's is kept, and only once cleaned. Any other picture's bytes are stored exactly as they came:
 * the mark that says a model made it (C2PA, IPTC `trainedAlgorithmicMedia`) is inside the file, and shops such as Google
 * Shopping require it to stay there.
 */
async function keep(run: ImageRun, p: Place, address: string, vector: boolean, written: Set<Place>, d: ImageDeps): Promise<MadeImage | NotKept> {
  // Once the turn may have been told of the file, its own confirm can still save this place: it isn't owed from there on.
  let told = false
  try {
    const came = await bytesOf(address, d)
    if (came === 'lost') return { why: 'unsaved', fetchable: true }
    if (came === 'never') return { why: 'unsaved', fetchable: false }
    const contentType = sniffType(came, p.name)
    const isSvg = vector && contentType === SVG_TYPE
    // Bytes that came and aren't a picture, or an SVG that can't be made safe, would come the same again.
    if (!isSvg && !PICTURE_TYPES.includes(contentType)) return { why: 'unsaved', fetchable: false }
    const kept = isSvg ? safeSvg(came) : { bytes: came, size: pixelSize(came) }
    if (kept === null) return { why: 'unsaved', fetchable: false }
    const { bytes, size } = kept
    const name = downloadName(p.name, contentType)
    const path = `outputs/${name}`
    const sha256 = await hex(bytes)
    written.add(p)
    await d.files.putBytes(p.r2Key, bytes, sha256, contentType)
    // Its place is gone (the chat was deleted meanwhile): there is no row to keep it owed on.
    if (!(await d.files.completeOutput(p.id, { name, path, contentType, bytes: bytes.length, sha256, ...size }))) return { why: 'unsaved', fetchable: false }
    told = true
    // False: the turn is over and was told nothing.
    if (!(await d.rpc.emitTurnFile(run.turnId, path, sha256))) return { why: 'stopped', fetchable: true }
    // The turn confirms the file by itself, a moment later. Confirmed here too (it's idempotent), since the agent's own copy
    // is asked for as soon as this call answers and only a saved file is listed.
    await d.files.confirm(run.chatId, run.turnId, path, sha256, d.now())
    return { fileId: p.id, name, bytes: bytes.length, contentType }
  } catch (e) {
    d.log({ event: 'image_save_failed', error: safeError(e) })
    return { why: 'unsaved', fetchable: !told }
  }
}
