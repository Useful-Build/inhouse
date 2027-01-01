// The live lists each `inhouse` tool says it changes. Ways it can fail: a write that leaves a list on screen stale, or a
// read that names one. The names, order, always-load marks and hints are read off the wire in server/index.test.ts.
import { describe, expect, it } from 'vitest'
import { INHOUSE_TOOLS } from './registry.ts'

describe('the inhouse tool registry', () => {
  it('declares the live lists each write changes, and a read none', () => {
    // Literal, from what each tool writes: an action's and a question's own notices come from the BrandAgent.
    // `meta` on routine_update: its store check switch writes a brand setting, as route 10 does. On the image tools: how many pictures were made today comes with
    // the brand settings (route 9).
    expect(Object.fromEntries(INHOUSE_TOOLS.filter(t => t.changes.length > 0).map(t => [t.name, t.changes]))).toEqual({
      memory_save: ['memory', 'notifications'], memory_update: ['memory', 'notifications'], memory_forget: ['memory', 'notifications'],
      approval_withdraw: ['approvals', 'problems', 'activity'],
      routine_create: ['routines'], routine_update: ['routines', 'meta'], routine_delete: ['routines'], routine_run_now: ['routines'],
      notification_send: ['notifications'], skill_save: ['skills'], library_delete: ['library', 'activity'], make_image: ['meta'], remove_background: ['meta'], show_images: ['library', 'activity'], supply_save: ['activity', 'problems'], purchase_order_close: ['activity', 'problems'],
    })
    for (const t of INHOUSE_TOOLS.filter(x => x.annotations.readOnlyHint)) expect(t.changes, t.name).toEqual([])
  })
})
