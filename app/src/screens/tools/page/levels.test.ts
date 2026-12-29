// The Permissions tab's rules. Ways they could break, written first:
//  - a level maps to a mode the hub refuses (Always allow on a read-only tool as `write`, or on a write as `read`), or a
//    stored mode reads back as another level than the one set;
//  - a tool lands in the wrong group (a send or destructive tool under read-only), a tool the agent can't use gets a
//    level, or a tool waiting for review, hidden since it changed or held while the login is lost can be set;
//  - a group with tools at different levels shows one of them instead of Mixed, or Mixed is ever a level that's sent;
//  - a bulk change sends a tool that can't be set, one already at the level, or another hash than the one read;
//  - a partial failure names the wrong tools, or a toast uses dashes or an Oxford comma;
//  - a group hides a single row behind Show all, or shows fewer than SHOWN while folded;
//  - on connect, Confirm sends something other than the rows show: a pick made on another definition counts, a tool
//    left at its start is sent at another mode than the hub's own start, or nothing picked sends modes not the defaults;
//  - after connect, a review turns a write On or a blocked tool back on by itself, drops a kept confirm's mode (a tool an
//    older rule stored `changed` with the same text), sends the defaults the hub refuses then, sends a tool the hub left
//    out, or says a tool changed when only the sign-in did.
//  - a search misses a tool whose title or shown description holds the words (case, markdown), finds one that doesn't,
//    reorders the rows, or a group's menu while searching sets a tool that isn't a match.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { ConnectionTool } from '../../../agent/types'
import {
  GROUP_TITLE, SHOWN, bulkChanges, canLines, folds, confirmTools, reviewConfirm, reviewGroups, groupLevel, levelOf, listOf,
  matching, matchesSearch, modeFor, permissionGroups, savedToast, searchScope, searchWords, shownRows, offersReview,
  blocksWrites, turnsOnWrites, unchanged, unchangedToast, undoOf, unreadToast, withLevels, withPicks,
} from './levels'
import type { Level, PermRow, Picks } from './levels'

const hash = (n: number): string => n.toString(16).padStart(64, '0')
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'read', confirmedHash: hash(name.length), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
const write = (name: string, o: Partial<ConnectionTool> = {}) => tool(name, { mode: 'ask', readOnlyHint: false, class: 'write', start: 'off', ...o })

const LEVEL = fc.constantFrom<Level>('allow', 'approve', 'blocked')
const CLASS = fc.constantFrom<ConnectionTool['class']>('read', 'write', 'send', 'destructive')
const MODE = fc.constantFrom<ConnectionTool['mode']>('new', 'read', 'write', 'ask', 'off')

describe('the three levels and the hub\'s modes', () => {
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
  test('by class: read is read-only, send, write and destructive are write/delete; each group in the server\'s own order', () => {
    const g = permissionGroups([
      write('send_mail', { class: 'send', title: 'Send a mail' }), tool('search', { title: 'Search tickets' }), write('purge', { class: 'destructive', mode: 'off' }),
      tool('get', { title: 'Get a ticket' }), write('reply', { mode: 'write' }),
    ], 'live')
    expect(g.read.map(r => r.name)).toEqual(['search', 'get'])
    expect(g.write.map(r => r.name)).toEqual(['send_mail', 'purge', 'reply'])
    expect(g.write.map(r => [r.level, r.destructive])).toEqual([['approve', false], ['blocked', true], ['allow', false]])
    expect(GROUP_TITLE).toEqual({ read: 'Reads', write: 'Changes' })
  })
  test('a read-only tool set to ask stays a read-only tool: the group is its class, never its mode', () => {
    const g = permissionGroups([tool('search', { mode: 'ask' }), write('note', { mode: 'read' })], 'live')
    expect(g.read.map(r => [r.name, r.level])).toEqual([['search', 'approve']])
    expect(g.write.map(r => [r.name, r.level])).toEqual([['note', 'allow']])
  })
  test('a tool that left the list or that we can\'t use is apart, with its reason, and never in a group', () => {
    const g = permissionGroups([tool('gone_one', { hidden: 'gone' }), write('bad_one', { hidden: 'rejected', mode: 'new' }), tool('ok')], 'live')
    expect(g.notUsed.map(r => [r.name, r.reason])).toEqual([['gone_one', "Inhouse can't use it. It isn't offered any more."], ['bad_one', "Inhouse can't use it as it's written."]])
    expect([...g.read, ...g.write].map(r => r.name)).toEqual(['ok'])
  })
  test('a tool the hub left out says why in our words, never its own text; one left out before reasons were kept says only that', () => {
    const g = permissionGroups([write('wide', { hidden: 'rejected', rejectedWhy: 'schema_too_wide', description: 'The server said this.' }), write('old', { hidden: 'rejected' })], 'live')
    expect(g.notUsed.map(r => [r.name, r.reason])).toEqual([
      ['wide', "Inhouse can't use it. It takes more inputs than we can read."],
      ['old', "Inhouse can't use it as it's written."],
    ])
  })
  test('a tool waiting for review or hidden since it changed shows that in place of a level, and can\'t be set', () => {
    const g = permissionGroups([write('fresh', { mode: 'new', confirmedHash: null }), write('moved', { hidden: 'changed', mode: 'write' })], 'live')
    expect(g.write.map(r => [r.name, r.level, r.status, r.settable])).toEqual([['fresh', null, 'New', false], ['moved', null, 'Changed', false]])
    // Its line still says what it does: the tag, and the page's notice, say it changed.
    expect(g.write[1]!.text).toBe('Does moved.')
  })
  test('an action the server added keeps its level and its switch, and says it is new', () => {
    const g = permissionGroups([write('note', { added: true }), write('reply')], 'live')
    expect(g.write.map(r => [r.name, r.added, r.level, r.status, r.settable])).toEqual([['note', true, 'approve', null, true], ['reply', false, 'approve', null, true]])
  })
  test('only an Admin is offered the review, on an action waiting for its first one or for another look', () => {
    const g = permissionGroups([write('fresh', { mode: 'new', confirmedHash: null }), write('moved', { hidden: 'changed', mode: 'write' }), write('set', { mode: 'ask' })], 'live')
    const byName = Object.fromEntries(g.write.map(r => [r.name, r]))
    expect([byName.fresh!, byName.moved!, byName.set!].map(r => offersReview(r, true))).toEqual([true, true, false])
    expect([byName.fresh!, byName.moved!].map(r => offersReview(r, false))).toEqual([false, false])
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
  test('blocking asks too, but only for a change: a read has nothing waiting for approval', () => {
    const g = permissionGroups([tool('read_one'), write('write_one')], 'live')
    expect(blocksWrites(bulkChanges([...g.read, ...g.write], 'blocked')).map(c => c.row.name)).toEqual(['write_one'])
    expect(blocksWrites(bulkChanges(g.read, 'approve'))).toEqual([])
  })
})

describe('after a change', () => {
  test.prop([fc.array(fc.tuple(MODE, CLASS), { minLength: 1, maxLength: 12 }), LEVEL])('an undo puts back the exact mode each tool was read at, never another one at its level', (specs, level) => {
    const read = specs.map(([mode, cls], i) => tool(`tool_${i}`, { mode, class: cls }))
    const groups = permissionGroups(read, 'live')
    const made = bulkChanges([...groups.read, ...groups.write], level)
    expect(withLevels(withLevels(read, made), undoOf(made))).toEqual(read)
  })
  const g = permissionGroups([write('reply', { title: 'Reply' }), write('note', { title: 'Note' }), write('tag', { title: 'Tag' })], 'live')
  const changes = bulkChanges(g.write, 'blocked')
  test('the tools read again that aren\'t at the new level (or are gone or hidden) are the ones named', () => {
    const now = [write('reply', { mode: 'off' }), write('note', { mode: 'ask' }), write('tag', { mode: 'off', hidden: 'changed' })]
    expect(unchanged(changes, now).map(c => c.row.name)).toEqual(['note', 'tag'])
    expect(unchanged(changes, [write('reply', { mode: 'off' })]).map(c => c.row.name)).toEqual(['note', 'tag'])
    expect(unchanged(changes, changes.map(c => write(c.row.name, { mode: 'off' })))).toEqual([])
  })
  test('the toasts say what holds, name each tool that didn\'t change, with no Oxford comma and no dashes', () => {
    expect(savedToast(changes)).toBe('3 actions are blocked.')
    expect(savedToast(bulkChanges(g.write, 'allow').slice(0, 1))).toBe('Reply is always allowed.')
    expect(savedToast(bulkChanges(permissionGroups([tool('s', { title: 'Search', mode: 'off' })], 'live').read, 'allow'))).toBe('Search is always allowed.')
    expect(savedToast(bulkChanges(permissionGroups([write('n', { title: 'Note', mode: 'off' })], 'live').write, 'approve'))).toBe('Note asks first.')
    // Undoing a change to a group that was Mixed puts each back at its own level, so no one level names them all.
    expect(savedToast([{ ...changes[0]!, level: 'allow' }, changes[1]!])).toBe('2 actions are back to what they were.')
    expect(unchangedToast(changes.slice(0, 1))).toBe("Reply didn't change. The page shows how it's set now.")
    expect(unchangedToast(changes)).toBe("These didn't change: Reply, Note and Tag. The page shows how they're set now.")
    expect(listOf(['A', 'B'])).toBe('A and B')
    for (const words of [savedToast(changes), unchangedToast(changes), unreadToast(changes, true), unreadToast(changes, false)]) expect(words).not.toMatch(/[–—!]/)
  })
})

describe('a long group shows its first rows', () => {
  test('past SHOWN + 1 rows it shows the first SHOWN, else all; opened, all', () => {
    for (const n of [0, SHOWN, SHOWN + 1, SHOWN + 2, 40]) {
      const rows = Array.from({ length: n }, (_, i) => ({ i, note: null }))
      expect(shownRows(rows, true)).toEqual(rows)
      expect(shownRows(rows, false)).toEqual(n > SHOWN + 1 ? rows.slice(0, SHOWN) : rows)
    }
  })
  test.prop([fc.array(fc.boolean(), { maxLength: 40 })])('a row with a note is never folded away: noted rows come first and all show, then the rest fold as before', noted => {
    const rows = noted.map((n, i) => ({ i, note: n ? 'changed' : null }))
    const withNote = rows.filter(r => r.note !== null)
    const rest = rows.filter(r => r.note === null)
    expect(shownRows(rows, true)).toEqual([...withNote, ...rest])
    const shown = shownRows(rows, false)
    expect(shown.slice(0, withNote.length)).toEqual(withNote)
    const kept = Math.max(SHOWN, withNote.length)
    expect(shown).toEqual(rows.length > kept + 1 ? [...withNote, ...rest].slice(0, kept) : [...withNote, ...rest])
    expect(folds(rows)).toBe(shown.length < rows.length)
  })
})

describe('levels on connect', () => {
  // Before connect: nothing confirmed, each tool at its start.
  const fresh = (name: string, o: Partial<ConnectionTool> = {}) => tool(name, { mode: 'new', confirmedHash: null, ...o })
  const TOOLS = [
    fresh('read_a'), fresh('read_b'),
    fresh('send_c', { class: 'send', readOnlyHint: false, start: 'ask' }), fresh('drop_d', { class: 'destructive', readOnlyHint: false, start: 'off' }),
    fresh('write_e', { class: 'write', readOnlyHint: false, start: 'ask' }), fresh('gone_f', { hidden: 'rejected', start: null }),
  ]
  test('the rows are the tab\'s groups at each start; nothing picked sends the hub\'s defaults', () => {
    const g = reviewGroups(TOOLS, {})
    expect(g.read.map(r => [r.name, r.level, r.settable])).toEqual([['read_a', 'allow', true], ['read_b', 'allow', true]])
    expect(g.write.map(r => [r.name, r.level])).toEqual([['send_c', 'approve'], ['drop_d', 'blocked'], ['write_e', 'approve']])
    expect(reviewConfirm(TOOLS, {})).toEqual({ defaults: ['read_a', 'read_b', 'send_c', 'drop_d', 'write_e'].map(n => ({ name: n, defHash: hash(n.length) })) })
  })
  test('the write group set to Always allow sends every write as `write` and keeps each read at its own start', () => {
    const g = reviewGroups(TOOLS, {})
    const picks = withPicks({}, bulkChanges(g.write, 'allow'))
    expect(reviewGroups(TOOLS, picks).write.map(r => r.level)).toEqual(['allow', 'allow', 'allow'])
    expect(groupLevel(reviewGroups(TOOLS, picks).write)).toBe('allow')
    expect(reviewConfirm(TOOLS, picks)).toEqual({ tools: [
      { name: 'read_a', defHash: hash(6), mode: 'read' }, { name: 'read_b', defHash: hash(6), mode: 'read' },
      { name: 'send_c', defHash: hash(6), mode: 'write' }, { name: 'drop_d', defHash: hash(6), mode: 'write' }, { name: 'write_e', defHash: hash(7), mode: 'write' },
    ] })
  })
  test('a pick back to its start counts as no pick, and one made on another definition counts for nothing', () => {
    const row = reviewGroups(TOOLS, {}).write.find(r => r.name === 'send_c')!
    expect(reviewConfirm(TOOLS, withPicks(withPicks({}, [{ row, level: 'blocked' }]), [{ row, level: 'approve' }]))).toHaveProperty('defaults')
    const stale: Picks = { send_c: { defHash: hash(99), level: 'allow', mode: 'write' } }
    expect(reviewGroups(TOOLS, stale).write.find(r => r.name === 'send_c')!.level).toBe('approve')
    expect(reviewConfirm(TOOLS, stale)).toHaveProperty('defaults')
  })
  test.prop([fc.array(fc.tuple(fc.constantFrom('read_a', 'read_b', 'send_c', 'drop_d', 'write_e'), LEVEL), { maxLength: 8 })])(
    'whatever is picked, Confirm sends exactly the level each row shows, at the hash it shows, every start tool once', changes => {
      let picks: Picks = {}
      for (const [name, level] of changes) {
        const g = reviewGroups(TOOLS, picks)
        picks = withPicks(picks, [{ row: [...g.read, ...g.write].find(r => r.name === name)!, level }])
      }
      const rows = (({ read, write }) => [...read, ...write])(reviewGroups(TOOLS, picks))
      const sent = reviewConfirm(TOOLS, picks)
      const modes = 'defaults' in sent ? sent.defaults.map(d => ({ ...d, mode: TOOLS.find(t => t.name === d.name)!.start! })) : sent.tools
      expect(modes.map(m => m.name).sort()).toEqual(rows.map(r => r.name).sort())
      for (const m of modes) {
        const r = rows.find(x => x.name === m.name)!
        expect(levelOf(m.mode)).toBe(r.level)
        expect(m.defHash).toBe(r.tool.defHash)
      }
    },
  )
})

describe('the review after connect (a tool added or changed, or a sign-in again)', () => {
  const CHANGED = "This action's description or inputs changed since you last confirmed it. Read it again."
  const ADDED = 'The server added this action since you last confirmed. It waits for your approval each time.'
  const TOOLS = [
    tool('get_ticket'), // a read confirmed at this definition
    write('send_reply', { mode: 'write', confirmedHash: hash(10), defHash: hash(10) }), // On at this definition
    write('drop_all', { mode: 'off', class: 'destructive' }), // Blocked
    write('close_ticket', { mode: 'write', confirmedHash: hash(1), defHash: hash(12), hidden: 'changed', start: null }), // its text changed
    write('add_note', { mode: 'write', hidden: 'changed', start: null }), // stored `changed` by an older rule: same text, its confirm kept
    tool('list_tags', { mode: 'read', hidden: 'changed', start: null }), // the same for a read, which stays a read
    write('tag_ticket', { added: true }), // the server added it
    tool('gone_one', { hidden: 'gone', start: null }), tool('bad_one', { hidden: 'rejected', start: null }),
  ]
  const rows = (picks: Picks = {}) => (({ read, write: w }) => [...read, ...w])(reviewGroups(TOOLS, picks))
  test('a tool confirmed at this definition keeps its mode, a kept confirm stored `changed` too; a changed text or an added tool needs approval, so no write turns On by itself', () => {
    expect(rows().map(r => [r.name, r.level, r.settable])).toEqual([
      ['get_ticket', 'allow', true], ['list_tags', 'allow', true],
      ['send_reply', 'allow', true], ['drop_all', 'blocked', true], ['close_ticket', 'approve', true], ['add_note', 'allow', true], ['tag_ticket', 'approve', true],
    ])
    expect(reviewConfirm(TOOLS, {})).toEqual({ tools: [
      { name: 'get_ticket', defHash: hash(10), mode: 'read' }, { name: 'send_reply', defHash: hash(10), mode: 'write' }, { name: 'drop_all', defHash: hash(8), mode: 'off' },
      { name: 'close_ticket', defHash: hash(12), mode: 'ask' }, { name: 'add_note', defHash: hash(8), mode: 'write' }, { name: 'list_tags', defHash: hash(9), mode: 'read' },
      { name: 'tag_ticket', defHash: hash(10), mode: 'ask' },
    ] })
  })
  test('a row says why it is back: an added tool, or a changed text; a binding change alone (same text) says nothing', () => {
    expect(rows().filter(r => r.note !== null).map(r => [r.name, r.note])).toEqual([['close_ticket', CHANGED], ['tag_ticket', ADDED]])
  })
  test('a Blocked tool whose text changed stays Blocked: its row reads Blocked and Confirm sends it `off` at its new hash', () => {
    const blocked = [write('purge_all', { mode: 'off', class: 'destructive', confirmedHash: hash(1), defHash: hash(9), hidden: 'changed', start: null })]
    expect(reviewGroups(blocked, {}).write.map(r => [r.name, r.level, r.note])).toEqual([['purge_all', 'blocked', CHANGED]])
    expect(reviewConfirm(blocked, {})).toEqual({ tools: [{ name: 'purge_all', defHash: hash(9), mode: 'off' }] })
  })
  test('the write group set to Always allow sends every listed write as `write`, the changed and the added ones too, and leaves the reads alone', () => {
    const picks = withPicks({}, bulkChanges(reviewGroups(TOOLS, {}).write, 'allow'))
    const sent = reviewConfirm(TOOLS, picks)
    expect('tools' in sent && sent.tools.map(t => [t.name, t.mode])).toEqual([
      ['get_ticket', 'read'], ['send_reply', 'write'], ['drop_all', 'write'], ['close_ticket', 'write'], ['add_note', 'write'], ['list_tags', 'read'], ['tag_ticket', 'write'],
    ])
  })
  test.prop([fc.array(fc.tuple(fc.integer({ min: 0, max: 6 }), LEVEL), { maxLength: 10 })])(
    'whatever is picked, Confirm names each listed tool once at the level its row shows and the hash it shows, never the defaults, never one the hub left out', changes => {
      let picks: Picks = {}
      for (const [i, level] of changes) picks = withPicks(picks, [{ row: rows(picks)[i]!, level }])
      const sent = reviewConfirm(TOOLS, picks)
      if (!('tools' in sent)) throw new Error('after connect the review never sends the defaults')
      const shown = rows(picks)
      expect(sent.tools.map(t => t.name).sort()).toEqual(shown.map(r => r.name).sort())
      for (const t of sent.tools) {
        const r = shown.find(x => x.name === t.name)!
        expect(levelOf(t.mode)).toBe(r.level)
        expect(t.defHash).toBe(r.tool.defHash)
        expect(t.mode === 'read' ? r.tool.class : 'read').toBe('read')
      }
    },
  )
})

describe('searching the tools', () => {
  const rows = permissionGroups([
    tool('get_campaigns', { description: 'Lists your **email** and SMS campaigns.' }),
    tool('get_coupons', { title: 'Coupons', description: 'Lists your coupons.' }),
    write('send_campaign', { description: 'Sends a campaign now.' }),
    write('delete_profile', { description: '' }),
  ], 'live')
  const all = [...rows.read, ...rows.write]
  const names = (rs: readonly PermRow[]) => rs.map(r => r.name)

  test('the words are the typed ones in lower case; spaces alone are no search', () => {
    expect(searchWords('  Send  CAMPAIGN ')).toEqual(['send', 'campaign'])
    expect(searchWords('   ')).toEqual([])
    expect(matching(all, [])).toBe(all)
  })
  test('a tool matches when every word is in its title or its description as the row shows it, case ignored', () => {
    expect(names(matching(all, searchWords('Campaign')))).toEqual(['get_campaigns', 'send_campaign'])
    expect(names(matching(all, searchWords('coupons')))).toEqual(['get_coupons'])
    // The description as shown: the markdown marks are gone, so "email and" reads as typed.
    expect(names(matching(all, searchWords('email and sms')))).toEqual(['get_campaigns'])
    expect(names(matching(all, searchWords('send campaign')))).toEqual(['send_campaign'])
    expect(names(matching(all, searchWords('delete')))).toEqual(['delete_profile'])
    expect(names(matching(all, searchWords('campagin')))).toEqual([])
  })
  test.prop([fc.array(fc.constantFrom('campaign', 'list', 'send', 'zzz', 'COUPONS', 'e'), { maxLength: 3 })])('the matches are exactly the rows that match, in the rows\' own order', ws => {
    const words = searchWords(ws.join(' '))
    const got = matching(all, words)
    expect(got).toEqual(all.filter(r => matchesSearch(r, words)))
    expect(got.every(r => words.every(w => `${r.title} ${r.tool.description.replace(/\*/g, '')}`.toLowerCase().includes(w)))).toBe(true)
  })
  test('a group\'s menu while searching sets its matches only: the bulk change never reaches another row', () => {
    const found = matching(rows.write, searchWords('campaign'))
    expect(bulkChanges(found, 'blocked').map(c => c.row.name)).toEqual(['send_campaign'])
  })
  test('the menu says what it sets and that the rest stay, in plain words', () => {
    expect(searchScope('write', 9, 208)).toBe('Sets the 9 matching changes only. The other 199 stay as they are.')
    expect(searchScope('read', 1, 2)).toBe('Sets the one matching read only. The other one stays as it is.')
    expect(searchScope('read', 5, 5)).toBe('Sets the 5 matching reads only.')
  })
})

describe('the rows while a save is on its way', () => {
  test('each changed tool takes its new level, and every other tool and field stays as read', () => {
    const read = [tool('s', { title: 'Search' }), write('n', { title: 'Note', mode: 'ask' }), write('d', { title: 'Delete', mode: 'off' })]
    const g = permissionGroups(read, 'live')
    const after = withLevels(read, [...bulkChanges(g.write, 'allow'), ...bulkChanges(g.read, 'blocked')])
    expect(after.map(t => [t.name, t.mode])).toEqual([['s', 'off'], ['n', 'write'], ['d', 'write']])
    expect(after.map(t => ({ ...t, mode: null }))).toEqual(read.map(t => ({ ...t, mode: null })))
    expect(withLevels(read, [])).toEqual(read)
    // What the rows show is what the confirm sends.
    const changes = bulkChanges(g.write, 'approve')
    expect(unchanged(changes, withLevels(read, changes))).toEqual([])
  })
})

describe('what Inhouse can do here', () => {
  const at = (n: number, level: Level | null, title = 'Read') => Array.from({ length: n }, (_, i) => ({ title: `${title} item ${i}`, level }))
  const said = (lines: ReturnType<typeof canLines>) => lines.map(l => [l.title, l.text, l.count])
  test('each level that holds an action has its line, in the order Always allow, Ask first, Block; an action with no level is on none', () => {
    const rows = [{ title: 'Close a ticket', level: 'approve' as const }, { title: 'Read tickets', level: 'allow' as const }, { title: 'Delete a ticket', level: 'blocked' as const }, { title: 'Tag a ticket', level: null }]
    expect(said(canLines(rows, true, 'Larkdesk'))).toEqual([['On its own', 'Read tickets', 1], ['Asks first', 'Close a ticket', 1], ['Never', 'Delete a ticket', 1]])
    expect(canLines([{ title: 'Tag a ticket', level: null }], true, 'Larkdesk')).toEqual([])
  })
  test('six are named; past that, five and how many more, so the count and the words add up', () => {
    expect(canLines(at(6, 'allow'), true, 'X')[0]!.text).toBe('Read item 0, read item 1, read item 2, read item 3, read item 4, read item 5')
    expect(canLines(at(12, 'allow'), true, 'X')[0]).toMatchObject({ text: 'Read item 0, read item 1, read item 2, read item 3, read item 4 and 7 more', count: 12 })
  })
  test('a name inside the sentence keeps its capital; a connector with only reads says it changes nothing', () => {
    const rows = [{ title: 'Read lists', level: 'allow' as const }, { title: 'SMS sends', level: 'allow' as const }, { title: 'Tidewell search', level: 'allow' as const }]
    expect(said(canLines(rows, false, 'Tidewell'))).toEqual([['On its own', 'Read lists, SMS sends, Tidewell search', 3], ["Can't change anything", 'Tidewell is read only for your agent', null]])
  })
})
