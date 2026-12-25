// "How your Inhouse agent worked it out": a run's steps as plain sentences for the Activity sheet. A brand operator reads what
// the agent did, never how: no timings, costs, token counts or model names (DESIGN.md, "Who it's for").
import type { AgentData, Trace, TraceStep } from '../../agent/types'
import { endOf, isFailedStep, splitStep, stepTool, stepWords, plainStepWords, workSteps } from '../chat/step-data'

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const lower1 = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
/** Ends it as a sentence: one full stop, unless it already ends on a mark. */
export const sentence = (s: string) => { const t = s.trim(); return t === '' ? '' : /[.!?]$/.test(t) ? cap1(t) : `${cap1(t)}.` }

/** The product's live step labels say what's happening ("Checking what it remembers"); a finished run says what it did. */
const PAST: Readonly<Record<string, string>> = {
  asking: 'Asked', bringing: 'Brought', changing: 'Changed', checking: 'Checked', deleting: 'Deleted', finding: 'Found',
  following: 'Followed', forgetting: 'Forgot', getting: 'Got', hand: 'Handed', looking: 'Looked', making: 'Made',
  opening: 'Opened', picking: 'Picked', planning: 'Planned', preparing: 'Prepared', reading: 'Read',
  remembering: 'Remembered', running: 'Ran', saving: 'Saved', searching: 'Searched', setting: 'Set', starting: 'Started',
  suggesting: 'Suggested', taking: 'Took', updating: 'Updated', using: 'Used', waiting: 'Waited', working: 'Worked',
}
const toPast = (label: string) => {
  const [first, ...rest] = label.split(' ')
  const past = PAST[first.toLowerCase()]
  return past ? [past, ...rest].join(' ') : label
}
const PAST_WORDS = new Set(Object.values(PAST).map(w => w.toLowerCase()))
/** Whether the label already says what was done ("Read this morning's findings", "Searched memory"). */
const saysDone = (label: string) => { const w = label.split(' ')[0].toLowerCase(); return PAST_WORDS.has(w) || /ed$/.test(w) }
/** A place that isn't a name reads in lower case mid-sentence ("in your tools", "in past cases"). */
const place = (tool: string) => (/^(your|past)\b/i.test(tool) ? lower1(tool) : tool)

/**
 * A step that changed something (saved, sent, wrote) rather than read it: its row says what it did. A label that starts
 * with a write verb is a write ("saved notes", "sent email to Sam", "created draft order #12"), unless it reads as a look
 * at what was sent or saved: a period ("sent campaigns, last 30 days") or a bare plural of messages or files ("sent
 * mail"). When unsure it says what it did rather than claim a read, so a change is never shown as "Checked".
 */
const WROTE = /^(saved|sent|created|posted|updated|wrote|drafted|deleted|changed|added|scheduled|replied|approved)\b/i
const READ_RANGE = /,\s*(last|past|previous)\b|,\s*this\s+(week|month|quarter|year)\b|\b(last|past)\s+\d+\s+\w+$/i
const READ_OF = /^(sent|saved)\s+(mail|emails|messages|campaigns|files|items)$/i
export const isWrite = (text: string) => WROTE.test(text) && !READ_RANGE.test(text) && !READ_OF.test(text)

export interface PlainStep { text: string; /** Its call failed or was refused: never worded as done. */ failed: boolean }

/** One step as a sentence, or null for a step a person doesn't need: the run's root, a bare "Answer", a model's id. */
function plainStep(data: AgentData, s: TraceStep): PlainStep | null {
  if (s.kind === 'root') return null
  // A real run's model step is labelled with the model's id ("claude-sonnet-5-6"): mechanics, so it's left out.
  if (s.kind === 'model' && !/\s/.test(s.label.trim())) return null
  if (s.kind === 'answer' && s.label.trim().toLowerCase() === 'answer') return null
  // "Waiting for ShipBob (rate limit)": the reason in brackets is mechanics.
  const said = s.label.replace(/\s*\([^)]*\)\s*$/, '').trim()
  const words = s.kind === 'tool' ? stepWords(data, said, stepTool(data, s), s.detail, endOf(s)) : plainStepWords(said)
  const failed = isFailedStep(s)
  const label = failed ? words : toPast(words)
  if (label === '') return null
  return { text: sentenceOf(s, label, failed), failed }
}

/** The label as its sentence. A failed step keeps the words the chat's own list gives it, with no "Looked at". */
function sentenceOf(s: TraceStep, label: string, failed: boolean): string {
  const { tool, text } = splitStep(label)
  if (tool === null) return sentence(s.kind === 'tool' && !failed && !saysDone(label) ? `Looked at ${label}` : label)
  if (s.kind === 'agent') return sentence(text)
  if (s.kind !== 'tool') return sentence(`${tool}: ${text}`)
  if (failed) return sentence(`${cap1(text)} in ${place(tool)}`)
  if (tool.toLowerCase() === 'memory') return sentence(`Remembered ${text}`)
  // "Library · saved the report" is a change, said as one; "Shopify · orders, stock, returns" a look.
  if (isWrite(text)) return sentence(`${cap1(text)} in ${place(tool)}`)
  return sentence(`Looked at ${text} in ${place(tool)}`)
}

/** Every step a person would follow, in order, with a repeat of the line before it dropped ("Used a tool." twice). */
export function plainSteps(data: AgentData, trace: Trace): PlainStep[] {
  const out: PlainStep[] = []
  // Only among the steps a person can see, so finding a tool stays when it is the only one. A failed one stays too, as
  // in the chat's steps.
  for (const s of workSteps(trace.steps.filter(s => plainStep(data, s) !== null), trace)) {
    const line = plainStep(data, s)
    const prev = out[out.length - 1]
    if (line !== null && (line.text !== prev?.text || line.failed !== prev.failed)) out.push(line)
  }
  return out
}
