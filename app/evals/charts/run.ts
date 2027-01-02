// The charts set: does the agent chart numbers as a chart block the chat reads, of the right type, with a finding as
// its title and a source line; pick a table, a sentence or a Mermaid diagram when that serves better; and spend fewer
// output tokens than the old prompt's Mermaid `xychart-beta` answer for the same numbers?
//
// Each case goes to `claude -p` as one message under the product's static system prompt (SYSTEM_PROMPT_V2, the turn's
// fallback: the whole static block, the hedged apps line and no actions) and no tools, from an empty folder with no
// user rules, skills or MCP servers, billed to the seat's sign-in. The `after` arm is this checkout's prompt; the
// `before` arm is the same prompt with v21's charts line in place of this one, and runs only the paired cases.
// grade.ts grades each answer with the chat's own chart reader; one more `claude -p` call judges whether each chart
// title states a finding.
//
//   node evals/charts/run.ts --dry                               # the plan and the prompts, no calls
//   node evals/charts/run.ts --out evals/results/<dir> [--reps 3] [--cases TR1,RK1] [--arms after,before] [--budget 10]
//   node evals/charts/run.ts --regrade evals/results/<dir>       # grade and judge a run's saved answers (one with no report yet)
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHARTS_LINE, SYSTEM_PROMPT_V2, SYSTEM_PROMPT_VERSION } from '../../server/prompt/system.ts'
import { EVAL_EFFORT, EVAL_MODEL } from '../model.ts'
import { CHART_CASES, CHART_GROUPS } from './cases.ts'
import { gradeAnswer, type ChartGrade } from './grade.ts'

export const MODEL = EVAL_MODEL
export const EFFORT = EVAL_EFFORT

/** v21's charts line, word for word: the `before` arm. */
const V21_CHARTS_LINE =
  'Charts and diagrams: draw them right in your answer as a ```mermaid code block, which the chat shows as a figure. ' +
  'It draws these types: `xychart-beta`, `pie`, `quadrantChart`, `flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `erDiagram`, `gantt`, `timeline`, `journey`; for a bar or line chart use `xychart-beta` (a `bar` and a `line` can share one chart). ' +
  'Write labels as plain words in double quotes when they hold brackets or punctuation; no HTML tags (such as <br/>), no backslashes and no styles that name a web address, or the chat shows the code instead. ' +
  "Make a file (a spreadsheet, PDF or slides with a chart in it) only when the person wants something to keep or send; then use that file skill's chart section."

type Arm = 'after' | 'before'

function promptOf(arm: Arm): string {
  if (arm === 'after') return SYSTEM_PROMPT_V2
  const parts = SYSTEM_PROMPT_V2.split(CHARTS_LINE)
  if (parts.length !== 2) throw new Error(`the static prompt holds the charts line ${parts.length - 1} times, not once`)
  return parts.join(V21_CHARTS_LINE)
}

interface Usage {
  input_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number; output_tokens: number
  output_tokens_details?: { thinking_tokens?: number }
}
/** One answer; `error` when the call itself failed (it grades as a failure, never as a pass, and never stops the run). */
interface Answer { id: string; arm: Arm; rep: number; text: string; usage: Usage; costUsd: number; ms: number; model: string[]; error?: string }

const args = process.argv.slice(2)
const value = (name: string): string | undefined => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1] }
const reps = Number(value('--reps') ?? 3)
const arms = (value('--arms') ?? 'after,before').split(',') as Arm[]
const only = value('--cases')?.split(',')
const budget = Number(value('--budget') ?? 10)
const concurrency = Number(value('--concurrency') ?? 3)
const cases = CHART_CASES.filter(c => only === undefined || only.includes(c.id))
if (only !== undefined && cases.length !== only.length) throw new Error(`unknown case in --cases ${only.join(',')}`)
for (const a of arms) if (a !== 'after' && a !== 'before') throw new Error(`unknown arm ${a}`)

const plan = cases.flatMap(c => arms.filter(a => a === 'after' || c.paired).flatMap(arm =>
  Array.from({ length: reps }, (_, i) => ({ c, arm, rep: i + 1 }))))

/** `claude -p` as a clean arm: no user rules, skills, MCP servers or tools; JSON out; a hard timeout. */
function ask(system: string, message: string, timeoutMs = 300_000): Promise<{ text: string; usage: Usage; costUsd: number; ms: number; model: string[] }> {
  const home = process.env.HOME ?? ''
  // The run's folder stays empty: the prompt file sits in a folder of its own.
  const dir = mkdtempSync(join(tmpdir(), 'charts-eval-'))
  const promptFile = join(mkdtempSync(join(tmpdir(), 'charts-eval-prompt-')), 'system.txt')
  writeFileSync(promptFile, system)
  const argv = [
    '-p', message, '--model', MODEL, '--effort', EFFORT, '--system-prompt-file', promptFile, '--tools', '',
    '--output-format', 'json', '--no-session-persistence', '--setting-sources', 'project', '--disable-slash-commands',
    '--strict-mcp-config', '--settings', JSON.stringify({ claudeMdExcludes: [`${home}/.claude/CLAUDE.md`, '**/CLAUDE.md'] }),
  ]
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn('claude', argv, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', d => { out += d })
    child.stderr.on('data', d => { err += d })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`claude -p timed out after ${timeoutMs} ms`)) }, timeoutMs)
    child.on('close', code => {
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(`claude -p exited ${code}: ${err.slice(0, 500)} ${out.slice(0, 500)}`))
      const json = JSON.parse(out) as { result: string; is_error: boolean; usage: Usage; total_cost_usd: number; modelUsage?: Record<string, unknown> }
      if (json.is_error) return reject(new Error(`claude -p answered an error: ${json.result}`))
      resolve({ text: json.result, usage: json.usage, costUsd: json.total_cost_usd, ms: Date.now() - started, model: Object.keys(json.modelUsage ?? {}) })
    })
  })
}

/** One judge call for every chart title: does it state what the numbers show, or only name the topic? */
async function judgeTitles(items: { key: string; ask: string; title: string }[]): Promise<{ verdicts: Record<string, boolean>; costUsd: number }> {
  if (items.length === 0) return { verdicts: {}, costUsd: 0 }
  const system = 'You grade chart titles. A title passes when it states a finding: what the numbers show (a change, a comparison, a leader, a share, where something drops), such as "Web orders doubled in March". It fails when it only names the topic or the measure, such as "Orders by month", "Revenue trend" or "Sales by channel, November". Judge only that, not wording or length.'
  const list = items.map(i => `${i.key}\nQuestion: ${i.ask.split('\n')[0]!.slice(0, 160)}\nTitle: ${i.title}`).join('\n\n')
  const message = `Grade each title below. Answer with only a JSON object mapping each key to true (states a finding) or false.\n\n${list}`
  const r = await ask(system, message)
  const match = /\{[\s\S]*\}/.exec(r.text)
  if (!match) throw new Error(`the judge answered no JSON: ${r.text.slice(0, 300)}`)
  const verdicts = JSON.parse(match[0]) as Record<string, boolean>
  for (const i of items) if (typeof verdicts[i.key] !== 'boolean') throw new Error(`the judge gave no verdict for ${i.key}`)
  return { verdicts, costUsd: r.costUsd }
}

interface Row extends ChartGrade {
  id: string; group: string; arm: Arm; rep: number
  titleFinding: boolean | null
  pass: boolean
  outputTokens: number
  /** Output tokens less thinking: the answer the person reads. */
  answerTokens: number
  promptTokens: number
  costUsd: number
}

async function gradeAll(dir: string, answers: Answer[]): Promise<void> {
  if (existsSync(join(dir, 'report.json'))) throw new Error(`${dir} already holds a report; never overwrite results`)
  const graded = answers.map(a => ({ a, c: CHART_CASES.find(c => c.id === a.id)!, g: gradeAnswer(CHART_CASES.find(c => c.id === a.id)!, a.text) }))
  const items = graded.filter(x => x.a.arm === 'after').flatMap(x => x.g.titles.map((title, n) => ({ key: `${x.a.id}-r${x.a.rep}-t${n + 1}`, ask: x.c.ask, title })))
  const judged = await judgeTitles(items)
  writeFileSync(join(dir, 'judge.json'), `${JSON.stringify({ items, verdicts: judged.verdicts, costUsd: judged.costUsd }, null, 2)}\n`)
  const rows: Row[] = graded.map(({ a, c, g }) => {
    const titleFinding = a.arm === 'after' && g.titles.length > 0 ? g.titles.every((_, n) => judged.verdicts[`${a.id}-r${a.rep}-t${n + 1}`]) : null
    if (a.error !== undefined) g.reasons.unshift(`harness error: ${a.error}`)
    const pass = a.error === undefined && g.choice && g.valid !== false && g.type !== false && g.titled !== false && g.sourced !== false && (a.arm === 'before' || titleFinding !== false)
    return {
      id: a.id, group: c.group, arm: a.arm, rep: a.rep, ...g, titleFinding, pass,
      outputTokens: a.usage.output_tokens,
      answerTokens: a.usage.output_tokens - (a.usage.output_tokens_details?.thinking_tokens ?? 0),
      promptTokens: a.usage.input_tokens + a.usage.cache_creation_input_tokens + a.usage.cache_read_input_tokens,
      costUsd: a.costUsd,
    }
  })
  const after = rows.filter(r => r.arm === 'after')
  const rate = (rs: Row[], key: keyof Row): string => {
    const set = rs.filter(r => r[key] !== null)
    return set.length === 0 ? '-' : `${set.filter(r => r[key] === true).length}/${set.length}`
  }
  const groups = CHART_GROUPS.map(group => {
    const rs = after.filter(r => r.group === group)
    return { group, pass: rate(rs, 'pass'), choice: rate(rs, 'choice'), valid: rate(rs, 'valid'), type: rate(rs, 'type'), titled: rate(rs, 'titled'), titleFinding: rate(rs, 'titleFinding'), sourced: rate(rs, 'sourced') }
  }).filter(g => g.pass !== '-')
  const median = (xs: number[]): number => { const s = [...xs].sort((x, y) => x - y); return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2 }
  const paired = CHART_CASES.filter(c => c.paired && rows.some(r => r.id === c.id && r.arm === 'before')).map(c => {
    const of = (arm: Arm) => rows.filter(r => r.id === c.id && r.arm === arm)
    return {
      id: c.id,
      outputTokens: { before: median(of('before').map(r => r.outputTokens)), after: median(of('after').map(r => r.outputTokens)) },
      answerTokens: { before: median(of('before').map(r => r.answerTokens)), after: median(of('after').map(r => r.answerTokens)) },
      figureChars: { before: median(of('before').map(r => r.figureChars)), after: median(of('after').map(r => r.figureChars)) },
      beforeFigures: of('before').map(r => r.reasons.join('; ') || 'no Mermaid chart found'),
    }
  })
  // The same message under each arm: the difference in prompt tokens is the charts line's own.
  const promptTokens = Object.fromEntries((['after', 'before'] as const).map(arm => [arm, median(rows.filter(r => r.arm === arm && paired.some(p => p.id === r.id)).map(r => r.promptTokens))]))
  const spent = answers.reduce((n, a) => n + a.costUsd, 0) + judged.costUsd
  const report = {
    model: MODEL, effort: EFFORT, promptVersion: SYSTEM_PROMPT_VERSION, cases: [...new Set(rows.map(r => r.id))].length,
    reps: Math.max(...rows.map(r => r.rep)),
    pass: rate(after, 'pass'), groups, paired, promptTokensMedian: promptTokens,
    costUsd: Number(spent.toFixed(4)),
    rows,
  }
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`after arm: ${report.pass} pass`)
  for (const g of groups) console.log(`  ${g.group.padEnd(8)} pass ${g.pass}  choice ${g.choice}  valid ${g.valid}  type ${g.type}  finding title ${g.titleFinding}  source ${g.sourced}`)
  for (const p of paired) console.log(`  ${p.id} output tokens before ${p.outputTokens.before} after ${p.outputTokens.after}; answer tokens before ${p.answerTokens.before} after ${p.answerTokens.after}; figure chars before ${p.figureChars.before} after ${p.figureChars.after}`)
  for (const r of rows.filter(r => !r.pass && r.arm === 'after')) console.log(`  FAIL ${r.id} r${r.rep}: ${r.reasons.join('; ') || (r.titleFinding === false ? 'title names only the topic' : '?')}`)
  console.log(`cost $${report.costUsd}`)
}

async function main(): Promise<void> {
  const regrade = value('--regrade')
  if (regrade !== undefined) {
    const raw = join(regrade, 'raw')
    const answers = readdirSync(raw).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(raw, f), 'utf8')) as Answer)
    await gradeAll(regrade, answers)
    return
  }
  if (args.includes('--dry')) {
    console.log(`${plan.length} answers (${cases.length} cases, ${reps} reps, arms ${arms.join(', ')}), ${MODEL} at ${EFFORT} effort, budget $${budget}.`)
    console.log(`after prompt ${promptOf('after').length} chars, before prompt ${promptOf('before').length} chars (prompt v${SYSTEM_PROMPT_VERSION} vs v21's charts line).`)
    return
  }
  const out = value('--out')
  if (out === undefined) throw new Error('--out <dir> is required (or --dry, or --regrade <dir>)')
  if (existsSync(join(out, 'report.json'))) throw new Error(`${out} already holds a run; never overwrite results`)
  mkdirSync(join(out, 'raw'), { recursive: true })
  mkdirSync(join(out, 'prompts'), { recursive: true })
  for (const arm of arms) writeFileSync(join(out, 'prompts', `${arm}.txt`), promptOf(arm))

  const answers: Answer[] = []
  let spent = 0
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < plan.length) {
      if (spent >= budget) return
      const { c, arm, rep } = plan[next++]!
      const r = await ask(promptOf(arm), c.ask).catch((e: unknown) => ({
        text: '', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
        costUsd: 0, ms: 0, model: [], error: e instanceof Error ? e.message : String(e),
      }))
      spent += r.costUsd
      const answer: Answer = { id: c.id, arm, rep, ...r }
      if (answer.error !== undefined) console.log(`${c.id} ${arm} r${rep}: HARNESS ERROR ${answer.error}`)
      answers.push(answer)
      writeFileSync(join(out, 'raw', `${c.id}-${arm}-r${rep}.json`), `${JSON.stringify(answer, null, 2)}\n`)
      console.log(`${c.id} ${arm} r${rep}: ${r.usage.output_tokens} out, $${r.costUsd.toFixed(4)} (total $${spent.toFixed(2)})`)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  if (answers.length < plan.length) console.log(`budget $${budget} reached: ${plan.length - answers.length} answers not asked`)
  await gradeAll(out, answers)
}

await main()
