// The `inhouse` tool list. Ways it can fail, written first: a tool missing, renamed or added beyond the approved 20; the
// always-loaded seven wrong; a name off the `resource_action` rule; a read without readOnlyHint or a forget, delete or
// withdraw without destructiveHint. The 20 names and the seven are literals here (from the approved tool list,
// agent-tools 2026-11-14), never read from the registry.
import { describe, expect, it } from 'vitest'
import { ALWAYS_LOAD_META_KEY, INHOUSE_TOOLS } from './registry.ts'

const THE_20 = [
  'memory_search', 'memory_save', 'memory_update', 'memory_forget', 'memory_list',
  'approval_request', 'approval_get', 'approval_list', 'approval_withdraw',
  'question_ask',
  // The connect card (connect from chat).
  'connect_propose',
  'routine_create', 'routine_list', 'routine_update', 'routine_delete', 'routine_run_now',
  'history_search', 'history_read',
  'notification_send',
  // The read-only member lookup.
  'member_find',
  // Brand skills.
  'skill_save',
  // The Library tools.
  'library_search', 'library_get', 'library_delete',
  // A job a connected tool started comes back to the chat.
  'check_back',
  // What to reorder, and what a person said about buying it.
  'supply_get', 'supply_save', 'purchase_order_close',
]
// v17: these always load; `approval_request` is found by tool search (the Actions line's tools carry the usual asking).
// `check_back` too: the turn that started a job often ends without a tool search, so a deferred one was never called.
// Changing and retiring a fact are found by tool search: a fact changes rarely, and `memory_save` names the way.
const ALWAYS_LOADED = ['memory_search', 'memory_save', 'question_ask', 'routine_create', 'history_search', 'notification_send', 'check_back']

describe('the inhouse tool registry', () => {
  it('is exactly the approved list, in the list\'s order, with the always-loaded seven', () => {
    expect(INHOUSE_TOOLS.map(t => t.name)).toEqual(THE_20)
    expect(INHOUSE_TOOLS.filter(t => t.alwaysLoad).map(t => t.name)).toEqual(ALWAYS_LOADED)
    expect(ALWAYS_LOAD_META_KEY).toBe('anthropic/alwaysLoad')
  })
  it('names each tool resource_action and describes it', () => {
    for (const t of INHOUSE_TOOLS) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)+$/)
      expect(t.description.length, t.name).toBeGreaterThan(30)
    }
  })
  it('declares the live lists each write changes, and a read none', () => {
    // Literal, from what each tool writes: an action's and a question's own notices come from the BrandAgent.
    // `meta` on routine_update: its store check switch writes a brand setting, as route 10 does.
    expect(Object.fromEntries(INHOUSE_TOOLS.filter(t => t.changes.length > 0).map(t => [t.name, t.changes]))).toEqual({
      memory_save: ['memory', 'notifications'], memory_update: ['memory', 'notifications'], memory_forget: ['memory', 'notifications'],
      approval_withdraw: ['approvals', 'problems', 'activity'],
      routine_create: ['routines'], routine_update: ['routines', 'meta'], routine_delete: ['routines'], routine_run_now: ['routines'],
      notification_send: ['notifications'], skill_save: ['skills'], library_delete: ['library', 'activity'], supply_save: ['activity', 'problems'], purchase_order_close: ['activity', 'problems'],
    })
    for (const t of INHOUSE_TOOLS.filter(x => x.annotations.readOnlyHint)) expect(t.changes, t.name).toEqual([])
  })
  it('marks the reads and the destructive ones', () => {
    const reads = ['memory_search', 'memory_list', 'approval_get', 'approval_list', 'routine_list', 'history_search', 'history_read', 'member_find', 'library_search', 'supply_get']
    const destructive = ['memory_forget', 'approval_withdraw', 'routine_delete', 'library_delete']
    expect(INHOUSE_TOOLS.filter(t => t.annotations.readOnlyHint).map(t => t.name)).toEqual(reads)
    expect(INHOUSE_TOOLS.filter(t => t.annotations.destructiveHint).map(t => t.name)).toEqual(destructive)
  })
})
