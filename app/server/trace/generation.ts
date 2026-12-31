// One model call as a Langfuse generation, built in the egress (egress/model.ts) at the call's close: the only place that
// holds the call's full request and its answer. Its span id comes from the turn id and the call id, so it lands in the
// turn's trace beside what the BrandAgent sends at the turn's settle, with no context passed between them.
//
// The answer is rebuilt from the Messages API stream (text, thinking and tool_use blocks, as the API's own `message`
// shape) by a collector the egress feeds the same bytes it passes to the caller. It keeps at most `MAX_OUTPUT_CHARS`;
// the exporter cuts any attribute at 1 MB anyway, so collecting more would only cost memory.
// Streaming events: https://docs.claude.com/en/docs/build-with-claude/streaming (read 2026-12-09).
import type { TokenUsage as PricedUsage } from '../model/pricing.ts'
import { MAX_ATTRIBUTE_BYTES, escapedBytes } from './langfuse.ts'
import type { TraceSpan } from './langfuse.ts'
import { sseEvents } from '../model/sse-events.ts'
import { answersCustomerDetails } from '../../shared/packs/installed.ts'

/** What the collector keeps of an answer, in UTF-16 units over every block (about 1 MB of ASCII). */
export const MAX_OUTPUT_CHARS = 1_048_576

type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; partialJson?: string }

export interface OutputCollector {
  push(chunk: Uint8Array): void
  /** The answer so far, as `{ role, content }`; `cut: true` when it outgrew `MAX_OUTPUT_CHARS`. */
  output(): { role: 'assistant'; content: unknown[]; cut?: true }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Collects a Messages API event stream into its content blocks. Never throws on odd input: it skips what it can't read. */
export function createOutputCollector(): OutputCollector {
  const blocks: Block[] = []
  let chars = 0
  let cut = false
  const room = (n: number) => {
    if (chars + n > MAX_OUTPUT_CHARS) {
      cut = true
      return false
    }
    chars += n
    return true
  }
  const onEvent = (raw: string) => {
    const data = raw.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n')
    if (data === '') return
    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (!isRecord(event) || typeof event.index !== 'number') return
    if (event.type === 'content_block_start' && isRecord(event.content_block) && typeof event.content_block.type === 'string') {
      const b = event.content_block
      blocks[event.index] = {
        type: b.type as string,
        ...(typeof b.text === 'string' ? { text: room(b.text.length) ? b.text : '' } : {}),
        ...(typeof b.thinking === 'string' ? { thinking: room(b.thinking.length) ? b.thinking : '' } : {}),
        ...(typeof b.id === 'string' ? { id: b.id } : {}),
        ...(typeof b.name === 'string' ? { name: b.name } : {}),
        ...(b.type === 'tool_use' || b.type === 'server_tool_use' ? { partialJson: '' } : {}),
      }
      return
    }
    if (event.type !== 'content_block_delta' || !isRecord(event.delta)) return
    const block = blocks[event.index]
    if (!block) return
    const d = event.delta
    const append = (field: 'text' | 'thinking' | 'partialJson', piece: unknown) => {
      if (typeof piece !== 'string' || !room(piece.length)) return
      block[field] = (block[field] ?? '') + piece
    }
    if (d.type === 'text_delta') append('text', d.text)
    else if (d.type === 'thinking_delta') append('thinking', d.thinking)
    else if (d.type === 'input_json_delta') append('partialJson', d.partial_json)
  }
  return {
    push: sseEvents(onEvent),
    output() {
      const content = blocks.filter(Boolean).map(({ partialJson, ...b }) => {
        if (partialJson === undefined) return b
        // A tool call's input arrives as JSON in pieces; a cut or broken one stays as the text that came.
        try {
          return { ...b, input: partialJson === '' ? {} : JSON.parse(partialJson) }
        } catch {
          return { ...b, input: partialJson }
        }
      })
      return { role: 'assistant', content, ...(cut ? { cut: true as const } : {}) }
    },
  }
}

/** A whole (non-streamed) answer's content, as the collector gives a stream's. */
export function outputOfMessage(json: unknown): { role: 'assistant'; content: unknown[] } | undefined {
  if (!isRecord(json) || !Array.isArray(json.content)) return undefined
  return { role: 'assistant', content: json.content }
}

/**
 * Whether any of these messages calls a read that answers customer details (a `tool_use` block by its name): the
 * call's arguments name the customer, and its result follows in the next message.
 */
export function callsCustomerRead(messages: unknown): boolean {
  return Array.isArray(messages) && messages.some(m => isRecord(m) && Array.isArray(m.content)
    && m.content.some(b => isRecord(b) && b.type === 'tool_use' && typeof b.name === 'string' && answersCustomerDetails(b.name)))
}

/** What a model request sends that a reader of the generation needs: the prompt, the conversation and the tools. */
export function inputOfRequest(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ['system', 'messages', 'tools'] as const) if (body[k] !== undefined) out[k] = body[k]
  return fitMessages(out)
}

/** Room left under the attribute cap for the scrubber's replacements, which can be longer than what they replace. */
const FIT_ROOM = MAX_ATTRIBUTE_BYTES - 64 * 1024

/**
 * An input over the attribute cap loses its oldest messages first, whole, behind one marker, so the reader keeps the
 * messages this call answered and valid JSON, and no message is cut part way (a cut string could end inside a secret
 * the scrubber then can't recognise). Sizes are counted as the exporter will (JSON-escaped), once per message. A last
 * message too big on its own is left to the exporter's cut.
 */
function fitMessages(input: Record<string, unknown>): Record<string, unknown> {
  const messages = input.messages
  if (!Array.isArray(messages) || messages.length < 2) return input
  const size = (v: unknown) => escapedBytes(JSON.stringify(v) ?? '')
  const sizes = messages.map(m => size(m) + 1)
  let total = size({ ...input, messages: [] }) + sizes.reduce((a, b) => a + b, 0)
  if (total <= FIT_ROOM) return input
  const marker = (n: number) => ({ cut: `${n} earlier messages left out` })
  total += size(marker(messages.length)) + 1
  let drop = 0
  while (drop < messages.length - 1 && total > FIT_ROOM) total -= sizes[drop++]!
  return { ...input, messages: [marker(drop), ...messages.slice(drop)] }
}

export interface GenerationFacts {
  turnId: string
  callId: string
  chatId: string
  memberId: string
  requestId?: string
  model: string
  startMs: number
  endMs: number
  /** How the call closed (egress/model.ts `CloseKind`): only `tally` is a whole answer. */
  close: 'unsent' | 'refused' | 'tally' | 'cut'
  status?: number
  firstByteMs?: number
  maxTokens?: number
  /**
   * The input tokens the call's hold covered, its web searches' allowance included (egress `ModelCallWorst`), and the
   * bound under them: `counted` (the request's own count) or `bytes` (a loose bound, often several times the real input).
   * Exported on a call that searched, beside its real input: on a counted bound, what the searches added is the real
   * input less the held one plus the allowance, so the allowance can be set from it.
   */
  held?: { inputTokens: number; bound: 'counted' | 'bytes' }
  usage: PricedUsage
  /** The call's price in micro-USD, as the ledger books it. */
  micro: number
  input: unknown
  output: unknown
}

/** The call's generation span, a child of the turn root. */
export function generationSpan(f: GenerationFacts): TraceSpan {
  const failed = f.close !== 'tally' || (f.status !== undefined && f.status >= 300)
  const attributes: TraceSpan['attributes'] = { 'inhouse.turn_id': f.turnId, 'inhouse.call_id': f.callId, 'inhouse.close': f.close }
  if (f.requestId !== undefined) attributes['inhouse.request_id'] = f.requestId
  if (f.status !== undefined) attributes['http.response.status_code'] = f.status
  if (f.firstByteMs !== undefined) attributes['inhouse.first_byte_ms'] = f.firstByteMs
  if (f.maxTokens !== undefined) attributes['gen_ai.request.max_tokens'] = f.maxTokens
  if (f.usage.webSearches > 0) {
    attributes['inhouse.web_searches'] = f.usage.webSearches
    if (f.held !== undefined) {
      attributes['inhouse.held_input_tokens'] = f.held.inputTokens
      attributes['inhouse.held_bound'] = f.held.bound
    }
  }
  return {
    turnId: f.turnId, key: `gen:${f.callId}`, name: f.model, type: 'generation',
    startMs: f.startMs, endMs: Math.max(f.startMs, f.endMs),
    status: failed ? 'error' : 'ok', ...(failed ? { statusMessage: f.close === 'tally' ? `status ${f.status}` : f.close } : {}),
    attributes, input: f.input, output: f.output,
    chatId: f.chatId, memberId: f.memberId,
    model: f.model,
    usage: {
      input: f.usage.inputTokens, output: f.usage.outputTokens, cacheRead: f.usage.cacheReadTokens,
      cacheWrite: f.usage.cacheWrite5mTokens + f.usage.cacheWrite1hTokens,
    },
    costUsd: f.micro / 1_000_000,
    ...(f.firstByteMs !== undefined ? { completionStartMs: f.startMs + f.firstByteMs } : {}),
  }
}
