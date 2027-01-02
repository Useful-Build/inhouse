// What a runner event becomes in the chat (p3-design 2 "SDK mapping" and 4.5): pure functions, no storage. An
// `assistant` message's text blocks become `part`s, its `tool_use` blocks `step`s (labels below); a subagent's own
// messages (`parent_tool_use_id` set) give steps only, never parts of the answer; `result` and every other SDK message
// type are ignored. The outcome map turns a `finished` or `failed` event into the turn's outcome.
import { capUtf8 } from '../../../shared/cap-utf8.ts'
import { LINKS_CHECKED, TOOL_LINKS } from '../../../shared/answer-links.ts'
import { TOOL_LINKS_MAX, toolLinkShape } from '../../../shared/protocol/tool-links.ts'
import { HELPER_NAME_MAX_CHARS, HELPER_SUMMARY_MAX_CHARS, HelperIdSchema, type HelperWork, type TurnFailure } from '../../../shared/contract/runs.ts'
import type { HelperName } from '../../../shared/protocol/index.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { stepLabel, stepOf } from '../../../shared/step-label.ts'
import { GENERIC_LABEL, TOOL_INPUTS_LABEL } from '../../../shared/step-words.ts'
import { TEAM_RULE_LABEL } from '../../../shared/step-later.ts'
import { GATEWAY_SPEND_LIMIT_MESSAGE } from '../../egress/http.ts'
import { isSchemaAsk } from '../../egress/listed-writes.ts'
import { scrubSecrets } from '../../trace/scrub.ts'
import { KINDS, MARKER_SOURCE, marker } from '../../trace/scrub-marker.ts'
import { ACTIONS_TOOL_PREFIX, WENT_OUT_FAILED } from './invocations.ts'

/**
 * A step's `toolUseId`: its tool_use block's id, when it's a string (the eval trace keys a call's kept input by it).
 * `parentToolUseId`: a subagent's step, the call that started the subagent (the Langfuse trace nests it there).
 * `helperId`: the same call's id when the chat can name a helper by it (`HelperIdSchema`), for the step's `helper`.
 * `startsHelper`: the main agent's `Agent` call that started a helper the chat can show, with its name and work.
 */
export type MappedBlock =
  | { kind: 'text'; text: string; linksChecked?: true; toolLinks?: string[] }
  | { kind: 'step'; label: string; tool: string; app?: string; toolUseId?: string; parentToolUseId?: string; helperId?: string; startsHelper?: StartedHelper }

/** A helper as the chat shows it: the main agent's own words for it (cleaned and cut) and what it does (its kind word). */
export interface StartedHelper { helperId: string; name: string; work: HelperWork }

/** The step labels live in shared/step-label.ts (U-18: the demo builds its steps with the same function). */
export { STEP_LABELS, stepLabel, stepOf } from '../../../shared/step-label.ts'
/** The tool the Agent SDK adds when a run asks for structured output (structured-outputs docs, read 2026-11-20). */
export const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Max UTF-8 bytes kept from a failed tool_result's text in `turn_trace`. */
export const TOOL_ERROR_MAX_BYTES = 2048
/** Loose prefix cap before scrubbing a failed result's text: bounds the scrubber's work on a huge error while keeping enough for the 2 KiB kept. */
export const TOOL_ERROR_SCAN_BYTES = TOOL_ERROR_MAX_BYTES * 8

/**
 * One `tool_result` as the SDK sent it. `cut`: it came in a message over the runner's cap, so only its id and error
 * flag were kept (`text` is empty).
 */
export interface ToolResult {
  toolUseId: string
  isError: boolean
  text: string
  cut?: true
}

/** What a step's `tool_result` says about it: `errorText` only on an error, loosely capped, scrubbed of credentials, then capped to `TOOL_ERROR_MAX_BYTES`. */
export interface ToolOutcome {
  outcome: 'ok' | 'error'
  errorText?: string
  /** A write's change went out and its tool gave no error. */
  ran?: true
}

function resultTexts(content: unknown): string[] {
  if (typeof content === 'string') return content === '' ? [] : [content]
  if (!Array.isArray(content)) return []
  const out: string[] = []
  for (const item of content) {
    if (isRecord(item) && typeof item.text === 'string' && item.text !== '') out.push(item.text)
  }
  return out
}

/** Proper prefixes of the markers the scrubber writes. */
const MARKER_PREFIXES = KINDS.flatMap((kind) => {
  const m = marker(kind)
  return Array.from({ length: m.length - 1 }, (_, i) => m.slice(0, i + 1))
})

/**
 * `text` capped loosely (so a huge error doesn't make the scrubber read all of it), scrubbed (`known`: the Worker's own
 * secret values), then capped to `TOOL_ERROR_MAX_BYTES`, without the start of a marker the cut fell inside.
 */
function scrubbedAndCapped(text: string, known: readonly string[]): string {
  const scrubbed = scrubSecrets(capUtf8(text, TOOL_ERROR_SCAN_BYTES), known)
  const cut = capUtf8(scrubbed, TOOL_ERROR_MAX_BYTES)
  if (cut.length === scrubbed.length) return cut
  const half = MARKER_PREFIXES.filter((p) => cut.endsWith(p)).sort((a, b) => b.length - a.length)[0]
  return half === undefined ? cut : cut.slice(0, -half.length)
}

/**
 * The `tool_result` blocks of one SDK `user` message (top-level or a subagent's, via `parent_tool_use_id`). A truncated
 * stub keeps only each result's id and error flag (runner `capSdkMessage`), so those come back `cut`.
 */
export function mapToolResults(message: Record<string, unknown>, truncated: boolean): ToolResult[] {
  if (message.type !== 'user') return []
  if (truncated) {
    if (!Array.isArray(message.toolResults)) return []
    const out: ToolResult[] = []
    for (const r of message.toolResults) {
      if (isRecord(r) && typeof r.id === 'string' && r.id !== '') out.push({ toolUseId: r.id, isError: r.isError === true, text: '', cut: true })
    }
    return out
  }
  const inner = message.message
  if (!isRecord(inner) || !Array.isArray(inner.content)) return []
  const out: ToolResult[] = []
  for (const block of inner.content) {
    if (!isRecord(block) || block.type !== 'tool_result') continue
    if (typeof block.tool_use_id !== 'string' || block.tool_use_id === '') continue
    out.push({ toolUseId: block.tool_use_id, isError: block.is_error === true, text: resultTexts(block.content).join('\n') })
  }
  return out
}

/** Action states where the write didn't go out as asked: it failed, or nobody knows whether it went out. */
const WRITE_NOT_DONE = new Set(['failed', 'needs_check'])

/**
 * A write tool's own final state. The egress answers every state as a normal result (the agent reads the words, not an
 * error flag), so the state is read from the answer's data: `{ approval_id, status }`, alone as text or as the
 * `structuredContent` JSON the CLI hands on in its place. Returns that state and the words the server gave for it, or
 * null when the answer names none.
 */
function writeState(text: string): { status: string; words: string } | null {
  // Whole first: the CLI may hand the data on pretty-printed. Then from the end: the data line always comes last, and
  // the words above it can carry a person's display name, so an earlier look-alike line must never win.
  for (const line of [text, ...text.split('\n').reverse()]) {
    if (!line.trimStart().startsWith('{')) continue
    let data: unknown
    try {
      data = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(data) || typeof data.approval_id !== 'string' || typeof data.status !== 'string') continue
    const words = typeof data.message === 'string' ? data.message : text.split('\n').find(l => !l.trimStart().startsWith('{')) ?? ''
    return { status: data.status, words }
  }
  return null
}

/**
 * The outcome a step's `tool_result` gives it, from the step's recorded tool name. Null when it can't be told: a write
 * tool's cut result (its state was in the part the cap dropped). An error's text is capped loosely, then scrubbed
 * (`known`: the Worker's own secret values), then capped to the kept size, so a credential the kept cap would cut in
 * two never leaves a readable half and a huge error doesn't make the scrubber read all of it.
 */
export function toolOutcome(result: ToolResult, tool: string | null, known: readonly string[] = []): ToolOutcome | null {
  const isWrite = tool !== null && tool.startsWith(ACTIONS_TOOL_PREFIX)
  if (result.isError) {
    const text = scrubbedAndCapped(result.text, known)
    return { outcome: 'error', ...(text === '' ? {} : { errorText: text }) }
  }
  if (!isWrite) return { outcome: 'ok' }
  if (result.cut) return null
  const state = writeState(result.text)
  if (state === null) return { outcome: 'ok' }
  // A connected tool's own error is a sent state too: only the server's words tell it from a change that was made.
  if (!WRITE_NOT_DONE.has(state.status) && !state.words.startsWith(WENT_OUT_FAILED)) return { outcome: 'ok', ...(state.status === 'sent' ? { ran: true as const } : {}) }
  const text = scrubbedAndCapped(state.words, known)
  return { outcome: 'error', ...(text === '' ? {} : { errorText: text }) }
}

/** The tools that start a helper (the SDK's `Agent`, called `Task` before). */
export const HELPER_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task'])
/** Each helper's work word, by the name the runner gives it (`HELPER_NAMES`). */
const HELPER_WORK: Readonly<Record<HelperName, HelperWork>> = { researcher: 'reading', analyst: 'files' }

/**
 * A helper's name from the main agent's `description` of it: model words, so control and format characters (bidi marks
 * included) become spaces, runs of space one, and the rest is cut to `HELPER_NAME_MAX_CHARS` at a whole code point, with
 * "…" when cut. Null when nothing is left: the chat then shows no helper for the call.
 */
export function helperName(description: unknown): string | null {
  if (typeof description !== 'string') return null
  const clean = description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()
  if (clean === '') return null
  if (clean.length <= HELPER_NAME_MAX_CHARS) return clean
  let out = ''
  for (const ch of clean) {
    if (out.length + ch.length > HELPER_NAME_MAX_CHARS - 1) break
    out += ch
  }
  return `${out.trimEnd()}…`
}

// A label may hold a scrub marker, but never nests another bracket; a marker itself stays whole.
const LABEL = String.raw`\[((?:[^[\]]|${MARKER_SOURCE})*)\]`
const ADDRESS = String.raw`\((?:[^()]|\([^()]*\))*\)`
const MARKDOWN_IMAGE = new RegExp(`!${LABEL}${ADDRESS}`, 'g')
const MARKDOWN_LINK = new RegExp(`(?!${MARKER_SOURCE})${LABEL}${ADDRESS}`, 'g')
const MARKDOWN_REF_LINK = new RegExp(String.raw`(?!${MARKER_SOURCE})${LABEL}\[[^[\]]*\]`, 'g')

/** One pass of markdown stripped from a helper's result: headings dropped (kept only when the result is nothing else),
 * code fences and their contents dropped, list and quote marks removed, links and images to their text, emphasis and
 * code markers removed. */
function helperMarkdownOnce(text: string): string {
  const headings: string[] = []
  const body: string[] = []
  let fenced = false
  const lines = text.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ch => (ch === '\n' ? '\n' : ' ')).split('\n')
  for (const line of lines) {
    if (/^[ \t]{0,3}(?:```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (fenced) continue
    const mark = /^[ \t]{0,3}#{1,6}[ \t]+/.exec(line)
    if (mark !== null) {
      let heading = line.slice(mark[0].length).trimEnd()
      if (heading.endsWith('#')) {
        let start = heading.length
        while (start > 0 && heading[start - 1] === '#') start--
        if (start > 0 && (heading[start - 1] === ' ' || heading[start - 1] === '\t')) heading = heading.slice(0, start).trimEnd()
      }
      headings.push(heading)
      continue
    }
    body.push(line)
  }
  return (body.join('\n').trim() === '' ? headings.join('\n') : body.join('\n'))
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
    .replace(/^(?:[ \t]*(?:[-*+]|\d+[.)])[ \t]+)+/gm, '')
    .replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, '')
    .replace(MARKDOWN_IMAGE, '$1')
    .replace(MARKDOWN_LINK, '$1')
    .replace(MARKDOWN_REF_LINK, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\*\*|__|~~/g, '')
    .replace(/(^|[\s([{])_(?=\S)([^_\n]*?)(?<=\S)_(?=[\s)\]},.!?:;]|$)/gm, '$1$2')
    .replace(/\*/g, '')
    .replace(/`/g, '')
}

/** Markdown stripped to a fixed point, so a marker exposed by removing another cannot stay as a mark. */
function helperMarkdown(text: string): string {
  let cur = text
  for (let i = 0; i < 8; i++) {
    const next = helperMarkdownOnce(cur)
    if (next === cur) return next
    cur = next
  }
  return cur
}

const OPENERS = '([{'
const CLOSERS = ')]}'

/** Which characters sit inside a bracket. One that never closes holds the rest of the text. */
function bracketed(text: string): boolean[] {
  const change = new Int32Array(text.length + 1)
  const open: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (OPENERS.includes(text[i]!)) open.push(i)
    else if (CLOSERS.includes(text[i]!) && open.length > 0) {
      change[open.pop()!]!++
      change[i]!--
    }
  }
  for (const from of open) change[from]!++
  let depth = 0
  return Array.from({ length: text.length }, (_, i) => (depth += change[i]!) > 0)
}

const SENTENCE_END = /(?<![.!?])[.!?]+["'”’)\]}]*(?= |$)/g
/** A dot after one of these, a lone capital or letters dotted one by one ("a.m", "e.g") rarely ends a sentence. */
const ABBREVIATION = /(?:^|[ ("'“‘[])(?:(?:\p{L}\.)+\p{L}|\p{Lu}|vs|approx|Mr|Mrs|Ms|Dr|St|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)$/u

/** The line's first whole sentence, or null when it holds none. */
function firstSentence(line: string): string | null {
  const inside = bracketed(line)
  for (const match of line.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length
    if (inside[end - 1]) continue
    if (end === line.length) return line
    // A stop just inside a closing bracket ends a sentence only when the bracket holds all of it: no words come before it.
    if (inside[match.index] && /[\p{L}\p{N}]/u.test(line.slice(0, inside.lastIndexOf(false, match.index) + 1))) continue
    if (/^\p{Ll}/u.test(line.slice(end + 1, end + 3))) continue
    const before = line.slice(Math.max(0, match.index - 16), match.index)
    if (match[0].startsWith('.') && ABBREVIATION.test(before)) continue
    // "No. 1042" is a number's "No."; anywhere else "No." is a sentence of its own.
    if (match[0] === '.' && /(?:^|[ (])No$/.test(before) && /^\d/.test(line.slice(end + 1))) continue
    return line.slice(0, end)
  }
  return null
}

const LIST_ITEM = /^ *(?:> ?)* *(?:[-*+]|\d+[.)]) /

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Parts any `[…](…)` still in the text with a space, so it reads as text and no link or image: the strip keeps a
 *  secret's marker as a label and reads only one level of brackets in an address. */
const partLinkShapes = (text: string): string => text.replace(/(\[[^\]]*\])(?=\([^)]*\))/g, '$1 ')

/**
 * The text's lines, markdown stripped and blank ones dropped, and which of them were list items. A line that ends with a
 * colon takes the next one, and a wrapped line (it starts lowercase, and is no list item) rejoins its own; a table row
 * joins nothing.
 */
function proseLines(text: string): { lines: string[]; items: ReadonlySet<string> } {
  // Read before the strip takes the list marks off; a heading behind one is stripped there as it is here.
  const items = new Set(text.split('\n').filter(line => LIST_ITEM.test(line)).map(line => oneLine(helperMarkdown(line))))
  const lines: string[] = []
  for (const raw of helperMarkdown(text).split('\n')) {
    const line = oneLine(raw)
    if (line === '') continue
    const previous = lines.at(-1)
    const joins = previous !== undefined && !previous.startsWith('|') && !line.startsWith('|')
      && (previous.endsWith(':') || (/^\p{Ll}/u.test(line) && !items.has(line) && !/[.!?]$/.test(previous)))
    if (joins) lines[lines.length - 1] = `${previous} ${line}`
    else lines.push(line)
  }
  return { lines, items }
}

/** Cuts a summary to `HELPER_SUMMARY_MAX_CHARS` at a word boundary outside brackets, at a whole code point, with "…". */
function cutHelperSummary(text: string): string {
  if (text.length <= HELPER_SUMMARY_MAX_CHARS) return text
  let end = 0
  for (const ch of text) {
    if (end + ch.length > HELPER_SUMMARY_MAX_CHARS - 1) break
    end += ch.length
  }
  const inside = bracketed(text)
  let space = end - 1
  while (space > 0 && (text[space] !== ' ' || inside[space])) space--
  // Nothing outside a bracket to cut at (the text opens with one): the last word boundary does.
  if (space <= 0) space = text.lastIndexOf(' ', end - 1)
  const out = text.slice(0, space > 0 ? space : end).trimEnd()
  return `${out.replace(/[\s,;:([{–-]+$/, '') || out}…`
}

/** Only the start of a helper result can become its one-line finding, so markdown parsing stays bounded. */
const HELPER_SUMMARY_INPUT_MAX_BYTES = 4096
/**
 * A raw MCP tool call in a helper's words ("mcp__apps__order_get", also a wildcard like "mcp__apps__*"): markdown
 * would eat its underscores as emphasis, and a hub tool name may itself hold a double underscore or a trailing one.
 * Only our three servers' names count.
 */
const RAW_MCP_TOOL = /(?<![a-z0-9])mcp__(?:inhouse|apps|actions)__(?:\*|[a-z][a-z0-9_]*\*?)/g
/** A placeholder that starts lowercase (so a wrapped line still rejoins), survives markdown and sentence ends, and is never stored. */
const maskChars = /[\uE000\uE001]/g
const toolPlaceholder = (i: number) => `q\uE000${i}\uE001`
const FIND_PLACEHOLDER = /q\uE000(\d+)\uE001/g
/** The Agent SDK frames a helper's result for the model: the tools it used in a leading tag, then a hand-back line at
 *  column 0 that ends with these words, then the report, every line of it indented. Only the report is the finding. */
const TOOLS_OPEN = '<tools-used-before-summary>'
const TOOLS_CLOSE = '</tools-used-before-summary>'
const HAND_BACK = '[Subagent hand-back]'
const REPORT_FOLLOWS = 'The report follows:'

/** A helper result's own report: its leading tools-used tags dropped (nothing when one never closes: a summary stored
 *  before the frame was read, cut short), then, at the first hand-back line at column 0 (the report's own lines are
 *  indented, so a marker inside it never counts), what follows that line's "The report follows:" (nothing without it). */
function helperReport(text: string): string {
  let rest = text.trimStart()
  while (rest.startsWith(TOOLS_OPEN)) {
    const end = rest.indexOf(TOOLS_CLOSE)
    if (end < 0) return ''
    rest = rest.slice(end + TOOLS_CLOSE.length).trimStart()
  }
  const frame = rest.startsWith(HAND_BACK) ? 0 : rest.indexOf(`\n${HAND_BACK}`) + 1
  if (frame === 0 && !rest.startsWith(HAND_BACK)) return rest
  const lineEnd = rest.indexOf('\n', frame)
  const header = rest.slice(frame, lineEnd < 0 ? undefined : lineEnd)
  const follows = header.indexOf(REPORT_FOLLOWS)
  return follows < 0 ? '' : rest.slice(frame + follows + REPORT_FOLLOWS.length)
}

/**
 * A helper's one-line finding from its `Agent` call result (its report, without the SDK's frame): the first whole
 * sentence, a list item's only when no other line has one, else the first line, never a table row while there is
 * another; markdown stripped, spaces and control marks made one, known secrets scrubbed, no link shape left, then cut to
 * `HELPER_SUMMARY_MAX_CHARS`. Null when nothing is left (empty, only whitespace or markdown).
 */
export function helperSummary(text: string, known: readonly string[] = []): string | null {
  // Scrub the whole result before bounding it, so a secret is never cut in two; markdown stripping can join a secret
  // back together, so the flat text is scrubbed again before the sentence is picked.
  const bounded = capUtf8(helperReport(scrubSecrets(text, known)), HELPER_SUMMARY_INPUT_MAX_BYTES)
    // The mask's own characters are dropped, so a report carrying them can never pose as a placeholder.
    .replace(maskChars, '')
  // Mask raw tool calls before markdown and line joining so their underscores survive and a wrapped line still rejoins;
  // restore them afterwards as quoted plain step words, which read as a tool's name in a sentence (never the raw name).
  const replacements: string[] = []
  const masked = bounded.replace(RAW_MCP_TOOL, (raw: string, offset: number, whole: string) => {
    let trail = ''
    let name = raw
    while (name.endsWith('_')) { trail = `_${trail}`; name = name.slice(0, -1) }
    // Underscores right before the call can open markdown emphasis around it; leave a matching tail for that emphasis
    // instead of eating it as part of the name (a tool name ending in `_` with no opener still loses its tail).
    let before = offset - 1
    while (before >= 0 && whole[before] === '_') before--
    const emphasized = offset > 0 && whole[offset - 1] === '_' && (before < 0 || /[\s([{]/u.test(whole[before]!))
    // A name the helper already quoted keeps its own quotes instead of gaining a second pair.
    const open = whole[before]
    const after = whole[offset + raw.length]
    const quoted = (open === '"' && after === '"') || (open === "'" && after === "'") || (open === '“' && after === '”') || (open === '‘' && after === '’')
    const words = stepLabel(name.replace(/_+$/, '').replace(/\*+$/, ''))
    replacements.push(quoted ? words : `"${words}"`)
    return toolPlaceholder(replacements.length - 1) + (emphasized ? trail : '')
  })
  const restore = (s: string) => s.replace(FIND_PLACEHOLDER, (_, i: string) => replacements[Number(i)]!)
  // Line breaks stay until the finding is picked: a title or a list item with no full stop isn't part of a sentence.
  // Other control and space characters go first, so a list mark behind one is still stripped.
  const { lines, items } = proseLines(masked.replace(/(?!\n)[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '))
  const restored = lines.map(restore)
  const restoredItems = new Set([...items].map(restore))
  const flat = restored.join(' ')
  // A cut summary from before the frame was read can leave only its ellipsis.
  if (flat === '' || flat === '…') return null
  const clean = scrubSecrets(flat, known)
  // A secret found only now can run across lines, so only the scrubbed whole is safe to pick from.
  // Each unit is one line by now, so it is stripped again: stripped while the breaks were still there, emphasis
  // that spanned one survived, and cleaning the finding again would then take it. That strip can join a secret
  // back together, so it runs before a scrub, never after the last one.
  // Parted after the scrub, which can put a marker before a bracket; scrubbed again, as parting must join up no secret.
  const units = (clean === flat ? restored : [clean]).map(unit => scrubSecrets(partLinkShapes(helperMarkdown(unit)), known))
  const prose = units.filter(line => !line.startsWith('|'))
  // A list item is a detail, so its full stop counts only when no other line holds a sentence.
  const ranked = [...prose.filter(line => !restoredItems.has(line)), ...prose.filter(line => restoredItems.has(line))]
  const sentence = ranked.map(firstSentence).find(s => s !== null) ?? prose[0] ?? units[0]!
  // A finding that still carries a frame marker would read differently once replayed: it gives none, live or stored.
  if (sentence.includes(HAND_BACK) || sentence.includes(TOOLS_OPEN)) return null
  return cutHelperSummary(sentence)
}

const API_ERROR = /\bapi\s+error\b/i
const HELPER_LIMIT = /concurrent\s+subagent\s+limit/i

/**
 * A failed helper's short plain-text reason from its `Agent` call's error result. Known SDK errors become plain words;
 * raw frames, JSON, subagent internals and socket codes give null so the row falls back to "Didn't finish" (plus any
 * step count). Anything else goes through `helperSummary` for markdown stripping, secret scrubbing and length capping.
 */
export function helperReason(text: string, known: readonly string[] = []): string | null {
  const trimmed = text.trimStart()
  if (API_ERROR.test(trimmed)) return 'The AI service stopped answering'
  if (HELPER_LIMIT.test(trimmed)) return 'Too many helpers at once'
  if (trimmed.startsWith('[') || trimmed.startsWith('<') || trimmed.includes('{"') || /subagent/i.test(trimmed) || trimmed.includes('ECONN')) return null
  return helperSummary(text, known)
}

/** The helper an `Agent` call starts, when the chat can show it: its id fits `HelperIdSchema`, its work is known, it has a name. */
function startedHelper(block: Record<string, unknown>): StartedHelper | undefined {
  const input = block.input
  if (!isRecord(input) || typeof block.id !== 'string' || !HelperIdSchema.safeParse(block.id).success) return undefined
  const type = input.subagent_type
  const work = typeof type === 'string' && Object.hasOwn(HELPER_WORK, type) ? HELPER_WORK[type as HelperName] : undefined
  const name = helperName(input.description)
  return work === undefined || name === null ? undefined : { helperId: block.id, name, work }
}

/**
 * The egress's stamp of a checked text's tool links (egress/answer-links.ts), held to its own shape again: a list of
 * addresses that each keep the link rule as written, at most `TOOL_LINKS_MAX`. Anything else is no stamp.
 */
function stampedToolLinks(stamp: unknown): string[] {
  if (!Array.isArray(stamp) || stamp.length > TOOL_LINKS_MAX) return []
  return stamp.every((l): l is string => typeof l === 'string' && toolLinkShape(l) === l) ? stamp : []
}

/** The call says whom a save is for. A change and a retirement name only the fact, so their words stay general. */
const savesForTeam = (block: Record<string, unknown>): boolean => block.name === 'mcp__inhouse__memory_save' && isRecord(block.input) && block.input.scope === 'brand'

/** The step's words, where the call's input says more than its tool's name does. */
function labelOf(block: Record<string, unknown>, name: string, label: string): string {
  if (savesForTeam(block)) return TEAM_RULE_LABEL
  // Only a connected tool answers this ask, and only its words are the generic ones.
  return label === GENERIC_LABEL && name.startsWith(ACTIONS_TOOL_PREFIX) && isRecord(block.input) && isSchemaAsk(block.input) ? TOOL_INPUTS_LABEL : label
}

/**
 * The engine writes an API error into the chat as a text of its own, behind "API Error: <status>". Our spending limit is
 * a whole sentence for the person, so it shows alone; every other error keeps the engine's words.
 */
const ENGINE_SPEND_LIMIT = `API Error: 400 ${GATEWAY_SPEND_LIMIT_MESSAGE}`

/**
 * What the chat says when the model's own safety check declined the request and that ended the turn. The engine writes a
 * text of its own about the decline (`error` set, `stop_reason` `refusal`), which is never shown: it talks about Claude
 * Code and a message id, and the turn can still go on and answer after it. Only the turn's `result` says it ended there.
 */
const MODEL_DECLINED = 'The AI model declined this request. Try rephrasing it, or start a new task.'
/** The same for a turn nobody typed (a routine's, a follow-up's): there is nothing to rephrase. */
const MODEL_DECLINED_UNTYPED = 'The AI model declined this request.'

/**
 * The blocks of one SDK message the chat shows, in order; empty for anything but an assistant message or a declined end.
 * `typed`: a person wrote this turn's request. A `result` with another subtype (a step limit) ended for that reason,
 * even when the model's last answer was a decline.
 */
export function mapSdkMessage(message: Record<string, unknown>, truncated: boolean, typed = true): MappedBlock[] {
  if (truncated) return []
  if (message.type === 'result') {
    const declined = message.subtype === 'success' && message.is_error === true && message.stop_reason === 'refusal'
    return declined ? [{ kind: 'text', text: typed ? MODEL_DECLINED : MODEL_DECLINED_UNTYPED }] : []
  }
  if (message.type !== 'assistant') return []
  const inner = message.message
  if (!isRecord(inner) || !Array.isArray(inner.content)) return []
  if (message.error !== undefined && inner.stop_reason === 'refusal') return []
  const parent = typeof message.parent_tool_use_id === 'string' && message.parent_tool_use_id !== '' ? message.parent_tool_use_id : undefined
  const subagent = typeof message.parent_tool_use_id === 'string'
  const helperId = parent !== undefined && HelperIdSchema.safeParse(parent).success ? parent : undefined
  const out: MappedBlock[] = []
  for (const block of inner.content) {
    if (!isRecord(block)) continue
    // The egress's mark on a text it checked for leaking addresses (egress/answer-links.ts); only exactly `true` counts.
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '' && !subagent) {
      const checked = block[LINKS_CHECKED] === true
      const toolLinks = checked ? stampedToolLinks(block[TOOL_LINKS]) : []
      out.push({ kind: 'text', text: block.text === ENGINE_SPEND_LIMIT ? GATEWAY_SPEND_LIMIT_MESSAGE : block.text, ...(checked ? { linksChecked: true as const } : {}), ...(toolLinks.length > 0 ? { toolLinks } : {}) })
    }
    // The SDK's own `StructuredOutput` tool carries the run's answer (up to 256 KiB in this message), never a work row
    // or a trace step (PR 5, ask C): the value is kept once, from the terminal event, capped at 64 KiB.
    if (block.type === 'tool_use' && typeof block.name === 'string' && block.name !== STRUCTURED_OUTPUT_TOOL) {
      const words = stepOf(block.name, block.input)
      const starts = !subagent && HELPER_TOOLS.has(block.name) ? startedHelper(block) : undefined
      out.push({
        kind: 'step', label: labelOf(block, block.name, words.label), tool: block.name, ...(words.app !== undefined ? { app: words.app } : {}),
        ...(typeof block.id === 'string' ? { toolUseId: block.id } : {}), ...(parent !== undefined ? { parentToolUseId: parent } : {}),
        ...(helperId !== undefined ? { helperId } : {}), ...(starts !== undefined ? { startsHelper: starts } : {}),
      })
    }
  }
  return out
}

export type TurnOutcome =
  | { outcome: 'done' | 'interrupted' | 'stopped' }
  | { outcome: 'failed'; reason: TurnFailure }

type Terminal = Extract<RunEventBody, { type: 'finished' | 'failed' }>

/**
 * 4.5: `success` → done (interrupted when the BrandAgent asked for the interrupt); `error_max_turns` → max_turns;
 * `error_max_budget_usd` → turn_budget; `error_max_structured_output_retries` → structured_output;
 * `error_during_execution` → interrupted when we asked, else sdk_error; any other error → sdk_error. A `failed` keeps
 * its reason; `interrupted` counts only when the BrandAgent asked for it (else `unknown`), `stopped` is the stopped
 * outcome.
 */
export function outcomeOf(ev: Terminal, interruptAsked: boolean): TurnOutcome {
  if (ev.type === 'finished') {
    if (!ev.isError && ev.subtype === 'success') return { outcome: interruptAsked ? 'interrupted' : 'done' }
    if (ev.subtype === 'error_max_turns') return { outcome: 'failed', reason: 'max_turns' }
    if (ev.subtype === 'error_max_budget_usd') return { outcome: 'failed', reason: 'turn_budget' }
    // The runner maps it to `failed structured_output` (R3 #151); a `finished` that carries it means the same.
    if (ev.subtype === 'error_max_structured_output_retries') return { outcome: 'failed', reason: 'structured_output' }
    // An interrupted query ends `error_during_execution` (the SDK's abort): ours when we asked for it.
    if (interruptAsked && ev.subtype === 'error_during_execution') return { outcome: 'interrupted' }
    return { outcome: 'failed', reason: 'sdk_error' }
  }
  if (ev.reason === 'interrupted') return interruptAsked ? { outcome: 'interrupted' } : { outcome: 'failed', reason: 'unknown' }
  if (ev.reason === 'stopped') return { outcome: 'stopped' }
  return { outcome: 'failed', reason: ev.reason }
}

/**
 * A background task's life as the SDK reports it (Stage 1 M1-B, N3's progress): `task_started`, `task_progress` and
 * `task_notification` system messages. `helper`: a subagent (`local_agent`), the only kind the job's helper count
 * counts. The label is the server's own words, never the task's description (model text). Ambient tasks (the SDK says
 * hosts should leave them out of activity) and anything else map to null.
 */
export type TaskEvent =
  | { kind: 'started'; taskId: string; helper: boolean; label: string; toolUseId?: string }
  | { kind: 'progress'; taskId: string; label: string; toolUseId?: string; steps?: number }
  | { kind: 'ended'; taskId: string; label: string; toolUseId?: string }

const ENDED_LABELS: Readonly<Record<string, string>> = { completed: 'A helper finished', failed: 'A helper failed', stopped: 'A helper stopped' }

const taskToolUseId = (message: Record<string, unknown>): string | undefined =>
  typeof message.tool_use_id === 'string' && HelperIdSchema.safeParse(message.tool_use_id).success ? message.tool_use_id : undefined

const taskProgressSteps = (message: Record<string, unknown>): number | undefined => {
  const usage = message.usage
  if (!isRecord(usage) || typeof usage.tool_uses !== 'number' || !Number.isInteger(usage.tool_uses) || usage.tool_uses < 0) return undefined
  return usage.tool_uses
}

export function mapTaskMessage(message: Record<string, unknown>, truncated: boolean): TaskEvent | null {
  if (truncated || message.type !== 'system' || typeof message.task_id !== 'string' || message.task_id === '') return null
  if (message.ambient === true || message.skip_transcript === true) return null
  const taskId = message.task_id
  const toolUseId = taskToolUseId(message)
  switch (message.subtype) {
    case 'task_started': {
      const helper = message.task_type === 'local_agent' || typeof message.subagent_type === 'string'
      return { kind: 'started', taskId, helper, label: helper ? stepLabel('Agent') : 'Working in the background', ...(toolUseId === undefined ? {} : { toolUseId }) }
    }
    case 'task_progress': {
      const steps = taskProgressSteps(message)
      return {
        kind: 'progress', taskId, label: typeof message.last_tool_name === 'string' ? stepLabel(message.last_tool_name) : 'Working',
        ...(toolUseId === undefined ? {} : { toolUseId }), ...(steps === undefined ? {} : { steps }),
      }
    }
    case 'task_notification': {
      const status = typeof message.status === 'string' && Object.hasOwn(ENDED_LABELS, message.status) ? message.status : 'stopped'
      return { kind: 'ended', taskId, label: ENDED_LABELS[status], ...(toolUseId === undefined ? {} : { toolUseId }) }
    }
    default: return null
  }
}
