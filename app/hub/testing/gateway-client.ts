// The test-fakes hook as a workers test calls it, through ConnectGateway as the product server.
import { exports } from 'cloudflare:workers'
import type { CallerScope, ConnectGateway } from '../index/contract'

export const server: CallerScope = { kind: 'server', job: 'test-fakes', requestId: 'req-f' }
export const gw = exports as unknown as { ConnectGateway: Required<ConnectGateway> }
export const call = (op: unknown) => gw.ConnectGateway.testFakes(server, op)
export const value = async <T = Record<string, unknown>>(op: unknown): Promise<T> => {
  const r = await call(op)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value as T
}
