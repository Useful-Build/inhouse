// A team routine's report keeps its charts as Library files. Ways it can go wrong: a chart is kept twice (an end delivered
// again, a block written twice); a private run's chart reaches the team's Library; a block that can't be read is kept; two
// charts with one title lose one; the run's line doesn't count them; a failed save stops the run's end; an app from before
// chart files can't list or download one.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chartsIn, titleForFile } from '../../shared/chart-file.ts'
import { LibraryFileSchema } from '../../shared/contract/library.ts'
import { libraryDownloadName } from '../files/names.ts'
import { libraryStore } from '../files/store.ts'
import { libraryFile } from '../files/view.ts'
import { MIN, addPerson, at, db, fresh, harness, insertRoutine, routine, setZone } from './test-kit.ts'
import type { FakeTurn, Harness } from './test-kit.ts'

const CREATOR = 'm_report_charts'
const SIX = at('2026-06-01T10:00:00Z')
const library = libraryStore({ db, bucket: env.FILES })

const chart = (title: string | null, rows = 'Mon,7900\nTue,8250\nWed,8640\nThu,8710') => `\`\`\`chart\ntype: bar\n${title === null ? '' : `title: ${title}\n`}unit: USD\nday,Revenue\n${rows}\n\`\`\``

beforeAll(() => addPerson(CREATOR))
beforeEach(async () => {
  await fresh()
  await db.prepare('DELETE FROM tool_connections').run()
  await setZone('America/New_York')
})

async function ran(h: Harness, ...texts: string[]): Promise<FakeTurn> {
  await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN, name: 'Weekly numbers' }))
  await h.tick(SIX)
  const [turn] = h.runs.turns.values()
  for (const [pos, text] of texts.entries()) {
    await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', ?, ?, 1)")
      .bind(`${turn!.turnId}.${pos}`, turn!.chatId, turn!.runId, turn!.turnId, pos, text, JSON.stringify({ type: 'text', text })).run()
  }
  return turn!
}
const listed = async () => (await library.page({ deleted: false, limit: 20, before: null })).rows.filter(r => r.owner_id === 'm_system').toReversed()
const line = async (turn: FakeTurn) => db.prepare('SELECT state, summary_text, quiet FROM routine_slots WHERE chat_id = ?').bind(turn.chatId).first()

describe('a report with charts', () => {
  it('keeps each as a file of its turn, once however often its end is delivered, and its line counts them', async () => {
    const h = harness()
    const first = chart('Every day beat last week')
    const turn = await ran(h, `Checking.\n\n${first}`, `Sales rose.\n\n${first}\n\nAnd orders:\n\n~~~bar\ntitle: Orders held: 4/5\nday,Orders\nMon,4\nTue,5\n~~~`)
    await h.end(turn, SIX + 5 * MIN)
    await h.end(turn, SIX + 6 * MIN)
    const rows = await listed()
    expect(rows.map(r => r.name)).toEqual(['Every day beat last week.chart.md', 'Orders held 4 5.chart.md'])
    expect(await new Response((await library.readObject(rows[0]!))!.body).text()).toBe(`${first}\n`)
    expect(await db.prepare('SELECT DISTINCT turn_id FROM chat_files WHERE chat_id = ?').bind(turn.chatId).first('turn_id')).toBe(turn.turnId)
    expect(await line(turn)).toEqual({ state: 'ended', summary_text: 'Saved 2 files', quiet: 0 })
    expect(h.changed[0]).toContain('library')
  })

  it('names two with one title apart, and one with none "Chart"', async () => {
    const h = harness()
    await h.end(await ran(h, [chart('Sales rose'), chart('Sales rose', 'Mon,1\nTue,2\nWed,3'), chart(null)].join('\n\n')), SIX + MIN)
    expect((await listed()).map(r => r.name)).toEqual(['Sales rose.chart.md', 'Sales rose 2.chart.md', 'Chart.chart.md'])
  })

  it('leaves a block that cannot be read to the report, and a report with no chart as it was', async () => {
    const h = harness()
    const turn = await ran(h, '```chart\ntype: bar\ntitle: Broken\n```\n\n```sql\nSELECT 1\n```')
    await h.end(turn, SIX + MIN)
    expect(await listed()).toEqual([])
    expect(await line(turn)).toEqual({ state: 'ended', summary_text: 'Nothing to report', quiet: 1 })
    expect(h.changed[0]).not.toContain('library')
  })

  it("keeps none of a run only its maker may read: the Library is the whole team's", async () => {
    const h = harness()
    const turn = await ran(h, chart('From my own mail'))
    await db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, owner, owner_known, req_id)
        VALUES ('mcp:mine', 'mine', 'Mine', '', 'https', 'signin', 'live', 0, 0, 0, 1, 1, 1, ?, 1, 'x')`,
    ).bind(CREATOR).run()
    await h.end(turn, SIX + MIN)
    expect(await listed()).toEqual([])
    expect(await line(turn)).toMatchObject({ state: 'ended' })
  })

  it('keeps none of a run that failed, and a save that fails is logged while the run still ends', async () => {
    const failed = harness()
    await failed.end(await ran(failed, chart('Half a report')), SIX + MIN, { outcome: 'failed', failure: 'run_failed' })
    expect(await listed()).toEqual([])
    await fresh()
    const h = harness()
    const turn = await ran(h, chart('Sales rose'))
    h.flush.ok = false
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await h.end(turn, SIX + MIN)
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'report_charts_not_kept' }))
    error.mockRestore()
    expect(await line(turn)).toMatchObject({ state: 'ended', summary_text: 'Nothing to report' })
  })
})

describe('a chart file as the Library sends it', () => {
  const sent = async () => {
    const h = harness()
    await h.end(await ran(h, chart('Sales rose')), SIX + MIN)
    const [row] = await listed()
    return { row: row!, file: libraryFile(row!, CREATOR, undefined) }
  }

  it('is its title, marked as a chart, and still the Markdown file an older app knows', async () => {
    const { row, file } = await sent()
    expect(file).toMatchObject({ name: 'Sales rose', chart: true, type: 'MD', kind: 'documents', place: 'routines', routineName: 'Weekly numbers' })
    // An older app's schema has no `chart`: it drops the field and reads the rest.
    const older = z.object(LibraryFileSchema.omit({ chart: true }).shape).parse(file)
    expect(older).toMatchObject({ name: 'Sales rose', type: 'MD', kind: 'documents' })
    expect(older).not.toHaveProperty('chart')
    expect(libraryDownloadName(row.name, row.content_type)).toBe('Sales rose.chart.md')
  })

  it("isn't claimed for any other file: a plain note, another type, or a person's own upload", async () => {
    const { row } = await sent()
    for (const over of [{ name: 'notes.md' }, { name: '.chart.md' }, { content_type: 'text/plain' }, { source: 'upload' as const }]) {
      const f = libraryFile({ ...row, ...over }, CREATOR, undefined)
      expect(f, JSON.stringify(over)).not.toHaveProperty('chart')
      expect(f.name).toBe(over.name ?? row.name)
    }
  })
})

it('reads chart blocks by their fence word, and a title as a file can carry it', () => {
  expect(chartsIn('```Bar\na,b\n```\n\n```js\nx\n```\n\n````chart\nc,d\n````').map(c => [c.word, c.source])).toEqual([['bar', 'a,b\n'], ['chart', 'c,d\n']])
  expect(titleForFile('..\u202eUp 5%: "May"/June\u0007')).toBe('Up 5% May June')
  expect(titleForFile('📈'.repeat(120))).toBe('📈'.repeat(100))
})
