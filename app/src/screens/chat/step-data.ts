// What an answer's steps and sources say, read from its trace and its parts. A trace's tool step is labelled
// "<tool> · <what it read>" (the tool's name as the Tools page spells it); a step that names no connected tool has no logo.
// One that uses a connected tool with no known logo has none either: its row keeps its status mark, and the status line and
// the sources draw the neutral tool tile (`KIND_ICON.tool`).
import type { AgentData, MessagePart, Trace, TraceStep, TraceStepKind } from '../../agent/types'
import type { IconName } from '../../ui/icon-manifest'
import { GENERIC_LABEL, SCRIPT_LABEL, STEP_LABELS, plainStepWords } from '../../../shared/step-words'
import { REVIEWED_VENDORS, connectedRead } from '../../../shared/connected-step'
import { stepOf } from '../../../shared/step-label'

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * The logo a connected tool's steps wear, resolved as the Tools page and the composer resolve it: a built-in tool's own key;
 * a tool connected by address, the vendor logo its exact address earned (`connection.logo`), else none (the row shows the
 * neutral tool glyph, never initials and never an image by its `mcp:<slug>` key, which has no file). None for no tool.
 */
export function toolLogo(data: AgentData, key: string | null): string | null {
  const d = key === null ? undefined : data.tools.details[key]
  return d === undefined ? null : d.connection === undefined ? key : d.connection.logo ?? null
}

/** The key of a connected tool by its name ("Meta Ads" is `meta-ads`, "Mailchimp" may be `mcp:mailchimp`), or null when no tool has that name. */
export function toolKeyOf(data: AgentData, name: string): string | null {
  const n = name.trim().toLowerCase()
  return Object.keys(data.tools.details).find(k => data.tools.details[k].name.toLowerCase() === n) ?? null
}

/**
 * The tool a raw call went to, by its key: a hub call is `<id>_<tool>` on the `apps` server (a read) or the `actions` server
 * (a proposed change), where `<id>` is a built-in connector's key or a connection's slug (its key `mcp:<slug>`; a slug is a
 * letter then letters and digits, no underscore: shared/contract/connections.ts `ConnectionSlugSchema`). The built-in first,
 * as the server reads it (shared/step-label.ts); a connection can't take a built-in's id (`RESERVED_CONNECTION_SLUGS`). Null for any other call,
 * or a tool this reader can't see. A live step carries the call (`tool`), a stored one keeps it as its `detail`
 * (server/do/brand-agent/runs-read.ts), so a finished row shows the logo its live line showed.
 */
const HUB_CALL = /^mcp__(apps|actions)__([a-z][a-z0-9]*)_(.*)$/
export function toolOfCall(data: AgentData, call: string): string | null {
  // A pack's read doesn't start with its connector's key, so the label's rule says it first.
  const id = stepOf(call).app ?? HUB_CALL.exec(call)?.[2]
  return id === undefined ? null : [id, `mcp:${id}`].find(k => Object.hasOwn(data.tools.details, k)) ?? null
}

/** How the status line's dots move while a step runs (WorkDots.tsx). */
export type StepMove = 'reading' | 'working' | 'searching' | 'writing'

const MOVES: ReadonlyMap<string, StepMove> = new Map([
  ...['Glob', 'Grep', 'WebSearch', 'mcp__inhouse__memory_search', 'mcp__inhouse__memory_list', 'mcp__inhouse__library_search', 'mcp__inhouse__history_search'].map(t => [t, 'searching'] as const),
  ...['Read', 'WebFetch', 'mcp__inhouse__library_get'].map(t => [t, 'reading'] as const),
  ...['Write', 'Edit'].map(t => [t, 'writing'] as const),
  // On the `apps` server, but it runs a script, so it doesn't fall to that server's rule.
  ['mcp__apps__code_run', 'working'],
])

/**
 * The move of a step, from the raw tool it called and never from its words: a connected tool's change writes, its read
 * reads. A command, a skill and any tool not known here work it out.
 */
export function moveOf(tool: string | undefined): StepMove {
  if (tool === undefined) return 'working'
  return MOVES.get(tool)
    ?? (tool.startsWith('mcp__actions__') ? 'writing' : tool.startsWith('mcp__apps__') || tool.endsWith('_read') ? 'reading' : 'working')
}

/**
 * The step of a script (Stage 1 M4-U2b): the agent's one call that read from several tools or many records and sent its changes
 * for approval. The server labels it so (server/do/brand-agent/map-events.ts); the trace draws it with its own icon.
 */
export const SCRIPT_STEP = SCRIPT_LABEL
export const isScriptStep = (s: Pick<TraceStep, 'kind' | 'label'>): boolean => s.kind === 'tool' && plainStepWords(s.label) === SCRIPT_STEP
export const isFailedStep = (s: Pick<TraceStep, 'kind' | 'outcome'>): boolean => s.kind === 'fail' || s.outcome === 'error'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The tool a step's text names first ("Looking at your Shopify" is `shopify`), as its key. Only among `keys` (the brand's
 * connected tools), by whole words, and the one named earliest in the text wins; null when it names none. Never a tool
 * connected by address: its name is the person's own ("Web", "Memory") and would claim the agent's own steps ("Searching
 * the web"); its calls name it (`toolOfCall`).
 */
export function toolInText(data: AgentData, text: string, keys: readonly string[]): string | null {
  let best: { key: string; at: number } | null = null
  for (const key of keys) {
    const name = data.tools.details[key]?.name
    if (!name || key.startsWith('mcp:')) continue
    const m = new RegExp(`(^|\\W)${escapeRe(name)}(?!\\w)`, 'i').exec(text)
    const at = m ? m.index + m[1].length : -1
    if (at >= 0 && (best === null || at < best.at)) best = { key, at }
  }
  return best?.key ?? null
}

/** The server's words for a call it has no name for (shared/step-words.ts), a connected tool's among them. */
export const GENERIC_STEP = GENERIC_LABEL

/**
 * A step's words: an old stored label reads as its new plain words. The generic "Using one of your tools" is said again
 * from the call the step kept: a tool of ours by its own words; a connected tool we reviewed by its work and the
 * connection's name ("Searching messages in Slack"; a change isn't done until someone OKs it, so it is only being made
 * ready); any other connected tool by its name alone ("Using Kestrel Desk"). `tool`: the step's tool key (`toolOfCall`).
 */
export function stepWords(data: AgentData, label: string, tool: string | null, call?: string): string {
  const words = plainStepWords(label)
  if (words !== GENERIC_STEP) return words
  const known = call === undefined ? GENERIC_STEP : stepOf(call).label
  if (known !== GENERIC_STEP) return known
  const name = tool === null ? undefined : data.tools.details[tool]?.name
  if (name === undefined) return words
  const hub = call === undefined ? null : HUB_CALL.exec(call)
  const vendor = toolLogo(data, tool)
  if (hub === null || vendor === null || !REVIEWED_VENDORS.has(vendor)) return `Using ${name}`
  return hub[1] === 'actions' ? `Getting a change ready in ${name}` : `${connectedRead(vendor, hub[3]!)} in ${name}`
}

/** The status line's words for a screen reader: the newest step's, said as the visible line says them (`stepWords`). */
export function spokenStatus(data: AgentData, text: string, steps: readonly LiveStepInput[] | undefined): string {
  const last = steps?.at(-1)
  const words = plainStepWords(text)
  return last !== undefined && plainStepWords(last.label) === words && last.tool !== undefined ? stepWords(data, last.label, toolOfCall(data, last.tool), last.tool) : words
}

const PICKING = STEP_LABELS.ToolSearch!

/**
 * A finished turn's live steps as its lists show them: finding a tool isn't work a person cares about, so it's left out,
 * unless it failed (the trace says) or it is all there is.
 */
export function workSteps<S extends { label: string }>(steps: readonly S[], trace?: Trace | null): readonly S[] {
  if (trace?.steps.some(s => isFailedStep(s) && plainStepWords(s.label) === PICKING)) return steps
  const work = steps.filter(s => plainStepWords(s.label) !== PICKING)
  return work.length === 0 ? steps : work
}

/** The connected tool a finished tool step used: the one its label names ("Shopify · orders"), else the one its kept call went to. */
export function stepTool(data: AgentData, s: Pick<TraceStep, 'kind' | 'label' | 'detail'>): string | null {
  if (s.kind !== 'tool') return null
  const named = splitStep(s.label).tool
  return (named !== null ? toolKeyOf(data, named) : null) ?? toolOfCall(data, s.detail)
}

/**
 * How many different tools these steps used (Details' "Tools used"): each connected tool once, by its label or its kept
 * call (`stepTool`), and a tool a label names that this reader has no record of, once by that name.
 */
export function toolsUsed(data: AgentData, steps: readonly TraceStep[]): number {
  return new Set(steps.flatMap(s => {
    const key = stepTool(data, s)
    const named = s.kind === 'tool' ? splitStep(s.label).tool : null
    return key !== null ? [key] : named !== null ? [`name:${named.toLowerCase()}`] : []
  })).size
}

/** A tool step's label as the tool's name and what it read; any other label is only text. */
export function splitStep(label: string): { tool: string | null; text: string } {
  const i = label.indexOf(' · ')
  return i < 0 ? { tool: null, text: label } : { tool: label.slice(0, i), text: label.slice(i + 3) }
}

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

export interface Source { id: string; /** The tool's key when it is a connected one, else null. */ tool: string | null; /** Its logo (`toolLogo`), else null. */ logo: string | null; toolName: string; title: string; read?: string; ms?: number }

const words = (t: string) => t.toLowerCase().match(/[a-z0-9#]{3,}/g) ?? []

/**
 * The sources an answer cites: its tables' sources ("Shopify · Orders"), each with the read the run made from that tool and
 * how long it took when the trace says. Each source gets its own read: the tool's step that shares a word with it and no source has taken, else the
 * next step of that tool no source has taken; a source with no step to match shows none (never another source's).
 */
export function sourcesOf(data: AgentData, parts: readonly MessagePart[], trace: Trace | null | undefined): Source[] {
  const seen = new Set<string>()
  const taken = new Set<number>()
  const out: Source[] = []
  const steps = (trace?.steps ?? []).map((s, i) => ({ s, i })).filter(x => x.s.kind === 'tool')
  for (const p of parts) {
    if (p.type !== 'table') continue
    for (const src of p.table.sources) {
      if (seen.has(src)) continue
      seen.add(src)
      const { tool, text } = splitStep(src)
      const toolName = tool ?? src
      const own = steps.filter(x => splitStep(x.s.label).tool?.toLowerCase() === toolName.toLowerCase())
      const mine = new Set(words(text))
      const hit = own.find(x => !taken.has(x.i) && words(splitStep(x.s.label).text).some(w => mine.has(w))) ?? own.find(x => !taken.has(x.i))
      if (hit) taken.add(hit.i)
      const ms = hit ? hit.s.endMs - hit.s.startMs : 0
      const key = toolKeyOf(data, toolName)
      out.push({
        id: src, tool: key, logo: toolLogo(data, key), toolName, title: tool === null ? src : text,
        ...(hit ? { read: splitStep(hit.s.label).text } : {}), ...(ms > 0 ? { ms } : {}),
      })
    }
  }
  return out
}

export type TraceRowStatus = 'done' | 'running' | 'error' | 'pending'
export type TraceLiveOutcome = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'cancelled'

/** A single row in the nested Trace tree rendered by LiveSteps, StepsLine and TraceWindow. */
export interface TraceRow {
  id: string
  /** The full raw label from the event or trace step (`Shopify · orders, stock, returns`). */
  label: string
  /** Display title: strips the connected `<Tool> · ` prefix when the tool's logo is shown beside it. */
  title: string
  status: TraceRowStatus
  /** The connected tool the step used, by its key, else null. */
  tool: string | null
  /** That tool's logo (`toolLogo`, drawn by `LogoTile`), else null: `icon` shows instead (the tool glyph for a tool with none). */
  logo: string | null
  /** Fallback Material Symbols icon name in the subset (`icon-manifest.ts`). */
  icon: IconName
  depth: number
  kind?: TraceStepKind
  outcome?: TraceStep['outcome']
  errorText?: string
  startMs?: number
  endMs?: number
  detail?: string
  io?: TraceStep['io']
  plainDetail?: string
  slowest?: boolean
  children: TraceRow[]
}

/** Icon for each trace step kind when no connected tool logo applies. Every name is in `ICON_NAMES`. */
export const KIND_ICON: Record<TraceStepKind, IconName> = {
  root: 'hub',
  model: 'neurology',
  tool: 'build',
  agent: 'account_tree',
  wait: 'hourglass_empty',
  handoff: 'swap_horiz',
  answer: 'chat_bubble',
  fail: 'error',
  approval: 'front_hand',
}

export interface LiveStepInput { id?: string; stepId?: string; label: string; /** The raw tool the step called (`mcp__apps__shopify_orders_list`). */ tool?: string; /** A built-in connector's key, sent by the server with the step (U-13). */ app?: string; depth?: number }

/** Nest flat rows in arrival order by `depth`: every node appears once and `parent.depth < child.depth` always holds. */
function buildTree(flat: readonly TraceRow[]): TraceRow[] {
  const roots: TraceRow[] = []
  const stack: TraceRow[] = []
  for (const node of flat) {
    while (stack.length > 0 && stack[stack.length - 1].depth >= node.depth) stack.pop()
    if (stack.length === 0) roots.push(node)
    else stack[stack.length - 1].children.push(node)
    stack.push(node)
  }
  return roots
}

const stripModelAndTokens = (detail: string): string => {
  const rest = detail.split(' · ').slice(1).filter(seg => !/^(?:\d+\s+(?:in|out)|.*tokens?)$/i.test(seg.trim())).join(' · ')
  return cap1(rest || 'It worked this out itself, without reading a tool')
}

/**
 * A model call's row says what the agent did, never the model's id: an older stored trace labels a model call with its id
 * ("claude-sonnet-5-6"), which reads as "Thinking"; a model call already labelled in words ("Wrote the answer") keeps them.
 */
const MODEL_STEP_WORDS = 'Thinking'
const MODEL_ID = /^[a-z][a-z0-9.]*(?:-[a-z0-9.]+)+$/i

/** A failed step's plain line: fixed words, since a tool's own error text is mechanics (stderr, connector JSON). */
export const PLAIN_STEP_FAILED = 'This step ran into a problem'

export const plainStepDetail = (s: Pick<TraceStep, 'kind' | 'detail' | 'outcome'>): string => (
  s.kind === 'model'
    ? stripModelAndTokens(s.detail)
    : s.outcome === 'error'
      ? PLAIN_STEP_FAILED
      : s.detail.replace('Input: ', 'Asked for: ').replace('Output: ', 'Got back: ')
)

/**
 * Maps live `step` events of a running turn into `TraceRow`s: the latest step is `running` and earlier ones are `done`;
 * `failed` marks the last row `error`, while `stopped`, `interrupted`, `cancelled`, or `done` clears running state.
 */
export function mapLiveStepsToTraceRows(
  data: AgentData,
  steps: readonly LiveStepInput[],
  opts: { outcome?: TraceLiveOutcome; keys?: readonly string[] } = {},
): TraceRow[] {
  const outcome = opts.outcome ?? 'running'
  const keys = opts.keys ?? Object.keys(data.tools.details)
  const flat: TraceRow[] = steps.map((s, i) => {
    const isLast = i === steps.length - 1
    const status: TraceRowStatus = isLast
      ? (outcome === 'running' ? 'running' : outcome === 'failed' ? 'error' : 'done')
      : 'done'
    const { tool: labelTool, text } = splitStep(s.label)
    // The tool the raw call went to first (the connector key the server sends, `app`, is read from the same call by the
    // same rule; never a tool whose name is the call's: a connection named "Task" isn't the agent's helper), so a live row
    // never guesses from words when the call says.
    const tool = (s.tool ? toolOfCall(data, s.tool) : null)
      ?? (labelTool !== null ? toolKeyOf(data, labelTool) : null)
      ?? toolInText(data, s.label, keys)
    const logo = toolLogo(data, tool)
    const icon: IconName = status === 'error' ? 'error' : status === 'running' ? 'progress_activity' : 'check'
    // The tool's name gives way only to its logo: with the glyph, the words keep the name.
    const title = labelTool !== null && logo !== null ? cap1(text) : stepWords(data, s.label, tool, s.tool)
    return {
      id: s.id ?? s.stepId ?? `live-${i}`,
      label: s.label,
      title,
      status,
      tool,
      logo,
      icon,
      depth: Math.max(0, s.depth ?? 0),
      children: [],
    }
  })
  return buildTree(flat)
}

/**
 * Rows in a run with the same plain words, no tool's logo and nothing under them read as one row ("Using one of your
 * tools, 5 times"), their time added up: a helper's chat can call tools the reader has no record of many times over.
 * Only for what the list draws, so the steps' count stays the count of the steps.
 */
export function foldRepeats(rows: readonly TraceRow[]): TraceRow[] {
  const foldable = (r: TraceRow) => r.logo === null && r.children.length === 0 && r.status === 'done' && splitStep(r.label).tool === null
  const out: TraceRow[] = []
  for (let i = 0; i < rows.length;) {
    const first = rows[i]!
    let j = i + 1
    if (foldable(first)) while (j < rows.length && foldable(rows[j]!) && rows[j]!.title === first.title) j++
    const run = rows.slice(i, j)
    const ms = run.reduce((sum, r) => sum + (r.endMs ?? 0) - (r.startMs ?? 0), 0)
    out.push(run.length === 1 ? first : { ...first, title: `${first.title}, ${run.length} times`, endMs: (first.startMs ?? 0) + ms })
    i = j
  }
  return out
}

/**
 * The finished steps row's rows and its count (U-02): the steps the view saw live while it has any (`live`), else the
 * trace's, the run's own root line left out. The count is the rows shown, so "2 steps" never opens to 4 rows. A turn that
 * showed no step live still gets its row from the trace, so its Details stay one click away.
 */
export function stepsShown(data: AgentData, trace: Trace | null | undefined, live: readonly LiveStepInput[] | undefined): { n: number; tree: TraceRow[] } {
  const all = live?.length ? mapLiveStepsToTraceRows(data, workSteps(live, trace), { outcome: 'done' })
    : trace ? mapTraceToTraceRows(data, trace).flatMap(r => (r.kind === 'root' ? r.children : [r])) : []
  const tree = live?.length ? all : workRows(all)
  const count = (rows: readonly TraceRow[]): number => rows.reduce((n, r) => n + 1 + count(r.children), 0)
  return { n: count(tree), tree }
}

/** A trace's rows without finding a tool (`workSteps`): one that failed stays, and so does one that is all there is. */
function workRows(rows: TraceRow[]): TraceRow[] {
  const picking = (r: TraceRow) => r.title === PICKING && r.status !== 'error' && r.children.length === 0
  const drop = (list: readonly TraceRow[]): TraceRow[] => list.filter(r => !picking(r)).map(r => ({ ...r, children: drop(r.children) }))
  const work = drop(rows)
  return work.length === 0 ? rows : work
}

/**
 * Maps a finished `Trace` into a nested `TraceRow` tree from `depth`.
 * `fail` maps to `error`, `approval` to `pending`, a tool step gets its tool's logo (named in its label, else its kept call:
 * `toolOfCall`), and replay time `t`
 * maps each step to `pending`, `running`, or its finished status.
 */
export function mapTraceToTraceRows(
  data: AgentData,
  trace: Trace,
  opts: { t?: number | null } = {},
): TraceRow[] {
  const t = opts.t ?? null
  const slow = trace.steps
    .filter(s => s.kind === 'model' || s.kind === 'tool' || s.kind === 'agent')
    .reduce<TraceStep | null>((a, s) => (!a || s.endMs - s.startMs > a.endMs - a.startMs ? s : a), null)

  const flat: TraceRow[] = trace.steps.map((s, i) => {
    const { tool: labelTool, text } = splitStep(s.label)
    const tool = stepTool(data, s)
    const logo = toolLogo(data, tool)
    const failed = isFailedStep(s)
    const finishedStatus: TraceRowStatus = failed ? 'error' : s.kind === 'approval' ? 'pending' : 'done'
    let status: TraceRowStatus
    if (t == null) {
      status = finishedStatus
    } else if (t < s.startMs) {
      status = 'pending'
    } else if (t < s.endMs) {
      status = 'running'
    } else {
      status = finishedStatus
    }
    return {
      id: `${trace.id}-${i}`,
      label: s.label,
      title: s.kind === 'model' && MODEL_ID.test(s.label.trim()) ? MODEL_STEP_WORDS : labelTool !== null && logo !== null ? cap1(text) : stepWords(data, s.label, tool, s.kind === 'tool' ? s.detail : undefined),
      status,
      tool,
      logo,
      icon: failed && !isScriptStep(s) ? 'error' : isScriptStep(s) ? 'code' : KIND_ICON[s.kind],
      depth: Math.max(0, s.depth),
      kind: s.kind,
      ...(s.outcome !== undefined ? { outcome: s.outcome } : {}),
      ...(s.errorText !== undefined ? { errorText: s.errorText } : {}),
      startMs: s.startMs,
      endMs: s.endMs,
      detail: s.detail,
      ...(s.io ? { io: s.io } : {}),
      plainDetail: plainStepDetail(s),
      ...(s === slow ? { slowest: true } : {}),
      children: [],
    }
  })
  return buildTree(flat)
}
