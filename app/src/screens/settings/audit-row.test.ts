// Change history's sentences. How it could break, written first: a line with a subject of its own is put behind a
// person's name ("Sam the agent asked for an approval").
import { describe, expect, test } from 'vitest'
import { auditText } from '../../../shared/audit-text'
import { VALID } from '../../../shared/testing/audit-lines'
import { auditWords } from './audit-row'

describe('auditWords', () => {
  test('no line reads as a name followed by a second subject', () => {
    for (const args of Object.values(VALID)) {
      const { title } = auditWords({ who: 'Sam', ...auditText(args, () => 'Priya') })
      expect(title, args.action).not.toMatch(/^Sam (the|an?) (agent|action|approval|permission|notice|question|connected tool)\b/)
    }
  })
  test('the person a system sentence concerns reads with its detail', () => {
    expect(auditWords({ who: 'Sam', what: 'the agent asked for an approval', detail: 'Post messages to Slack' }))
      .toEqual({ title: 'The agent asked for an approval', desc: 'Post messages to Slack · Sam' })
    expect(auditWords({ who: 'Sam', what: 'removed a member', detail: 'Priya' })).toEqual({ title: 'Sam removed a member', desc: 'Priya' })
  })
})
