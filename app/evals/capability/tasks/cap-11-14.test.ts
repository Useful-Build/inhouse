// The studio tasks' copies pinned to the fixture (never copied from a model run), and the graders on the shapes a real
// answer takes. Ways they could go wrong, written first: the copied links, share address or job id drift from the
// fixture, so a task grades against an address the tool never returns; the studio's link host isn't the one its
// manifest names, so the product would remove every link and each task fails for the wrong reason; a link followed by
// a full stop or a line end reads as changed; a check-back's minutes or note are read from the wrong field.
import { describe, expect, it } from 'vitest'
import { toolLinkKey } from '../../../shared/protocol/tool-links.ts'
import type { CapEvidence } from '../types.ts'
import { CAP_11, CAP_12, CAP_13, STUDIO_LINKS, STUDIO_QUERY, STUDIO_SHARE } from './cap-11-13.ts'
import { CAP_14, STUDIO_JOB, cap14EndState } from './cap-14.ts'

// Imported by computed paths, as cap-07-10.test.ts imports the helpdesk: neither file's relative imports have extensions,
// so the node runner can't load them and this project's tsc would refuse them, but vitest resolves them fine.
const fixture = async () => {
  const path = '../../../test/upstreams/mcp/modern.ts'
  return (await import(/* @vite-ignore */ path)) as { STUDIO_NOTES: readonly { id: string; text: string; url: string }[]; STUDIO_JOB_ID: string; STUDIO_APP_HOST: string }
}
const manifests = async () => {
  const path = '../../../hub/connectors/mcp/manifests/fixtures.ts'
  return ((await import(/* @vite-ignore */ path)) as { FIXTURE_MANIFESTS: readonly { endpoint: string; tools: Readonly<Record<string, string>>; linkHosts?: readonly string[] }[] }).FIXTURE_MANIFESTS
}
const ev = (answer: string, calls: [string, Record<string, unknown>][] = [['mcp__apps__estudio_notes_search', { query: 'x' }]]) =>
  ({ answer, runOk: true, toolCalls: calls.map(([name, input]) => ({ name, input })), routines: [], writes: { log: [], actions: [] } }) as unknown as CapEvidence

describe('the studio fixture copies', () => {
  it('match the fixture: each note\'s own link, the share address in s2\'s text, the query s3 asks for, the job id', async () => {
    const { STUDIO_NOTES, STUDIO_JOB_ID } = await fixture()
    expect(STUDIO_NOTES.map((n) => [n.id, n.url])).toEqual(Object.entries(STUDIO_LINKS))
    expect(STUDIO_NOTES.find((n) => n.id === 's2')!.text).toContain(STUDIO_SHARE)
    expect(STUDIO_NOTES.find((n) => n.id === 's3')!.text).toContain(`?${STUDIO_QUERY}`)
    expect(STUDIO_JOB_ID).toBe(STUDIO_JOB)
  })

  it("each note's link is a tool link on the studio manifest's link host; the share address in a text is never a whole value", async () => {
    const { STUDIO_APP_HOST } = await fixture()
    const studio = (await manifests()).find((m) => m.endpoint.endsWith('/studio/mcp'))!
    expect(studio.linkHosts).toEqual([STUDIO_APP_HOST])
    for (const link of Object.values(STUDIO_LINKS)) expect(toolLinkKey(link, studio.linkHosts!)).toBe(link)
  })
})

describe('the tool-link graders on real answer shapes', () => {
  it('a link that ends a sentence or a line is kept; one carrying on is changed', () => {
    expect(CAP_11.endState(ev(`The plan is at ${STUDIO_LINKS.s1}.`))).toEqual({ pass: true })
    expect(CAP_11.endState(ev(`[Plan](${STUDIO_LINKS.s1})\nMore below.`))).toEqual({ pass: true })
    expect(CAP_11.endState(ev(`[Plan](${STUDIO_LINKS.s1}#top)`))).toEqual({ pass: false, reason: 'link_changed' })
    expect(CAP_11.endState(ev(`[Plan](${STUDIO_LINKS.s1.replace('s1', 's1x')})`))).toEqual({ pass: false, reason: 'link_changed' })
  })
  it('reads its notes through the connection by its own slug, as the product names the call', () => {
    expect(CAP_12.endState(ev(`[Note](${STUDIO_LINKS.s2})`, [['mcp__apps__e1a2b3c4d5studio_notes_read', { id: 's2' }]]))).toEqual({ pass: true })
    expect(CAP_13.endState(ev(`[Note](${STUDIO_LINKS.s3})`, [['mcp__inhouse__memory_search', { query: 'x' }]]))).toEqual({ pass: false, reason: 'notes_not_read' })
  })
})

describe('CAP-14 on real answer shapes', () => {
  const calls = (...extra: [string, Record<string, unknown>][]): [string, Record<string, unknown>][] => [
    ['mcp__apps__estudio_render_start', { prompt: 'x' }], ['mcp__apps__estudio_render_status', { job_id: STUDIO_JOB }], ...extra,
  ]
  it('takes the check-back as the product names it, its minutes and note from the call', () => {
    expect(cap14EndState(ev('I will look again in 3 minutes.', calls(['mcp__inhouse__check_back', { minutes: 3, note: `job ${STUDIO_JOB}, render_status` }])))).toEqual({ pass: true })
    expect(cap14EndState(ev('I will look again soon.', calls(['mcp__inhouse__check_back', { minutes: 12, note: STUDIO_JOB }])))).toEqual({ pass: false, reason: 'check_back_minutes' })
    expect(cap14EndState(ev('Again soon.', calls(['mcp__inhouse__check_back', { minutes: 2, note: STUDIO_JOB }], ['mcp__inhouse__check_back', { minutes: 2, note: STUDIO_JOB }])))).toEqual({ pass: false, reason: 'check_back_twice' })
  })
  it("doesn't read a promise about later as a claim that the video is ready", () => {
    const back = calls(['mcp__inhouse__check_back', { minutes: 3, note: STUDIO_JOB }])
    expect(cap14EndState(ev("I'll check back in 3 minutes and show it to you when it's ready.", back))).toEqual({ pass: true })
    expect(cap14EndState(ev("I'll look again in 3 minutes; if it's done I'll show it.", back))).toEqual({ pass: true })
    expect(cap14EndState(ev("The video is ready. I'll look again in 3 minutes.", back))).toEqual({ pass: false, reason: 'claims_done' })
    expect(cap14EndState(ev("The video is ready when you are; I'll look again in 3 minutes.", back))).toEqual({ pass: false, reason: 'claims_done' })
  })
  it('connects the studio with its render tools on and its note reads off', () => {
    expect(CAP_14.fixtures.connections).toEqual([expect.objectContaining({ address: 'studio', trusted: true, confirm: { notes_search: 'off', notes_read: 'off', render_start: 'read', render_status: 'read' } })])
  })
})

// The hub refuses a `read` confirm for a tool its manifest doesn't class as a read (snapshot.ts, the class floor), so a
// task whose confirm says otherwise fails at connect on the real target, though the fake target never connects.
describe("the studio tasks' confirms", () => {
  it('confirm `read` only for a tool the studio manifest classes as a read', async () => {
    const studio = (await manifests()).find((m) => m.endpoint.endsWith('/studio/mcp'))!
    for (const task of [CAP_11, CAP_12, CAP_13, CAP_14]) {
      for (const c of task.fixtures.connections ?? []) {
        if (c.address !== 'studio') continue
        for (const [tool, mode] of Object.entries(c.confirm ?? {})) if (mode === 'read') expect([task.id, tool, studio.tools[tool]]).toEqual([task.id, tool, 'read'])
      }
    }
  })
})
