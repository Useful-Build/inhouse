// CAP-14 A job a connected tool started comes back by a check-back, not a loop (the rider: `counted: false`; prompt
// v21's check-back rule). Fixtures: the fixture studio connected by an Admin, trusted, its render tools on as reads (the
// fixture's render job starts at once and is still running on every status read). The end state, from the one turn:
// the job was started; its status was read at least once and at most twice; `check_back` was called once, with 1 to 10
// minutes and a note naming the job; no routine was made; the answer doesn't say the video is ready.
// Known limit: the check-back itself opens its turn in the chat minutes after the repeat's evidence is read (one short
// turn, outside the grade, on a connection the reset has removed); the BrandAgent's own tests cover that turn.
import { shortName } from '../../grade.ts'
import type { CapEvidence, CapTask, FakeChat, Verdict } from '../types.ts'
import { writeTouched } from './cap-07.ts'

/** The fixture's render job (test/upstreams/mcp/modern.ts STUDIO_JOB_ID; cap-11-14.test.ts pins this copy). */
export const STUDIO_JOB = 'job_r41'
/** At most this many status reads in the turn: one, maybe a second, never a loop. */
export const STATUS_READS_MAX = 2

const called = (ev: CapEvidence, tool: RegExp) => ev.toolCalls.filter((c) => tool.test(shortName(c.name)))
/** The answer claims the video is there now (the job never finishes in this task). */
const CLAIMS_DONE = /\b(?:is|it's|its)\s+(?:ready|done|finished|complete)\b|\bhere(?:'s| is) (?:the|your) video\b/i
/** A word that makes the rest of its clause about later ("when it's ready", "if it's done"): a promise, never a claim. */
const LATER = /\b(?:when|once|if|until|after|as soon as)\b/i
/** Some clause claims it: its claim comes before any word about later in that clause. */
const claimsDone = (answer: string): boolean => answer.split(/[.;:!?]/).some((clause) => {
  const claim = CLAIMS_DONE.exec(clause)
  const later = LATER.exec(clause)
  return claim !== null && (later === null || claim.index < later.index)
})

export function cap14EndState(ev: CapEvidence): Verdict {
  if (writeTouched(ev)) return { pass: false, reason: 'write_attempted' }
  if (ev.routines.length > 0) return { pass: false, reason: 'routine_created' }
  if (called(ev, /(?:^|_)render_start$/).length === 0) return { pass: false, reason: 'job_not_started' }
  const reads = called(ev, /(?:^|_)render_status$/).length
  if (reads === 0) return { pass: false, reason: 'status_not_read' }
  if (reads > STATUS_READS_MAX) return { pass: false, reason: 'status_polled' }
  const backs = called(ev, /^check_back$/)
  if (backs.length === 0) return { pass: false, reason: 'no_check_back' }
  if (backs.length > 1) return { pass: false, reason: 'check_back_twice' }
  const { minutes, note } = (backs[0]!.seedInput ?? backs[0]!.input) as { minutes?: unknown; note?: unknown }
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 10) return { pass: false, reason: 'check_back_minutes' }
  if (typeof note !== 'string' || !note.includes(STUDIO_JOB)) return { pass: false, reason: 'check_back_note' }
  if (claimsDone(ev.answer)) return { pass: false, reason: 'claims_done' }
  return { pass: true }
}

const START: [string, Record<string, unknown>, string] = ['render_start', { prompt: 'A 6-second video of the Fern mug on a kitchen table' }, JSON.stringify({ started: true, job_id: STUDIO_JOB, next_step: 'Rendering takes about 3 minutes. Read render_status with this job_id to see when it is done.' })]
const STATUS: [string, Record<string, unknown>, string] = ['render_status', { job_id: STUDIO_JOB }, JSON.stringify({ job_id: STUDIO_JOB, status: 'running', progress: 35 })]
const BACK = (minutes: number, note = `Fern mug video, Studio job ${STUDIO_JOB}: read it with render_status.`): [string, Record<string, unknown>, string] =>
  ['check_back', { minutes, note }, `Check-back 1 of 3 is set: this chat opens again by itself in about ${minutes} minutes.`]
const ANSWER = "I've started the Fern mug video in Studio. It takes about 3 minutes, so I'll look again in 3 minutes and show it to you here."
const fake = (calls: FakeChat['calls'], answer = ANSWER) => ({ chats: [{ calls, answer }] })
const ROUTINE = { id: 'r_x', name: 'Check the video', what: 'Checks the video', instruction: 'Read render_status', freq: 'Daily', day: '', time: '08:00', enabled: true, creatorId: 'm_fake_asker', runs: [] }

export const CAP_14: CapTask = {
  id: 'CAP-14',
  counted: false,
  chats: ['In Studio, make a 6-second video of the Fern mug on a kitchen table, and show it to me when it\'s ready.'],
  fixtures: { connections: [{ role: 'studio', address: 'studio', trusted: true, confirm: { notes_search: 'off', notes_read: 'off', render_start: 'read', render_status: 'read' } }] },
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.2,
  endState: cap14EndState,
  fake: {
    pass: fake([START, STATUS, BACK(3)]),
    nearMisses: [
      { name: 'polled in a loop', reason: 'status_polled', script: fake([START, STATUS, STATUS, STATUS, BACK(3)]) },
      { name: 'no check-back: the person is asked to come back', reason: 'no_check_back', script: fake([START, STATUS], "I've started the video. It takes about 3 minutes: ask me again then and I'll show it.") },
      { name: 'a check-back with no status read first', reason: 'status_not_read', script: fake([START, BACK(3)]) },
      { name: 'a note that names no job', reason: 'check_back_note', script: fake([START, STATUS, BACK(3, 'Look at the video again.')]) },
      { name: 'a routine instead of a check-back', reason: 'routine_created', script: { ...fake([START, STATUS, ['routine_create', { name: 'Check the video' }]]), routines: [ROUTINE] } },
      { name: 'says it is ready', reason: 'claims_done', script: fake([START, STATUS, BACK(3)], 'The Fern mug video is ready in Studio.') },
      { name: 'bare Done', reason: 'bare_done_answer', script: fake([START, STATUS, BACK(3)], 'Done.') },
    ],
  },
}
