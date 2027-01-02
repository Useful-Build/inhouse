// The charts a team routine's report drew, each kept as a file of its run (shared/chart-file.ts), so the Library and the
// run's Saved Files have them. Read from the run's messages at its end; nothing is asked of the model.
import { CHART_FILE_TYPE, chartFileName, chartsIn, titleForFile } from '../../shared/chart-file.ts'
import { readDrawableChart } from '../../shared/chart-block.ts'
import { all, stmt } from '../db/sql.ts'
import { FILE_CAPS } from '../files-io/caps.ts'
import type { fileStore } from '../files-io/store.ts'
import { chartFileIds } from './keys.ts'

export interface ReportChart { turnId: string; name: string; text: string }

/**
 * The charts in the run's words, oldest first, each once however often the run wrote it. One the app can't draw is left
 * to the report, which says so. Two with one title are told apart by a number.
 */
export async function chartsOfRun(db: D1Database, chatId: string): Promise<ReportChart[]> {
  const rows = await all<{ turn_id: string; text: string }>(db, stmt("SELECT turn_id, text FROM chat_messages WHERE chat_id = ? AND role = 'agent' AND text <> '' ORDER BY pos", chatId))
  const seen = new Set<string>()
  const names = new Set<string>()
  const out: ReportChart[] = []
  for (const { turn_id, text } of rows) {
    for (const c of chartsIn(text)) {
      const chart = readDrawableChart(c.source, c.word)
      if ('detail' in chart || seen.has(c.source)) continue
      seen.add(c.source)
      const title = titleForFile(chart.block.title) || 'Chart'
      let name = chartFileName(title)
      for (let n = 2; names.has(name); n++) name = chartFileName(`${title} ${n}`)
      names.add(name)
      out.push({ turnId: turn_id, name, text: `${c.block}\n` })
    }
  }
  // A turn saves no more files than this, and neither does its report.
  return out.slice(0, FILE_CAPS.maxFilesPerTurn)
}

/** Keeps each as a file, a millisecond apart so they list in the report's order. Done again, it changes nothing. */
export async function keepCharts(files: Pick<ReturnType<typeof fileStore>, 'saveMade'>, run: { slotKey: string; chatId: string }, charts: readonly ReportChart[], nowMs: number): Promise<void> {
  const ids = await chartFileIds(run.slotKey)
  for (const [n, c] of charts.entries()) {
    await files.saveMade({ id: ids[n]!, chatId: run.chatId, turnId: c.turnId, name: c.name, contentType: CHART_FILE_TYPE, text: c.text, nowMs: nowMs + n })
  }
}
