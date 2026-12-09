// Builds OTLP/HTTP JSON for Langfuse by hand and sends it with fetch, so the Worker needs no OpenTelemetry SDK.
// Trace and span ids are derived from the turn id, so code anywhere in the Worker can add a span to a turn's trace,
// or point at its parent, without carrying context around.
import { LANGFUSE_HOST } from '../egress/langfuse.ts'
import { scrubDeep, scrubSecrets } from './scrub.ts'

// From the one host the egress gate knows (egress/langfuse.ts).
export const LANGFUSE_TRACES_URL = `${LANGFUSE_HOST}/api/public/otel/v1/traces`
export const ROOT_KEY = 'turn'
// Langfuse Cloud refuses requests over 5 MB; staying under 4 MB leaves room for the envelope and any re-encoding.
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024
export const MAX_ATTRIBUTE_BYTES = 1024 * 1024
export const REQUEST_TIMEOUT_MS = 5_000

export type ObservationType = 'agent' | 'generation' | 'tool' | 'span' | 'event'
export type AttributeValue = string | number | boolean

type SpanBase = {
  turnId: string
  // Unique within the turn. The turn's root span has key `turn` and no parent.
  key: string
  // Undefined means a child of the turn root.
  parentKey?: string
  name: string
  startMs: number
  endMs: number
  status: 'ok' | 'error'
  statusMessage?: string
  attributes: Record<string, AttributeValue>
  input?: unknown
  output?: unknown
  chatId: string
  memberId: string
  memberName?: string
}

export type TokenUsage = { input: number; output: number; cacheRead: number; cacheWrite: number }

export type TraceSpan =
  | (SpanBase & { type: Exclude<ObservationType, 'generation'> })
  | (SpanBase & { type: 'generation'; model: string; usage: TokenUsage; costUsd: number; /** When the answer's first byte came. */ completionStartMs?: number })

type OtlpAnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean }
type OtlpKeyValue = { key: string; value: OtlpAnyValue }
export type OtlpSpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: OtlpKeyValue[]
  status: { code: number; message?: string }
}
export type OtlpBody = {
  resourceSpans: [{ resource: { attributes: OtlpKeyValue[] }; scopeSpans: [{ scope: { name: string }; spans: OtlpSpan[] }] }]
}

// OTLP enum values (opentelemetry-proto trace.proto); OTLP/JSON encodes enums as integers.
const SPAN_KIND_INTERNAL = 1
const STATUS_CODE_OK = 1
const STATUS_CODE_ERROR = 2
const SCOPE_NAME = 'inhouse'
const SEND_RESOURCE: Readonly<Record<string, string>> = { 'service.name': 'inhouse' }

const encoder = new TextEncoder()

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function traceIdOf(turnId: string): Promise<string> {
  return (await sha256Hex(turnId)).slice(0, 32)
}

export async function spanIdOf(turnId: string, key: string): Promise<string> {
  return (await sha256Hex(`${turnId}\u0000${key}`)).slice(0, 16)
}

// Keeps the first bytes of an oversized value, on a character boundary, and says how many bytes were cut.
// Measured as the value will travel: JSON-escaped inside the OTLP body. Escaping can grow text many times over
// (quotes double, control characters become six bytes), so a raw byte count could let a span outgrow a request.
export const escapedBytes = (text: string): number => encoder.encode(JSON.stringify(text)).length - 2

export function cutAttribute(text: string): string {
  const total = escapedBytes(text)
  if (total <= MAX_ATTRIBUTE_BYTES) return text
  // The marker's own length depends on the count it shows; the widest count (the whole value) bounds it.
  const room = MAX_ATTRIBUTE_BYTES - encoder.encode(` [cut: ${total} bytes]`).length
  // The longest prefix whose escaped size fits. Every character escapes to at least one byte, so no prefix longer than
  // `room` characters can fit: the search starts there, not at a whole conversation's length.
  let lo = 0
  let hi = Math.min(text.length, Math.max(0, room))
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (escapedBytes(text.slice(0, mid)) <= room) lo = mid
    else hi = mid - 1
  }
  let end = lo
  // Never split a surrogate pair.
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
  const kept = text.slice(0, end)
  return `${kept} [cut: ${total - escapedBytes(kept)} bytes]`
}

function anyValue(value: AttributeValue): OtlpAnyValue {
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { boolValue: value }
  if (!Number.isFinite(value)) throw new Error(`trace attribute is not a finite number: ${value}`)
  return Number.isSafeInteger(value) ? { intValue: String(value) } : { doubleValue: value }
}

const unixNano = (ms: number): string => String(BigInt(Math.round(ms * 1000)) * 1000n)

function spanAttributes(span: TraceSpan, known: readonly string[]): Record<string, AttributeValue> {
  // Trace-level fields go on every span: Langfuse filters and aggregates per span, not per trace.
  const own: Record<string, AttributeValue> = {
    'langfuse.observation.type': span.type,
    'langfuse.session.id': span.chatId,
    'langfuse.user.id': span.memberId,
  }
  if (span.memberName !== undefined) own['langfuse.trace.metadata.member_name'] = span.memberName
  if (span.key === ROOT_KEY) own['langfuse.trace.name'] = span.name
  if (span.status === 'error') own['langfuse.observation.level'] = 'ERROR'
  if (span.input !== undefined) own['langfuse.observation.input'] = JSON.stringify(scrubDeep(span.input, known))
  if (span.output !== undefined) own['langfuse.observation.output'] = JSON.stringify(scrubDeep(span.output, known))
  if (span.type === 'generation') {
    own['gen_ai.request.model'] = span.model
    // Langfuse reads input_tokens as including cache reads and writes and subtracts them; ours exclude them.
    own['gen_ai.usage.input_tokens'] = span.usage.input + span.usage.cacheRead + span.usage.cacheWrite
    own['gen_ai.usage.output_tokens'] = span.usage.output
    own['gen_ai.usage.cache_read.input_tokens'] = span.usage.cacheRead
    own['gen_ai.usage.cache_creation.input_tokens'] = span.usage.cacheWrite
    own['gen_ai.usage.cost'] = span.costUsd
    // Langfuse's time to first token.
    if (span.completionStartMs !== undefined) own['langfuse.observation.completion_start_time'] = new Date(span.completionStartMs).toISOString()
  }
  for (const key of Object.keys(span.attributes)) {
    if (key.startsWith('langfuse.') || key in own) throw new Error(`trace attribute ${key} is set by the exporter`)
  }
  const merged = { ...span.attributes, ...own }
  for (const [key, value] of Object.entries(merged)) {
    if (typeof value !== 'string') continue
    // input and output were scrubbed as structures above; scrubbing their JSON text again is harmless.
    merged[key] = cutAttribute(scrubSecrets(value, known))
  }
  return merged
}

async function toOtlpSpan(span: TraceSpan, known: readonly string[]): Promise<OtlpSpan> {
  if (span.key === ROOT_KEY && span.parentKey !== undefined) throw new Error('the turn root span has no parent')
  const parentKey = span.key === ROOT_KEY ? undefined : (span.parentKey ?? ROOT_KEY)
  const attributes = Object.entries(spanAttributes(span, known)).map(([key, value]) => ({ key, value: anyValue(value) }))
  const message = span.statusMessage === undefined ? undefined : cutAttribute(scrubSecrets(span.statusMessage, known))
  return {
    traceId: await traceIdOf(span.turnId),
    spanId: await spanIdOf(span.turnId, span.key),
    ...(parentKey === undefined ? {} : { parentSpanId: await spanIdOf(span.turnId, parentKey) }),
    name: cutAttribute(scrubSecrets(span.name, known)),
    kind: SPAN_KIND_INTERNAL,
    startTimeUnixNano: unixNano(span.startMs),
    endTimeUnixNano: unixNano(span.endMs),
    attributes,
    status: { code: span.status === 'ok' ? STATUS_CODE_OK : STATUS_CODE_ERROR, ...(message === undefined ? {} : { message }) },
  }
}

function envelope(spans: OtlpSpan[], resource: Readonly<Record<string, string>>): OtlpBody {
  const attributes = Object.entries(resource).map(([key, value]) => ({ key, value: anyValue(value) }))
  return { resourceSpans: [{ resource: { attributes }, scopeSpans: [{ scope: { name: SCOPE_NAME }, spans }] }] }
}

// One OTLP/HTTP JSON request body (ids in hex, times as decimal-string nanoseconds). Every input, output, status
// message and string attribute is scrubbed, then cut at 1 MB.
export async function toOtlpJson(
  spans: readonly TraceSpan[],
  resource: Readonly<Record<string, string>>,
  known: readonly string[],
): Promise<OtlpBody> {
  return envelope(await Promise.all(spans.map((span) => toOtlpSpan(span, known))), resource)
}

// Packs spans into bodies under MAX_REQUEST_BYTES. A span too big for a body of its own is reported, not sent.
function packBodies(spans: OtlpSpan[]): { bodies: string[]; oversized: number } {
  const overhead = encoder.encode(JSON.stringify(envelope([], SEND_RESOURCE))).length
  const bodies: string[] = []
  let oversized = 0
  let batch: OtlpSpan[] = []
  let batchBytes = overhead
  const flush = () => {
    if (batch.length > 0) bodies.push(JSON.stringify(envelope(batch, SEND_RESOURCE)))
    batch = []
    batchBytes = overhead
  }
  for (const span of spans) {
    // +1 for the comma between spans in the array.
    const bytes = encoder.encode(JSON.stringify(span)).length + 1
    if (overhead + bytes >= MAX_REQUEST_BYTES) {
      oversized++
      continue
    }
    if (batchBytes + bytes >= MAX_REQUEST_BYTES) flush()
    batch.push(span)
    batchBytes += bytes
  }
  flush()
  return { bodies, oversized }
}

type FailureStatus = number | 'timeout' | 'network' | 'rejected' | 'too_large' | 'invalid'

const logFailure = (status: FailureStatus) => console.warn({ event: 'trace_export_failed', status })

// Takes only the error's name, so no caught error's text can reach the log.
const abortedOrNetwork = (domExceptionName: string | undefined): FailureStatus =>
  domExceptionName === 'TimeoutError' || domExceptionName === 'AbortError' ? 'timeout' : 'network'

async function post(body: string, authHeader: string, fetchImpl: typeof fetch): Promise<FailureStatus | undefined> {
  let response: Response
  try {
    response = await fetchImpl(LANGFUSE_TRACES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
        'x-langfuse-ingestion-version': '4',
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (err) {
    return abortedOrNetwork(err instanceof DOMException ? err.name : undefined)
  }
  let text: string
  try {
    text = await response.text()
  } catch (err) {
    return abortedOrNetwork(err instanceof DOMException ? err.name : undefined)
  }
  if (!response.ok) return response.status
  // OTLP/HTTP answers 200 with partialSuccess when it dropped some spans.
  return rejectedSpans(text) > 0 ? 'rejected' : undefined
}

function rejectedSpans(text: string): number {
  if (text.trim() === '') return 0
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A 2xx with a body that isn't JSON still accepted the request; there is no partial result to read.
    return 0
  }
  const partial = (parsed as { partialSuccess?: { rejectedSpans?: unknown } } | null)?.partialSuccess
  return Number(partial?.rejectedSpans ?? 0)
}

// Sends spans to Langfuse. `authHeader` is the whole Authorization value (`Basic base64(public:secret)`).
// Never throws: a failure logs one line with its status (never the body or the key) and returns 'failed'.
export async function sendSpans(
  spans: readonly TraceSpan[],
  config: { authHeader: string; known: readonly string[] },
  fetchImpl: typeof fetch,
): Promise<'sent' | 'failed'> {
  let built: OtlpSpan[]
  try {
    built = (await toOtlpJson(spans, SEND_RESOURCE, config.known)).resourceSpans[0].scopeSpans[0].spans
  } catch {
    // A malformed span is a bug in the caller; the message may quote content, so only its kind is logged.
    logFailure('invalid')
    return 'failed'
  }
  const { bodies, oversized } = packBodies(built)
  let ok = true
  if (oversized > 0) {
    logFailure('too_large')
    ok = false
  }
  for (const body of bodies) {
    const failure = await post(body, config.authHeader, fetchImpl)
    if (failure === undefined) continue
    logFailure(failure)
    ok = false
  }
  return ok ? 'sent' : 'failed'
}
