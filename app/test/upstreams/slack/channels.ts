// The invented Slack workspace's channels, for both fakes (./server.ts and ./bot.ts).

export type FakeChannel = {
  id: string
  name: string
  is_channel: boolean
  is_private: boolean
  is_archived: boolean
  is_member: boolean
  is_shared: boolean
  is_ext_shared: boolean
  is_org_shared: boolean
  is_pending_ext_shared: boolean
}

export const base = { is_channel: true, is_private: false, is_archived: false, is_member: true, is_shared: false, is_ext_shared: false, is_org_shared: false, is_pending_ext_shared: false }

/** The invented workspace's channels. */
export const WEB_CHANNELS: readonly FakeChannel[] = [
  { ...base, id: 'C0TEST0001', name: 'ops-alerts' },
  { ...base, id: 'C0TEST0002', name: 'general' },
  { ...base, id: 'C0TEST0003', name: 'partner-shared', is_shared: true, is_ext_shared: true },
  { ...base, id: 'C0TEST0004', name: 'old-launch', is_archived: true },
  { ...base, id: 'C0TEST0005', name: 'design', is_member: false },
  { ...base, id: 'C0TEST0006', name: 'leadership', is_private: true },
  // Slack Connect seen from our side only: `is_ext_shared` alone, without `is_shared`.
  { ...base, id: 'C0TEST0008', name: 'vendor-connect', is_ext_shared: true },
]
