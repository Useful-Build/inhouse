// Prompt v9: the time line's facts as the BrandAgent reads them from D1. Ways it can fail, written first: a member
// reads as an admin, or the reverse; the system member (a routine's turn) gets a role; no stored zone sends no zone
// instead of the default; a stored zone the runtime doesn't know sends a made-up time; a channel's task reads as private, or
// one that isn't in Slack (or Slack is off) as being there.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_TZ } from '../../usage/month.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { openStores } from '../../db/stores.ts'
import { turnFactsOf } from './turn-facts.ts'

const setTz = (v: unknown) => env.DB.prepare(
  "INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 0, 'system', 'req-tz') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json",
).bind(JSON.stringify(v)).run()

describe("the time line's facts", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = 'g:tz'").run()
    await env.DB.batch([
      env.DB.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_tf_admin', 'person', 'admin', 'active', 0)"),
      env.DB.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_tf_member', 'person', 'member', 'active', 0)"),
    ])
  })

  it("reads the brand's time zone and the owner's own role", async () => {
    await setTz('Europe/Berlin')
    const facts = turnFactsOf(env.DB)
    expect(await facts('m_tf_admin', 'c_tf')).toEqual({ timeZone: 'Europe/Berlin', role: 'admin' })
    expect(await facts('m_tf_member', 'c_tf')).toEqual({ timeZone: 'Europe/Berlin', role: 'member' })
  })

  it('gives no role for the system member or an unknown id, and the default zone when none is stored or it was reset', async () => {
    const facts = turnFactsOf(env.DB)
    expect(await facts(SYSTEM_MEMBER_ID, 'c_tf')).toEqual({ timeZone: DEFAULT_TZ, role: null })
    expect(await facts('m_nobody', 'c_tf')).toEqual({ timeZone: DEFAULT_TZ, role: null })
    await setTz(null)
    expect((await facts('m_tf_admin', 'c_tf')).timeZone).toBe(DEFAULT_TZ)
  })

  it('says whether the task is in a Slack channel or a direct message, while Inhouse answers there', async () => {
    const { slack } = openStores(env)
    const at = { actorId: 'm_tf_admin', requestId: 'r', nowMs: 1 }
    const { rev } = await slack.setup()
    const on = { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }
    await slack.save({ on, channels: [{ id: 'C0TEST0001', name: 'ops' }], ifRev: rev }, at)
    for (const [id, shared] of [['c_tf_room', true], ['c_tf_dm', false]] as const) {
      await slack.track({ chatId: id, ownerId: 'm_tf_admin', channelId: 'C0TEST0001', threadTs: `${id}.1`, askedTs: '1.1', shared }, 't', 1)
    }
    const where = () => Promise.all(['c_tf_room', 'c_tf_dm', 'c_tf'].map(async id => (await turnFactsOf(env.DB)('m_tf_admin', id)).slack))
    expect(await where()).toEqual(['channel', 'direct', undefined])
    await slack.save({ on, channels: [], ifRev: rev + 1 }, at)
    expect(await where()).toEqual([undefined, 'direct', undefined])
    await slack.save({ on: null, channels: [], ifRev: rev + 2 }, at)
    expect(await where()).toEqual([undefined, undefined, undefined])
  })

  it('throws for a stored zone the runtime does not know (the turn then goes without the time line)', async () => {
    await setTz('Mars/Olympus')
    await expect(turnFactsOf(env.DB)('m_tf_admin', 'c_tf')).rejects.toThrow()
  })
})
