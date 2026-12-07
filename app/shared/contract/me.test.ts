// MeSchema's failure modes first: an unknown CanKey, a missing CanKey and a role outside the two must all fail.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { CanKeySchema, MeSchema, RoleSchema } from './me.ts'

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

  test.prop([fc.string().filter(s => !(keys as readonly string[]).includes(s) && s !== '__proto__')])(
    'rejects an unknown CanKey', extra => {
      expect(MeSchema.safeParse({ ...valid, can: { ...allCan(false), [extra]: true } }).success).toBe(false)
    })

  test.prop([fc.constantFrom(...keys)])('rejects a missing CanKey', missing => {
    const can: Record<string, boolean> = allCan(true)
    delete can[missing]
    expect(MeSchema.safeParse({ ...valid, can }).success).toBe(false)
  })

  test.prop([fc.string().filter(s => !(RoleSchema.options as readonly string[]).includes(s))])(
    'rejects a role outside the two', role => {
      expect(MeSchema.safeParse({ ...valid, role }).success).toBe(false)
    })

  it('rejects approver as a role (approving is a job, not a role)', () => {
    expect(MeSchema.safeParse({ ...valid, role: 'approver' }).success).toBe(false)
  })
  it('rejects the retired team role', () => {
    expect(MeSchema.safeParse({ ...valid, role: 'inhouse' }).success).toBe(false)
  })

  it('rejects wrong shapes of photoUrl and email', () => {
    for (const photoUrl of [undefined, 5, {}]) expect(MeSchema.safeParse({ ...valid, photoUrl }).success).toBe(false)
    for (const email of [undefined, 5, {}]) expect(MeSchema.safeParse({ ...valid, email }).success).toBe(false)
  })
  it('rejects an unknown top-level key, the old support grant included', () => {
    expect(MeSchema.safeParse({ ...valid, isAdmin: true }).success).toBe(false)
    for (const role of ['member', 'admin']) expect(MeSchema.safeParse({ ...valid, role, grant: null }).success).toBe(false)
  })
})
