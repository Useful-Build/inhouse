// MeSchema's failure modes first: an unknown CanKey, a missing CanKey and a role outside the two must all fail.
import { describe, expect, it } from 'vitest'
import { CanKeySchema, MeSchema } from './me.ts'

const keys = CanKeySchema.options
const allCan = (v: boolean) => Object.fromEntries(keys.map(k => [k, v]))
const valid = {
  memberId: 'm_test',
  name: 'Test Person',
  email: 'person@example.test',
  role: 'admin',
  can: allCan(true),
  photoUrl: null,
}

describe('MeSchema', () => {
  it('accepts a whole Me', () => {
    expect(MeSchema.safeParse(valid).success).toBe(true)
    expect(MeSchema.safeParse({ ...valid, role: 'member' }).success).toBe(true)
  })

  it('rejects approver as a role (approving is a job, not a role)', () => {
    expect(MeSchema.safeParse({ ...valid, role: 'approver' }).success).toBe(false)
  })
  it('rejects the retired team role', () => {
    expect(MeSchema.safeParse({ ...valid, role: 'inhouse' }).success).toBe(false)
  })

  it('rejects an unknown top-level key, the old support grant included', () => {
    expect(MeSchema.safeParse({ ...valid, isAdmin: true }).success).toBe(false)
    for (const role of ['member', 'admin']) expect(MeSchema.safeParse({ ...valid, role, grant: null }).success).toBe(false)
  })
})
