// The egress harness over the real BrandAgent core, for the money tests.
import type { Harness } from './core-harness.ts'
import { GRANT, harness as egressHarness } from '../../egress/testing/harness.ts'
import type { Harness as EgressHarness } from '../../egress/testing/harness.ts'

/** The egress with its BrandAgent calls answered by the core (the real gate, room and ledger queue). */
export async function wired(h: Harness, turnId: string): Promise<EgressHarness> {
  const e = await egressHarness({}, { ...GRANT, turnId })
  e.rpc.admitModelCall = (t, c, w) => h.core.admitModelCall(t, c, w)
  e.rpc.giveUpModelCall = async (t, c) => h.core.giveUpModelCall(t, c)
  e.rpc.renewModelCall = async (t, c, u) => h.core.renewModelCall(t, c, u)
  e.rpc.releaseModelCall = async (t, c, end) => h.core.releaseModelCall(t, c, end)
  e.rpc.modelRoom = (t, w) => h.core.modelRoom(t, w)
  return e
}
