// Who said No, in the note a declined action comes back with.
import { describe, expect, it } from 'vitest'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { resumeFacts } from './asks.ts'

const ASKER = 'm_asker'

describe('a declined action\'s note', () => {
  it("an admin's No on a member's card is told as an admin's, and the asker's own as theirs", () => {
    const row = { id: 'ac_0123456789012345678901', asked_by: ASKER, operation: 'shopify.refund.create', change_note: null, state: 'denied', error_code: null, result_json: null } as const
    const text = (approver_kind: 'admins' | 'person') => ACTION_TEXTS.result({ title: 'Refund order 1042', lines: [], state: 'denied', ...resumeFacts({ ...row, approver_kind }, ASKER), laterWait: false })
    expect(text('admins')).toContain('"Refund order 1042" was declined: an admin said no.')
    expect(text('person')).toContain('"Refund order 1042" was declined: the person said no.')
  })
})
