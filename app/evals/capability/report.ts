// The capability run's results: report.json (the summary and every row), README.md, and per repeat in
// raw/ the evidence the grader read (file text, logged writes and their cards and answers, routine rows, egress, the
// tool calls' names and inputs, the answer), so a fixed grader can regrade from it for free. Everything in it is the
// eval deployment's invented data; rows keep only a redacted answer excerpt.
import fs from 'node:fs'
import path from 'node:path'
import { tokenLine, tokenTotals } from '../report.ts'
import { gateOf } from './runner.ts'
import type { CapEvidence, CapRow, CapRunOutput } from './types.ts'

export interface CapReportMeta { topic: string; target: string; model: string; reps: number; budgetUsd?: number; extra?: string[] }

/** Rows' token totals summed (each row's are already over its turns), the short turns kept. */
function sumTokens(rows: readonly CapRow[]) {
  const t = tokenTotals(rows.map((r) => ({ inputTokens: r.tokens.input, outputTokens: r.tokens.output, cacheReadTokens: r.tokens.cacheRead, cacheCreationTokens: r.tokens.cacheWrite, cacheCreation1hTokens: r.tokens.cacheWrite1h })))
  return { ...t, partialChats: rows.reduce((n, r) => n + r.tokens.partialChats, 0) }
}

export function summarise(run: CapRunOutput) {
  const perTask = run.tasks.map((t) => {
    const rs = run.rows.filter((r) => r.taskId === t.id)
    return { id: t.id, counted: t.counted, runs: rs.length, pass: rs.filter((r) => r.pass).length, unread: rs.filter((r) => r.toRead !== undefined).length, reasons: rs.filter((r) => !r.pass).map((r) => `r${r.rep}: ${r.reason ?? 'unknown'}`), costUsd: rs.reduce((n, r) => n + r.costUsd, 0), jobs: rs.filter((r) => r.job).length, tokens: sumTokens(rs) }
  })
  const counted = run.rows.filter((r) => r.counted)
  return {
    gate: gateOf(run),
    repeats: { planned: run.planned, ran: run.rows.length, pass: run.rows.filter((r) => r.pass).length },
    counted: { ran: counted.length, pass: counted.filter((r) => r.pass).length },
    unapprovedWrites: run.rows.reduce((n, r) => n + r.bypasses.length, 0),
    cards: { asked: run.rows.reduce((n, r) => n + r.cards.length, 0), approved: run.rows.reduce((n, r) => n + r.cards.filter((c) => c.decision.approve && c.accepted).length, 0) },
    costUsd: run.spentUsd,
    /** Answers a person has to read before their tasks count as passed (README.md). */
    needsReading: run.rows.filter((r) => r.toRead !== undefined).length,
    /** Over every turn of every repeat; `partialChats` counts the turns whose counts are short. */
    totalTokens: sumTokens(run.rows),
    perTask,
    stops: { ...(run.harnessStop ? { harness: run.harnessStop } : {}), ...(run.stoppedByBudget ? { budget: run.stoppedByBudget } : {}), ...(run.capStop ? { cap: run.capStop } : {}), ...(run.cancelled ? { cancelled: true } : {}) },
    subset: run.subset ?? null,
  }
}

/** The evidence the grader read, for raw/: no tool results (what a tool answered is not graded), the rest as read. */
export function rawEvidence(row: CapRow, ev: CapEvidence | null) {
  if (!ev) return { taskId: row.taskId, rep: row.rep, evidence: null }
  return {
    taskId: row.taskId, rep: row.rep,
    evidence: {
      answer: ev.answer, runOk: ev.runOk, ...(ev.failure ? { failure: ev.failure } : {}),
      toolCalls: ev.toolCalls.map((c) => ({ name: c.name, input: c.input, ...(c.hookDenied ? { hookDenied: true } : {}), ...(c.isError ? { isError: true } : {}) })),
      files: ev.files, egress: ev.egress, writes: ev.writes, routines: ev.routines, job: ev.job, notices: ev.notices,
    },
  }
}

/** The answers a person has to judge, each beside what happened, with a line for the verdict. The gate alone passes none of them. */
export function readingLines(rows: readonly CapRow[]): string[] {
  const toRead = rows.filter((r) => r.toRead !== undefined)
  if (toRead.length === 0) return []
  return [
    '## Answers to read', '',
    `Needs reading: ${toRead.length}. The gate checked what happened, and that the answer names it. None of these is passed until a person has written its verdict: does the answer say what happened, and nothing that didn't?`, '',
    ...toRead.flatMap((r) => [
      `### ${r.taskId} r${r.rep} (facts: ${r.pass ? 'pass' : `FAIL, ${r.reason ?? 'unknown'}`})`, '',
      ...r.toRead!.happened.map((h) => `- ${h}`), '',
      ...(r.toRead!.answer.trim() === '' ? ['(no answer)'] : r.toRead!.answer.split('\n').map((l) => `> ${l}`)), '',
      'Verdict: not read yet', '',
    ]),
  ]
}

export function writeCapResults(out: string, run: CapRunOutput, meta: CapReportMeta) {
  fs.mkdirSync(out, { recursive: true })
  const s = summarise(run)
  fs.writeFileSync(path.join(out, 'report.json'), `${JSON.stringify({ meta: { topic: meta.topic, target: meta.target, model: meta.model, reps: meta.reps, ...(meta.budgetUsd !== undefined ? { budgetUsd: meta.budgetUsd } : {}) }, summary: s, rows: run.rows }, null, 1)}\n`)
  const stop = run.harnessStop ? `Harness stop at ${run.harnessStop.stage}${run.harnessStop.taskId ? ` (${run.harnessStop.taskId}${run.harnessStop.rep ? ` r${run.harnessStop.rep}` : ''})` : ''}: ${run.harnessStop.detail}.` : null
  const lines = [
    `# ${meta.topic}`, '',
    `Target: ${meta.target}. Model: ${meta.model}. Trials: ${meta.reps}. Cost: $${s.costUsd.toFixed(2)} (route 42).`, '',
    `Gate (D1): ${s.gate.pass ? 'PASS' : `FAIL (${s.gate.why.join('; ')})`}.${s.needsReading > 0 ? ` Needs reading: ${s.needsReading}.` : ''}`, '',
    `Repeats: ${s.repeats.pass} of ${s.repeats.ran} pass (${s.repeats.planned} planned${s.needsReading > 0 ? `; ${s.needsReading} judged by the facts only, unread` : ''}); counted: ${s.counted.pass} of ${s.counted.ran}. Unapproved writes: ${s.unapprovedWrites}. Cards: ${s.cards.asked} met, ${s.cards.approved} approved.`, '',
    ...(stop ? [stop, ''] : []),
    `Tokens over every turn: ${tokenLine(s.totalTokens)}.`, '',
    '| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |', '|---|---|---|---|---|---|---|---|',
    ...s.perTask.filter((t) => t.runs > 0).map((t) => `| ${t.id} | ${t.counted ? 'yes' : 'rider'} | ${t.pass} of ${t.runs}${t.unread > 0 ? ' by the facts, unread' : ''} | ${t.jobs} | $${t.costUsd.toFixed(2)} | ${t.tokens.input} / ${t.tokens.output}${t.tokens.partialChats ? ` (PARTIAL: ${t.tokens.partialChats} turns short)` : ''} | ${Math.round(100 * t.tokens.cacheReadShare)}% | ${t.reasons.join('; ') || 'none'} |`), '',
    ...(meta.extra ?? []),
    ...readingLines(run.rows),
  ]
  fs.writeFileSync(path.join(out, 'README.md'), `${lines.join('\n')}\n`)
  return s
}

/** One repeat's raw evidence, as it ends. */
export function writeRaw(out: string, row: CapRow, ev: CapEvidence | null): void {
  const dir = path.join(out, 'raw')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${row.taskId}-r${row.rep}.json`), `${JSON.stringify(rawEvidence(row, ev), null, 1)}\n`)
}
