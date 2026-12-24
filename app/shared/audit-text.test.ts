// What a line says (shared/audit-text.ts). Ways it can fail, written down first:
//  1. an action has no text (a new action added without one) or empty text;
//  2. a redacted setting's text shows something of its value;
//  3. a member named by id shows the id, or nothing, when the name is unknown (it must read "Former member");
//  4. an approver's member id shows as the id instead of the member's name.
import { describe, expect, it } from 'vitest'
import { AuditActionSchema, parseStoredAuditArgs } from './contract/audit.ts'
import type { AuditArgs } from './contract/audit.ts'
import { auditText, toolChangesText } from './audit-text.ts'

const sample: Record<AuditArgs['action'], AuditArgs> = {
  'member.invited': { action: 'member.invited', memberId: 'm_a', role: 'admin' },
  'member.reinvited': { action: 'member.reinvited', memberId: 'm_a', role: 'member' },
  'member.bound': { action: 'member.bound', memberId: 'm_a', replaces: 'm_b' },
  'member.restored': { action: 'member.restored', memberId: 'm_a' },
  'member.role_changed': { action: 'member.role_changed', memberId: 'm_a', from: 'member', to: 'admin' },
  'member.removed': { action: 'member.removed', memberId: 'm_a' },
  'setting.changed': { action: 'setting.changed', scope: 'brand', key: 'g:tz', value: 'Europe/Paris' },
  'photo.changed': { action: 'photo.changed', type: 'image/png', size: 10 },
  'photo.removed': { action: 'photo.removed' },
  'agent.paused': { action: 'agent.paused' },
  'agent.resumed': { action: 'agent.resumed' },
  'memory.forgotten': { action: 'memory.forgotten', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' },
  'memory.restored': { action: 'memory.restored', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' },
  'ops_task_revive': { action: 'ops_task_revive', kind: 'deferred-hook', id: 'deferred-hook:q_AAAAAAAAAAAAAAAAAAAAAA', result: 'revived', by: 'release' },
  'routine.created': { action: 'routine.created', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA', need: 1 },
  'routine.updated': { action: 'routine.updated', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA', changed: ['schedule'] },
  'routine.enabled': { action: 'routine.enabled', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA', on: true },
  'routine.deleted': { action: 'routine.deleted', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA' },
  'routine.restored': { action: 'routine.restored', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA' },
  'routine.run_now': { action: 'routine.run_now', routineId: 'rt_AAAAAAAAAAAAAAAAAAAAAA', slotKey: 'now|rt_AAAAAAAAAAAAAAAAAAAAAA|ck_12345678' },
  'library.uploaded': { action: 'library.uploaded', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', contentType: 'application/pdf', bytes: 2048 },
  'library.deleted': { action: 'library.deleted', fileIds: ['f_AAAAAAAAAAAAAAAAAAAAAA'] },
  'library.restored': { action: 'library.restored', fileIds: ['f_AAAAAAAAAAAAAAAAAAAAAA'] },
  'today.set_aside': { action: 'today.set_aside', itemId: 'p_AAAAAAAAAAAAAAAAAAAAAA', reason: 'snoozed' },
  'today.rule_added': { action: 'today.rule_added', ruleId: 'cr_AAAAAAAAAAAAAAAAAAAAAA', kind: 'late-orders' },
  'today.rule_removed': { action: 'today.rule_removed', ruleId: 'cr_AAAAAAAAAAAAAAAAAAAAAA', kind: 'low-stock' },
  'restore.confirmed': { action: 'restore.confirmed', restoreId: '20261122T191611123Z-0a1b2c3d', backupId: '20261121T020000000Z-ffee0011', approvedBy: 'm_a' },
  'privacy.requested': { action: 'privacy.requested', requestId: 'pr_AAAAAAAAAAAAAAAAAAAAAA', topic: 'customers/redact', parsed: true },
  'privacy.closed': { action: 'privacy.closed', requestId: 'pr_AAAAAAAAAAAAAAAAAAAAAA', topic: 'shop/redact', by: 'release' },
  'restore.member_placeholder': { action: 'restore.member_placeholder', memberId: 'm_a', restoreId: '20261122T191611123Z-0a1b2c3d' },
  'tools.connect_start': { action: 'tools.connect_start', accountId: 'slack:workspace' },
  'tools.connect': { action: 'tools.connect', accountId: 'slack:workspace', outcome: 'ok' },
  'tools.pause': { action: 'tools.pause', accountId: 'slack:workspace', paused: true },
  'tools.disconnect': { action: 'tools.disconnect', accountId: 'slack:workspace', revoked: true },
  'notify.send': { action: 'notify.send', source: 'agent', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', kind: 'bell', target: 'm_a', outcome: 'posted', textLength: 12, noticeSha256: 'ab'.repeat(32) },
  'notify.channels': { action: 'notify.channels', added: ['C0TEST0001'], removed: [], alerts: 'C0TEST0001' },
  'slack.settings': { action: 'slack.settings', on: true, added: ['C0TEST0001'], removed: [] },
  'slack.linked': { action: 'slack.linked', slackUserId: 'U0TESTADA1' },
  'slack.unlinked': { action: 'slack.unlinked' },
  'memory.approved': { action: 'memory.approved', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 3 },
  'memory.rejected': { action: 'memory.rejected', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 1 },
  'memory.saved': { action: 'memory.saved', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' },
  'memory.changed': { action: 'memory.changed', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 2 },
  'memory.proposal_ended': { action: 'memory.proposal_ended', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 2 },
  'brand_skill.created': { action: 'brand_skill.created', skillId: 'bs_AAAAAAAAAAAAAAAAAAAAAA' },
  'brand_skill.changed': { action: 'brand_skill.changed', skillId: 'bs_AAAAAAAAAAAAAAAAAAAAAA' },
  'brand_skill.deleted': { action: 'brand_skill.deleted', skillId: 'bs_AAAAAAAAAAAAAAAAAAAAAA' },
  'brand_skill.shared': { action: 'brand_skill.shared', skillId: 'bs_AAAAAAAAAAAAAAAAAAAAAA' },
  'brand_skill.unshared': { action: 'brand_skill.unshared', skillId: 'bs_AAAAAAAAAAAAAAAAAAAAAA' },
  'data.exported': { action: 'data.exported', scope: 'brand', stores: 24, items: 1234 },
  'permission.granted': { action: 'permission.granted', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA', operation: 'slack.channel.post', accountId: 'slack:workspace', scopeKey: 'channelId=C0123ABCD', holder: 'member', perDay: 50, actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA' },
  'permission.revoked': { action: 'permission.revoked', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA', operation: 'shopify.order.tag_add', reason: 'member_removed' },
  'action.requested': { action: 'action.requested', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', operation: 'shopify.order.tag_add', verdict: 'exact', guardrail: 'bulk', origin: 'chat', records: 6, units: 6 },
  'action.answered': { action: 'action.answered', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', choice: 'always', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA' },
  'action.undone': { action: 'action.undone', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', released: true },
  'action.withdrawn': { action: 'action.withdrawn', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', by: 'agent' },
  'action.lapsed': { action: 'action.lapsed', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', reason: 'paused', released: true },
  'action.sent': { action: 'action.sent', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', attempt: 1 },
  'action.failed': { action: 'action.failed', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', attempt: 1, code: 'upstream_rejected', released: true },
  'action.needs_check': { action: 'action.needs_check', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', attempt: 1, why: 'timeout' },
  'action.resolved': { action: 'action.resolved', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', outcome: 'failed', released: true },
  'action.handed_over': { action: 'action.handed_over', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA' },
  'question.asked': { action: 'question.asked', questionId: 'q_AAAAAAAAAAAAAAAAAAAAAA', askedOf: 'owner', options: 3 },
  'question.answered': { action: 'question.answered', questionId: 'q_AAAAAAAAAAAAAAAAAAAAAA' },
  'question.expired': { action: 'question.expired', questionId: 'q_AAAAAAAAAAAAAAAAAAAAAA' },
  'ceiling.changed': { action: 'ceiling.changed', operation: 'shopify.order.tag_add', old: null, new: { enabled: true, perDayMax: 1200, unitsMax: 100, bulkThreshold: 5, batchMax: 500 } },
  'connection.prepared': { action: 'connection.prepared', accountId: 'mcp:helpdesk', transport: 'https', path: 'signin', generation: 1 },
  'connection.changed': { action: 'connection.changed', accountId: 'mcp:helpdesk', changed: ['admin_may_sign_in'] },
  'connection.trusted': { action: 'connection.trusted', accountId: 'mcp:helpdesk', trusted: true, policyRev: 4 },
  'connection.credential': { action: 'connection.credential', accountId: 'mcp:helpdesk', kind: 'key', outcome: 'ok' },
  'connection.tools_confirmed': { action: 'connection.tools_confirmed', accountId: 'mcp:helpdesk', generation: 1, policyRev: 3, read: 2, write: 1, off: 0 },
  'connection.tool_changed': { action: 'connection.tool_changed', accountId: 'mcp:helpdesk', tool: 'helpdesk_search', defHash: 'a'.repeat(64), change: 'changed' },
  'connection.tools_updated': { action: 'connection.tools_updated', accountId: 'mcp:helpdesk', count: 3 },
  'connection.removed': { action: 'connection.removed', accountId: 'mcp:helpdesk', revoked: false },
}
const names = (id: string) => ({ m_a: 'Ada Example' } as Record<string, string>)[id] ?? null

describe('auditText', () => {
  it('says something for every action (failure 1)', () => {
    for (const action of AuditActionSchema.options) expect(auditText(sample[action], names).what, action).not.toBe('')
  })
  it('never shows a redacted value (failure 2)', () => {
    const t = auditText({ action: 'setting.changed', scope: 'personal', key: 'g:name', redacted: { len: 9, hash: 'ab'.repeat(16) } }, names)
    expect(t.detail).toBe('Name: changed (not shown)')
    expect(JSON.stringify(t)).not.toContain('ab'.repeat(16))
  })
  it('names members by current name, else "Former member", never by id (failure 3)', () => {
    expect(auditText(sample['member.removed'], names).detail).toBe('Ada Example')
    const t = auditText({ action: 'member.removed', memberId: 'm_gone' }, names)
    expect(t.detail).toBe('Former member')
    expect(JSON.stringify(t)).not.toContain('m_gone')
  })
  it("shows an approver's name, and anyone as it is (failure 4)", () => {
    expect(auditText({ action: 'setting.changed', scope: 'brand', key: 'a:0', value: 'm_a' }, names).detail).toBe('Approver for rule 1: Ada Example')
    expect(auditText({ action: 'setting.changed', scope: 'brand', key: 'a:0', value: 'anyone' }, names).detail).toBe('Approver for rule 1: anyone')
    expect(auditText({ action: 'setting.changed', scope: 'brand', key: 'm:ask', value: null }, names).detail).toBe('Require approval for all team rules: reset')
  })
})

describe('setting names and values under the registry as it is now (fix round 1)', () => {
  it("uses the page's label where the key has one, the raw key otherwise", () => {
    expect(auditText({ action: 'setting.changed', scope: 'brand', key: 'm:ask', value: true }, names).detail).toBe('Require approval for all team rules: on')
    expect(auditText({ action: 'setting.changed', scope: 'technical', key: 'tm:fable:effort', value: 'High' }, names).detail).toBe('Effort for fable: High')
    expect(auditText({ action: 'setting.changed', scope: 'brand', key: 'x:gone', value: null }, names).detail).toBe('x:gone: reset')
  })
  it('shows no value for a key the registry no longer knows or no longer marks audit-safe', () => {
    for (const key of ['x:gone', 'n:channel', 't:signs']) {
      const t = auditText({ action: 'setting.changed', scope: 'personal', key, value: 'Secret Value' }, names)
      expect(t.detail).toMatch(/: changed \(not shown\)$/)
      expect(JSON.stringify(t)).not.toContain('Secret')
    }
  })
})

describe('P3 lines (W1 first PR): pause and resume', () => {
  it('says what a pause and a resume did, with no id in the text', () => {
    expect(auditText({ action: 'agent.paused' }, names)).toEqual({ what: 'paused the agent', detail: '' })
    expect(auditText({ action: 'agent.resumed' }, names)).toEqual({ what: 'resumed the agent', detail: '' })
  })
})

describe('P3 memory lines (W6, item 19)', () => {
  it('says what happened to a team fact', () => {
    expect(auditText({ action: 'memory.forgotten', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' }, names)).toEqual({ what: 'forgot a team memory', detail: '' })
    expect(auditText({ action: 'memory.restored', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' }, names)).toEqual({ what: 'brought back a team memory', detail: 'It waits for an admin’s OK' })
    expect(auditText({ action: 'ops_task_revive', kind: 'deferred-hook', id: 'deferred-hook:q_A', result: 'revived', by: 'release' }, names)).toEqual({ what: 'restarted a stuck background task', detail: 'deferred-hook: restarted (release job)' })
    expect(auditText({ action: 'ops_task_revive', kind: 'routine-end', id: 'x', result: 'not_quarantined', by: 'release' }, names)).toEqual({ what: 'restarted a stuck background task', detail: 'routine-end: wasn’t stuck (release job)' })
  })
})

describe('P4 lines (wave-4 PR0): literal texts, and no id in any of them', () => {
  const rt = 'rt_AAAAAAAAAAAAAAAAAAAAAA'
  const f = 'f_AAAAAAAAAAAAAAAAAAAAAA'
  it('says what happened to a routine', () => {
    expect(auditText({ action: 'routine.created', routineId: rt }, names)).toEqual({ what: 'set up a routine', detail: '' })
    expect(auditText({ action: 'routine.created', routineId: rt, need: 0 }, names)).toEqual({ what: 'set up a routine', detail: 'Needs the Watch stage' })
    expect(auditText({ action: 'routine.created', routineId: rt, need: 1 }, names)).toEqual({ what: 'set up a routine', detail: 'Needs the Act stage' })
    expect(auditText({ action: 'routine.created', routineId: rt, need: 2 }, names)).toEqual({ what: 'set up a routine', detail: 'Needs the Run stage' })
    expect(auditText({ action: 'routine.updated', routineId: rt, changed: ['schedule'] }, names)).toEqual({ what: 'changed a routine', detail: 'Schedule' })
    expect(auditText({ action: 'routine.updated', routineId: rt, changed: ['missed', 'instruction'] }, names)).toEqual({ what: 'changed a routine', detail: 'Instructions, missed runs' })
    expect(auditText({ action: 'routine.updated', routineId: rt, changed: ['missed', 'schedule', 'instruction'] }, names)).toEqual({ what: 'changed a routine', detail: 'Instructions, schedule, missed runs' })
    expect(auditText({ action: 'routine.enabled', routineId: rt, on: true }, names)).toEqual({ what: 'turned a routine on', detail: '' })
    expect(auditText({ action: 'routine.enabled', routineId: rt, on: false }, names)).toEqual({ what: 'turned a routine off', detail: '' })
    expect(auditText({ action: 'routine.deleted', routineId: rt }, names)).toEqual({ what: 'deleted a routine', detail: '' })
    expect(auditText({ action: 'routine.restored', routineId: rt }, names)).toEqual({ what: 'brought back a routine', detail: '' })
    expect(auditText({ action: 'routine.run_now', routineId: rt, slotKey: `now|${rt}|ck_12345678` }, names)).toEqual({ what: 'ran a routine now', detail: '' })
  })
  it('says what happened in the Library, with the type and size of an upload', () => {
    expect(auditText({ action: 'library.uploaded', fileId: f, contentType: 'application/pdf', bytes: 2048 }, names)).toEqual({ what: 'added a file to the Library', detail: 'PDF, 2 KB' })
    expect(auditText({ action: 'library.uploaded', fileId: f, contentType: 'text/csv', bytes: 900 }, names)).toEqual({ what: 'added a file to the Library', detail: 'CSV, 900 B' })
    expect(auditText({ action: 'library.uploaded', fileId: f, contentType: 'image/png', bytes: 1_572_864 }, names)).toEqual({ what: 'added a file to the Library', detail: 'PNG image, 1.5 MB' })
    expect(auditText({ action: 'library.uploaded', fileId: f, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: 20_971_520 }, names)).toEqual({ what: 'added a file to the Library', detail: 'Spreadsheet, 20 MB' })
    expect(auditText({ action: 'library.deleted', fileIds: [f] }, names)).toEqual({ what: 'deleted Library files', detail: '1 file' })
    expect(auditText({ action: 'library.restored', fileIds: [f, 'f_BBBBBBBBBBBBBBBBBBBBBB'] }, names)).toEqual({ what: 'brought back Library files', detail: '2 files' })
  })
  it('says what happened to an item on Today', () => {
    expect(auditText({ action: 'today.set_aside', itemId: 'p_AAAAAAAAAAAAAAAAAAAAAA', reason: 'snoozed' }, names)).toEqual({ what: 'snoozed an item on Today', detail: '' })
    expect(auditText({ action: 'today.set_aside', itemId: 'p_AAAAAAAAAAAAAAAAAAAAAA', reason: 'dismissed' }, names)).toEqual({ what: 'dismissed an item on Today', detail: '' })
    expect(auditText({ action: 'today.set_aside', itemId: 'p_AAAAAAAAAAAAAAAAAAAAAA', reason: 'declined' }, names)).toEqual({ what: 'declined an item on Today', detail: '' })
    expect(auditText({ action: 'today.set_aside', itemId: 'p_AAAAAAAAAAAAAAAAAAAAAA', reason: null }, names)).toEqual({ what: 'put back an item on Today', detail: '' })
  })
  it("says a rule was made or removed and for which kind, never its words", () => {
    expect(auditText(sample['today.rule_added'], names)).toEqual({ what: 'added a rule to the store check', detail: 'Unshipped orders' })
    expect(auditText(sample['today.rule_removed'], names)).toEqual({ what: 'removed a rule from the store check', detail: 'Low stock' })
  })
  it('never shows an id', () => {
    for (const action of ['routine.created', 'routine.updated', 'routine.enabled', 'routine.deleted', 'routine.restored', 'routine.run_now', 'library.uploaded', 'library.deleted', 'library.restored', 'today.set_aside'] as const) {
      const t = auditText(sample[action], names)
      expect(`${t.what} ${t.detail}`, action).not.toMatch(/rt_|f_A|p_A|now\|/)
    }
  })
})

describe('P5 (p5-w3): pause and disconnect lines', () => {
  it('name the tool, and say when the access was not revoked', () => {
    expect(auditText({ action: 'tools.pause', accountId: 'slack:workspace', paused: true }, names)).toEqual({ what: 'paused a tool', detail: 'Slack' })
    expect(auditText({ action: 'tools.pause', accountId: 'slack:workspace', paused: false }, names)).toEqual({ what: 'resumed a tool', detail: 'Slack' })
    expect(auditText({ action: 'tools.disconnect', accountId: 'slack:workspace', revoked: true }, names)).toEqual({ what: 'disconnected a tool', detail: 'Slack' })
    expect(auditText({ action: 'tools.disconnect', accountId: 'slack:workspace', revoked: false }, names)).toEqual({
      what: 'disconnected a tool', detail: 'Slack: its access wasn’t removed on the tool’s side, so remove the app there too',
    })
  })
})

describe('P5 (p5-w1): connect lines', () => {
  it('names the connector and the outcome in words, never upstream text', () => {
    expect(auditText({ action: 'tools.connect_start', accountId: 'slack:workspace' }, names)).toEqual({ what: 'started connecting a tool', detail: 'Slack' })
    expect(auditText({ action: 'tools.connect', accountId: 'slack:workspace', outcome: 'ok' }, names)).toEqual({ what: 'connected a tool', detail: 'Slack' })
    expect(auditText({ action: 'tools.connect', accountId: 'slack:workspace', outcome: 'workspace_mismatch' }, names)).toEqual({ what: 'couldn’t connect a tool', detail: 'Slack: another workspace was chosen' })
    expect(auditText({ action: 'tools.connect', accountId: 'notes:test', outcome: 'rate_limited' }, names)).toEqual({ what: 'couldn’t connect a tool', detail: 'notes:test: rate_limited' })
  })
})

describe('P5 (p5-w4): a notice to a channel that is not listed', () => {
  it('reads in plain words and names no channel', () => {
    const line = { action: 'notify.send', source: 'agent', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', kind: 'slack', target: 'unlisted', outcome: 'refused', detail: 'not_listed', textLength: 12, noticeSha256: 'ab'.repeat(32) } as const
    expect(auditText(line, names)).toEqual({ what: 'a notice didn’t go out', detail: 'Slack: a channel that isn’t listed' })
  })
})

// Ways it can fail, written first: a new line names a stage; an old line written under the stage rule stops reading.
describe('M2-F: a listed channel that reached the bell, old rows and new', () => {
  const base = { action: 'notify.send', source: 'agent', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', kind: 'bell', target: 'm_a', outcome: 'posted', textLength: 12, noticeSha256: 'ab'.repeat(32) } as const
  it('a new line says the bell, not Slack, and names no stage', () => {
    const t = auditText({ ...base, detail: 'channel_to_bell' }, names)
    expect(t).toEqual({ what: 'sent a notice to the bell', detail: 'Ada Example’s bell: sent to the bell, not Slack' })
    expect(JSON.stringify(t)).not.toMatch(/\b(?:Watch|Act|Run|stage)\b/)
  })
  it('an old line still reads as it did', () => {
    expect(auditText({ ...base, detail: 'to_bell' }, names)).toEqual({ what: 'sent a notice to the bell', detail: 'Ada Example’s bell: sent to the bell until the Act stage' })
    expect(auditText({ ...base, kind: 'slack', target: 'C0TEST0001', outcome: 'refused', detail: 'below_act' }, names)).toEqual({ what: 'a notice didn’t go out', detail: 'Slack: Slack posts start at the Act stage' })
  })
  it('slack_off reads in plain words', () => {
    expect(auditText({ ...base, kind: 'slack', target: 'C0TEST0001', outcome: 'refused', detail: 'slack_off' }, names)).toEqual({ what: 'a notice didn’t go out', detail: 'Slack: Slack posts are off for now' })
  })
})

// Ways it can fail, written down first: a line of this set has no text or the wrong one; a text shows an id, a
// revision number or an em dash (the house voice).
describe('P6a lines (PR0): literal texts, no id and no em dash', () => {
  const mem = 'mem_AAAAAAAAAAAAAAAAAAAAAA'
  it('says what happened to a waiting team fact', () => {
    expect(auditText({ action: 'memory.approved', memoryId: mem, rev: 3 }, names)).toEqual({ what: 'approved a team memory', detail: '' })
    expect(auditText({ action: 'memory.rejected', memoryId: mem, rev: 1 }, names)).toEqual({ what: 'rejected a team memory', detail: '' })
  })
  it('says what an admin saved or changed for the team in a task', () => {
    expect(auditText({ action: 'memory.saved', memoryId: mem }, names)).toEqual({ what: 'saved a team memory in a task', detail: '' })
    expect(auditText({ action: 'memory.changed', memoryId: mem, rev: 2 }, names)).toEqual({ what: 'changed a team memory in a task', detail: '' })
    expect(auditText({ action: 'memory.proposal_ended', memoryId: mem, rev: 2 }, names)).toEqual({ what: 'replaced or took back a proposed change to a team memory', detail: '' })
  })
  it('reads a stored team request line, from before requests went, as a change this version no longer describes', () => {
    const { args, unreadable } = parseStoredAuditArgs('team_request.created', JSON.stringify({ requestId: 'tr_AAAAAAAAAAAAAAAAAAAAAA', kind: 'tool' }))
    expect(unreadable).toBe(true)
    expect(auditText(args, names)).toEqual({ what: 'made a change this version no longer describes', detail: 'team_request.created' })
  })
  it('reads a stored first sign-in line of the retired team actor as a change this version no longer describes', () => {
    const { args, unreadable } = parseStoredAuditArgs('inhouse.first_sign_in', JSON.stringify({ memberId: 'm_a' }))
    expect(unreadable).toBe(true)
    expect(auditText(args, names)).toEqual({ what: 'made a change this version no longer describes', detail: 'inhouse.first_sign_in' })
  })
  it('says what happened to a brand skill, never which one', () => {
    expect(auditText(sample['brand_skill.created'], names)).toEqual({ what: 'made a skill in a task', detail: '' })
    expect(auditText(sample['brand_skill.changed'], names)).toEqual({ what: 'changed a skill in a task', detail: '' })
    expect(auditText(sample['brand_skill.deleted'], names)).toEqual({ what: 'deleted a skill', detail: '' })
    expect(auditText(sample['brand_skill.shared'], names)).toEqual({ what: 'shared a skill with the whole team', detail: '' })
    expect(auditText(sample['brand_skill.unshared'], names)).toEqual({ what: 'stopped sharing a skill with the team', detail: '' })
  })
  it('says an export happened and how big it was (P8a D)', () => {
    expect(auditText(sample['data.exported'], names)).toEqual({ what: 'downloaded all brand data', detail: '1,234 items' })
    expect(auditText({ action: 'data.exported', scope: 'brand', stores: 24, items: 1 }, names)).toEqual({ what: 'downloaded all brand data', detail: '1 item' })
  })
  it('never shows an id, a revision or an em dash', () => {
    for (const action of ['memory.approved', 'memory.rejected', 'memory.saved', 'memory.changed', 'memory.proposal_ended', 'brand_skill.created', 'brand_skill.changed', 'brand_skill.deleted', 'brand_skill.shared', 'brand_skill.unshared'] as const) {
      const t = `${auditText(sample[action], names).what} ${auditText(sample[action], names).detail}`
      expect(t, action).not.toMatch(/mem_|bs_|\d|\u2014/)
    }
  })
})

describe('Stage 1 M2 lines (N18)', () => {
  const m2 = ['permission.granted', 'permission.revoked', 'action.requested', 'action.answered', 'action.undone', 'action.withdrawn', 'action.lapsed',
    'action.sent', 'action.failed', 'action.needs_check', 'action.resolved', 'question.asked', 'question.answered', 'question.expired'] as const
  it('never shows an id, a scope key, an operation key, a code or an em dash', () => {
    for (const action of m2) {
      const t = `${auditText(sample[action], names).what} ${auditText(sample[action], names).detail}`
      expect(t, action).not.toMatch(/pg_|ac_|q_|m_|=|\.tag_add|\.post|_|—/)
    }
  })
  it('says what the permission was for and why it ended', () => {
    expect(auditText(sample['permission.granted'], names)).toEqual({ what: 'let the agent act without asking', detail: 'Post messages to Slack' })
    expect(auditText(sample['permission.revoked'], names)).toEqual({ what: 'a permission ended', detail: 'Add tags to orders in Shopify: its holder left the team' })
    expect(auditText({ action: 'permission.revoked', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA', operation: 'slack.channel.post', reason: 'removed' }, names))
      .toEqual({ what: 'removed a permission', detail: 'Post messages to Slack' })
  })
  it('says why a permission ended for the two round 1 reasons', () => {
    const ended = (reason: 'superseded' | 'channel_unlisted') => auditText({ action: 'permission.revoked', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA', operation: 'slack.channel.post', reason }, names)
    expect(ended('superseded')).toEqual({ what: 'a permission ended', detail: 'Post messages to Slack: the rules or the tool’s connection changed, and a new one took its place' })
    expect(ended('channel_unlisted')).toEqual({ what: 'a permission ended', detail: 'Post messages to Slack: the channel was taken off the list' })
  })
  it('says an action needs an exact approval and why, and names whom a question asked', () => {
    expect(auditText(sample['action.requested'], names)).toEqual({ what: 'the agent asked for an approval', detail: 'Add tags to orders in Shopify: needs an exact approval, it changes many records at once' })
    // A count card is also a connected tool's cap (10 writes in one turn, 100 in 24 hours), where no permission is involved.
    expect(auditText({ ...sample['action.requested'], guardrail: 'count' } as typeof sample['action.requested'], names).detail).toBe('Add tags to orders in Shopify: needs an exact approval, it’s past an auto-approval limit')
    // A hold tells the customer nothing, so it isn't said to reach them.
    for (const operation of ['shopify.order.hold', 'shopify.order.release_hold'] as const) {
      expect(auditText({ ...sample['action.requested'], operation, guardrail: 'customer' } as typeof sample['action.requested'], names).detail).toMatch(/: needs an exact approval, it affects a customer$/)
    }
    expect(auditText({ ...sample['action.requested'], guardrail: 'customer' } as typeof sample['action.requested'], names).detail).toMatch(/it reaches a customer$/)
    expect(auditText(sample['question.asked'], names)).toEqual({ what: 'the agent asked a question', detail: 'Asked the person in the task' })
    expect(auditText({ action: 'question.asked', questionId: 'q_AAAAAAAAAAAAAAAAAAAAAA', askedOf: 'admins', options: 2 }, names)).toEqual({ what: 'the agent asked a question', detail: 'Asked the admins' })
  })
})

describe('Stage 1 M3 lines (N25, N26)', () => {
  it('says what an admin changed in plain words, with no key, code or em dash', () => {
    expect(auditText(sample['ceiling.changed'], names)).toEqual({
      what: 'changed what the agent can do',
      detail: 'Add tags to orders in Shopify: on, up to 1,200 a day, 100 at most in one call, an exact approval past 5 at once, up to 500 in one batch',
    })
    const off = auditText({ action: 'ceiling.changed', operation: 'slack.channel.post', old: { enabled: true, perDayMax: 50, unitsMax: 1, bulkThreshold: 5, batchMax: 500 }, new: { enabled: false, perDayMax: 50, unitsMax: 1, bulkThreshold: 5, batchMax: 500 } }, names)
    expect(off).toEqual({ what: 'changed what the agent can do', detail: 'Post messages to Slack: off (was on, up to 50 a day, 1 at most in one call)' })
    expect(`${off.what} ${off.detail}`).not.toMatch(/\.tag_add|\.post|_|—/)
  })
  it('names only the limits that apply to the operation (posts never batch)', () => {
    const on = auditText({ action: 'ceiling.changed', operation: 'slack.channel.post', old: null, new: { enabled: true, perDayMax: 200, unitsMax: 1, bulkThreshold: 5, batchMax: 500 } }, names)
    expect(on.detail).toBe('Post messages to Slack: on, up to 200 a day, 1 at most in one call')
  })
  it('reads a lapse over the limit', () => {
    expect(auditText({ action: 'action.lapsed', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', reason: 'over_limit', released: true }, names))
      .toEqual({ what: 'an approval lapsed', detail: 'it’s over the limit set in Settings' })
  })
  it('reads an answer the same with or without who could answer it', () => {
    expect(auditText({ action: 'action.answered', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', choice: 'always', permissionId: 'pg_AAAAAAAAAAAAAAAAAAAAAA', approverKind: 'admins' }, names)).toEqual(auditText(sample['action.answered'], names))
  })
})

describe('Stage 1 M4 (M4-A): connection lines', () => {
  it('name the connection by its slug and say what happened, with no hash, code or em dash', () => {
    expect(auditText(sample['connection.prepared'], names)).toEqual({ what: 'prepared a tool to connect', detail: 'Connected tool helpdesk: a sign-in' })
    expect(auditText({ action: 'connection.changed', accountId: 'mcp:helpdesk', changed: ['settings', 'name'] }, names)).toEqual({ what: 'changed a connected tool', detail: 'Connected tool helpdesk: name, settings' })
    expect(auditText(sample['connection.trusted'], names)).toEqual({ what: 'trusted a connected tool', detail: 'Connected tool helpdesk' })
    expect(auditText(sample['connection.credential'], names)).toEqual({ what: 'gave a connected tool its key', detail: 'Connected tool helpdesk' })
    expect(auditText({ action: 'connection.credential', accountId: 'mcp:helpdesk', kind: 'client', outcome: 'client_fault' }, names))
      .toEqual({ what: 'couldn’t give a connected tool its app', detail: 'Connected tool helpdesk: the login server refused Inhouse’s app' })
    expect(auditText(sample['connection.tools_confirmed'], names)).toEqual({ what: 'reviewed a connected tool’s tools', detail: 'Connected tool helpdesk: 2 to read, 1 to write, 0 off' })
    expect(auditText(sample['connection.tool_changed'], names)).toEqual({ what: 'a connected tool changed a tool', detail: 'Connected tool helpdesk: helpdesk_search' })
    expect(auditText({ action: 'connection.tool_changed', accountId: 'mcp:helpdesk', tool: 'helpdesk_search', defHash: 'a'.repeat(64), change: 'updated' }, names)).toEqual({ what: 'a connected tool updated a tool', detail: 'Connected tool helpdesk: helpdesk_search' })
    expect(auditText(sample['connection.tools_updated'], names)).toEqual({ what: 'a connected tool updated 3 tools', detail: 'Connected tool helpdesk' })
    expect(auditText({ action: 'connection.tools_updated', accountId: 'mcp:helpdesk', count: 1 }, names).what).toBe('a connected tool updated 1 tool')
    expect(auditText(sample['connection.removed'], names)).toEqual({
      what: 'removed a connected tool', detail: 'Connected tool helpdesk: its login wasn’t removed on the tool’s side, so remove the app there too',
    })
    for (const action of ['connection.prepared', 'connection.changed', 'connection.trusted', 'connection.credential', 'connection.tools_confirmed', 'connection.tool_changed', 'connection.tools_updated', 'connection.removed'] as const) {
      const t = auditText(sample[action], names)
      expect(`${t.what} ${t.detail}`, action).not.toMatch(/[0-9a-f]{16}|mcp:|—/)
    }
  })
  it("say a refresh's several tool changes as one tool's change says each: held tools are offered, never added", () => {
    const of = (...changes: (readonly ['new' | 'updated' | 'changed' | 'gone' | 'rejected', string])[]) =>
      toolChangesText('mcp:helpdesk', changes.map(([change, tool]) => ({ change, tool }))).what
    expect(of(['new', 'a'], ['new', 'b'])).toBe('a connected tool offered 2 new tools')
    expect(of(['rejected', 'e'], ['gone', 'd'], ['changed', 'c'], ['updated', 'b'], ['new', 'a']))
      .toBe('a connected tool offered 1 new tool, updated 1 tool, changed 1 tool, dropped 1 tool and offered 1 tool Inhouse can’t take')
    expect(of(['updated', 'a'], ['updated', 'b'], ['rejected', 'c'], ['rejected', 'd']))
      .toBe('a connected tool updated 2 tools and offered 2 tools Inhouse can’t take')
    for (const change of ['new', 'updated', 'changed', 'gone', 'rejected'] as const) {
      const one = auditText({ action: 'connection.tool_changed', accountId: 'mcp:helpdesk', tool: 't', defHash: 'a'.repeat(64), change }, names).what
      expect(of([change, 't'], [change, 'u']), change).toBe(one.replace(/ a (new tool|tool)/, ' 2 $1s'))
    }
  })
  it('say a sign-in or disconnect of a connection with its slug, as P5 lines do', () => {
    expect(auditText({ action: 'tools.connect', accountId: 'mcp:helpdesk', outcome: 'ok' }, names)).toEqual({ what: 'connected a tool', detail: 'Connected tool helpdesk' })
    expect(auditText({ action: 'tools.connect', accountId: 'mcp:helpdesk', outcome: 'client_fault' }, names))
      .toEqual({ what: 'couldn’t connect a tool', detail: 'Connected tool helpdesk: the login server refused Inhouse’s app' })
  })
})

describe('parseStoredAuditArgs (#863): the row\'s kind wins over an args_json action key', () => {
  it('a hand-edited args_json that names another action still reads as the stored action', () => {
    const r = parseStoredAuditArgs('memory.forgotten', JSON.stringify({ action: 'memory.restored', memoryId: 'mem_AAAAAAAAAAAAAAAAAAAAAA' }))
    expect(r.unreadable).toBe(false)
    expect(r.args.action).toBe('memory.forgotten')
  })
})

// One door (slice 1): the support grant is gone, but audit_log keeps the lines it wrote. Each still reads, fail-soft, as
// a change this version no longer describes; none is dropped, and none reads as a live action.
describe('old support grant lines (one door): stored rows still read', () => {
  it('a stored grant or support line reads as unreadable and unknown, naming only its action', () => {
    for (const [action, args] of [
      ['grant.created', { grantId: 'g_0123456789abcdef', hours: 4 }],
      ['grant.ended', { grantId: 'g_0123456789abcdef' }],
      ['grant.expired', { grantId: 'g_0123456789abcdef' }],
      ['support.access', { grantId: 'g_0123456789abcdef', method: 'GET', route: '/api/chats/:id' }],
      ['support.attach', { grantId: 'g_0123456789abcdef', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA' }],
    ] as const) {
      const r = parseStoredAuditArgs(action, JSON.stringify({ action, ...args }))
      expect(r, action).toEqual({ args: { action: 'unreadable', storedAction: action, known: false }, unreadable: true })
      expect(auditText(r.args, names), action).toEqual({ what: 'made a change this version no longer describes', detail: action })
    }
  })
})
