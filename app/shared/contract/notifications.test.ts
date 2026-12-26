// The bell's item over the wire Ways it can fail: a body counted in UTF-16 units refuses a body the writer and the
// table accept (the writer counts code points up to 3,122; the table's CHECK counts characters up to 4,000), so one
// stored notice with emoji makes the whole list fail to parse.
import { describe, expect, it } from 'vitest'
import { AgentNotificationSchema } from './notice.ts'
import { NotificationsListSchema } from './notifications.ts'

const item = (body?: string) => ({ id: 'n', icon: 'x', text: 't', who: 'w', at: { iso: '1970-01-01T00:00:00.001Z', ms: 1 }, unread: true, link: { to: 'page', page: 'today' }, ...(body === undefined ? {} : { body }) })

describe('AgentNotificationSchema.body counts code points', () => {
  it('accepts astral-plane text at the maximum and refuses one more, and an empty body', () => {
    expect(AgentNotificationSchema.safeParse(item('😀'.repeat(4000))).success).toBe(true)
    expect(AgentNotificationSchema.safeParse(item('😀'.repeat(4001))).success).toBe(false)
    expect(AgentNotificationSchema.safeParse(item('')).success).toBe(false)
    expect(AgentNotificationSchema.safeParse(item('a'.repeat(4000))).success).toBe(true)
    expect(AgentNotificationSchema.safeParse(item('a'.repeat(4001))).success).toBe(false)
    expect(AgentNotificationSchema.safeParse(item()).success).toBe(true)
  })
  it('a notify body of 3,122 emoji (the longest the writer takes) lists', () => {
    expect(NotificationsListSchema.safeParse({ items: [item('😀'.repeat(3122))] }).success).toBe(true)
  })
})
