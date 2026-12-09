// The Permissions tab's rules. Ways they could break, written first:
//  - a level maps to a mode the hub refuses (Always allow on a read-only tool as `write`, or on a write as `read`), or a
//    stored mode reads back as another level than the one set;
//  - a tool lands in the wrong group (a send or destructive tool under read-only), a tool the agent can't use gets a
//    level, or a tool waiting for review, hidden since it changed or held while the login is lost can be set;
//  - a group with tools at different levels shows one of them instead of Mixed, or Mixed is ever a level that's sent;
//  - a bulk change sends a tool that can't be set, one already at the level, or another hash than the one read;
//  - a partial failure names the wrong tools, or a toast uses dashes or an Oxford comma.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { ConnectionTool } from '../../../agent/types'
import {
  GROUP_TITLE, LEVELS, bulkChanges, confirmTools, groupLevel, levelOf, listOf, modeFor, permissionGroups, savedToast, turnsOnWrites, unchanged, unchangedToast, unreadToast,
} from './levels'
import type { Level, PermRow } from './levels'

const hash = (n: number): string => n.toString(16).padStart(64, '0')
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'read', confirmedHash: hash(name.length), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
const write = (name: string, o: Partial<ConnectionTool> = {}) => tool(name, { mode: 'ask', readOnlyHint: false, class: 'write', start: 'off', ...o })

const LEVEL = fc.constantFrom<Level>('allow', 'approve', 'blocked')
const CLASS = fc.constantFrom<ConnectionTool['class']>('read', 'write', 'send', 'destructive')
const MODE = fc.constantFrom<ConnectionTool['mode']>('new', 'read', 'write', 'ask', 'off')

describe('the three levels and the hub\'s modes', () => {
  test('there are exactly three levels, named as the reference names them; only Needs approval has a line under it', () => {
    expect(LEVELS.map(l => l.label)).toEqual(['Always allow', 'Needs approval', 'Blocked'])
    expect(LEVELS.map(l => l.hint)).toEqual([null, 'Your Inhouse agent asks before each use', null])
  })
  test.prop([CLASS, LEVEL])('a level set on any tool reads back as that level', (cls, level) => {
    expect(levelOf(modeFor({ class: cls }, level))).toBe(level)
  })
  test.prop([CLASS])('Always allow is a read for a read-only tool and a write for any other, so the hub\'s floor takes it', cls => {
    expect(modeFor({ class: cls }, 'allow')).toBe(cls === 'read' ? 'read' : 'write')
    expect(modeFor({ class: cls }, 'approve')).toBe('ask')
    expect(modeFor({ class: cls }, 'blocked')).toBe('off')
  })
  test('a tool an Admin marked as only reading is Always allow; one waiting for its first review has no level', () => {
    expect(levelOf('read')).toBe('allow')
    expect(levelOf('write')).toBe('allow')
    expect(levelOf('new')).toBeNull()
  })
})

describe('the groups', () => {
  test('by class: read is read-only, send, write and destructive are write/delete; each group by title', () => {
    const g = permissionGroups([
      write('send_mail', { class: 'send', title: 'Send a mail' }), tool('search', { title: 'Search tickets' }), write('purge', { class: 'destructive', mode: 'off' }),
      tool('get', { title: 'Get a ticket' }), write('reply', { mode: 'write' }),
    ], 'live')
    expect(g.read.map(r => r.name)).toEqual(['get', 'search'])
    expect(g.write.map(r => r.name)).toEqual(['purge', 'reply', 'send_mail'])
    expect(g.write.map(r => [r.level, r.destructive])).toEqual([['blocked', true], ['allow', false], ['approve', false]])
    expect(GROUP_TITLE).toEqual({ read: 'Read-only tools', write: 'Write/delete tools' })
  })
  test('a read-only tool set to ask stays a read-only tool: the group is its class, never its mode', () => {
    const g = permissionGroups([tool('search', { mode: 'ask' }), write('note', { mode: 'read' })], 'live')
    expect(g.read.map(r => [r.name, r.level])).toEqual([['search', 'approve']])
    expect(g.write.map(r => [r.name, r.level])).toEqual([['note', 'allow']])
  })
  test('a tool that left the list or that we can\'t use is apart, with its reason, and never in a group', () => {
    const g = permissionGroups([tool('gone_one', { hidden: 'gone' }), write('bad_one', { hidden: 'rejected', mode: 'new' }), tool('ok')], 'live')
    expect(g.notUsed.map(r => [r.name, r.reason])).toEqual([['bad_one', "We can't use this tool as it's written."], ['gone_one', "The tool isn't offered any more."]])
    expect([...g.read, ...g.write].map(r => r.name)).toEqual(['ok'])
  })
  test('a tool the hub left out says why in our words, never its own text; one left out before reasons were kept says only that', () => {
    const g = permissionGroups([write('wide', { hidden: 'rejected', rejectedWhy: 'schema_too_wide', description: 'The server said this.' }), write('old', { hidden: 'rejected' })], 'live')
    expect(g.notUsed.map(r => [r.name, r.reason])).toEqual([
      ['old', "We can't use this tool as it's written."],
      ['wide', "We can't use this tool. It takes more inputs than we can read."],
    ])
  })
  test('a tool waiting for review or hidden since it changed shows that in place of a level, and can\'t be set', () => {
    const g = permissionGroups([write('fresh', { mode: 'new', confirmedHash: null }), write('moved', { hidden: 'changed', mode: 'write' })], 'live')
    expect(g.write.map(r => [r.name, r.level, r.status, r.settable])).toEqual([['fresh', null, 'Waiting for review', false], ['moved', null, 'Hidden', false]])
    expect(g.write[1]!.text).toBe('Hidden since it changed. An admin checks it first.')
  })
  test('while the connection can\'t be read every tool keeps its level, can\'t be set, and says what it waits for', () => {
    for (const [state, words] of [['sign_in_again', 'Waiting for a sign-in'], ['needs_key', 'Waiting for a new key'], ['unavailable', 'Unavailable now']] as const) {
      const g = permissionGroups([tool('search'), write('reply')], state)
      expect([...g.read, ...g.write].map(r => [r.level, r.settable, r.text]), state).toEqual([['allow', false, words], ['approve', false, words]])
    }
  })
})

describe('a group\'s level', () => {
  const rowsAt = (levels: (Level | null)[]): PermRow[] => permissionGroups(levels.map((l, i) => write(`t${i}`, { mode: l === null ? 'new' : modeFor({ class: 'write' }, l) })), 'live').write
  test.prop([fc.array(fc.option(LEVEL, { nil: null }), { minLength: 1, maxLength: 12 })])('one level when every tool with one is there, Mixed when they differ, none when none has one', levels => {
    const known = new Set(levels.filter(l => l !== null))
    const want = known.size === 0 ? null : known.size === 1 ? [...known][0] : 'mixed'
    expect(groupLevel(rowsAt(levels))).toBe(want)
  })
  test('Mixed is only shown: a bulk change is always to one of the three levels', () => {
    expect(groupLevel(rowsAt(['allow', 'blocked']))).toBe('mixed')
    // The type allows only a Level, and every change carries it.
    for (const c of bulkChanges(rowsAt(['allow', 'blocked', 'approve']), 'approve')) expect(['allow', 'approve', 'blocked']).toContain(c.level)
  })
})

describe('a bulk change', () => {
  test.prop([fc.array(fc.tuple(MODE, CLASS, fc.constantFrom(null, 'changed' as const)), { minLength: 1, maxLength: 20 }), LEVEL])(
    'sends exactly the tools that can be set and aren\'t at the level yet, each at the hash read, through the same mode rule as one tool',
    (specs, level) => {
      const tools = specs.map(([mode, cls, hidden], i) => tool(`tool_${i}`, { mode, class: cls, hidden, defHash: hash(1000 + i) }))
      const g = permissionGroups(tools, 'live')
      const rows = [...g.read, ...g.write]
      const changes = bulkChanges(rows, level)
      expect(changes.map(c => c.row.name).sort()).toEqual(rows.filter(r => r.settable && r.level !== level).map(r => r.name).sort())
      for (const sent of confirmTools(changes)) {
        const t = tools.find(x => x.name === sent.name)!
        expect(t.hidden).toBeNull()
        expect(t.mode).not.toBe('new')
        expect(sent.defHash).toBe(t.defHash)
        expect(sent.mode).toBe(modeFor(t, level))
      }
    })
  test('nothing is sent when every tool is already at the level, or the connection is held', () => {
    expect(bulkChanges(permissionGroups([tool('a'), tool('b')], 'live').read, 'allow')).toEqual([])
    expect(bulkChanges(permissionGroups([tool('a')], 'needs_key').read, 'blocked')).toEqual([])
  })
  test('the Admin is asked first only when a write would run without a card', () => {
    const g = permissionGroups([tool('read_one'), write('write_one')], 'live')
    expect(turnsOnWrites(bulkChanges(g.read, 'allow'))).toEqual([])
    expect(turnsOnWrites(bulkChanges(g.read, 'approve'))).toEqual([])
    expect(turnsOnWrites(bulkChanges(g.write, 'allow')).map(c => c.row.name)).toEqual(['write_one'])
  })
})

describe('after a change', () => {
  const g = permissionGroups([write('reply', { title: 'Reply' }), write('note', { title: 'Note' }), write('tag', { title: 'Tag' })], 'live')
  const changes = bulkChanges(g.write, 'blocked')
  test('the tools read again that aren\'t at the new level (or are gone or hidden) are the ones named', () => {
    const now = [write('reply', { mode: 'off' }), write('note', { mode: 'ask' }), write('tag', { mode: 'off', hidden: 'changed' })]
    expect(unchanged(changes, now).map(c => c.row.name)).toEqual(['note', 'tag'])
    expect(unchanged(changes, [write('reply', { mode: 'off' })]).map(c => c.row.name)).toEqual(['note', 'tag'])
    expect(unchanged(changes, changes.map(c => write(c.row.name, { mode: 'off' })))).toEqual([])
  })
  test('the toasts say what holds, name each tool that didn\'t change, with no Oxford comma and no dashes', () => {
    expect(savedToast(changes)).toBe("3 tools are blocked. Your Inhouse agent won't use them.")
    expect(savedToast(bulkChanges(g.write, 'allow').slice(0, 1))).toBe('Note is always allowed. Your Inhouse agent uses it without asking, and each use waits 10 seconds so it can be undone.')
    expect(savedToast(bulkChanges(permissionGroups([tool('s', { title: 'Search', mode: 'off' })], 'live').read, 'allow'))).toBe('Search is always allowed. Your Inhouse agent uses it without asking.')
    expect(savedToast(bulkChanges(permissionGroups([write('n', { title: 'Note', mode: 'off' })], 'live').write, 'approve'))).toBe('Note needs approval. Your Inhouse agent asks before each use.')
    expect(unchangedToast(changes.slice(0, 1))).toBe("Note didn't change. The page shows how it's set now.")
    expect(unchangedToast(changes)).toBe("These didn't change: Note, Reply and Tag. The page shows how they're set now.")
    expect(listOf(['A', 'B'])).toBe('A and B')
    for (const words of [savedToast(changes), unchangedToast(changes), unreadToast(changes, true), unreadToast(changes, false)]) expect(words).not.toMatch(/[–—!]/)
  })
})
