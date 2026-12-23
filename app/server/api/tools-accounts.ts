// The D1 side of the Tools routes: `ToolsAccounts` over the connector-account store. Reads map the rows to what
// the page uses; a pause writes its audit line, and a disconnect is the store's one batch (the row's change, `rev + 1`,
// and the line, the line guarded on the row this write stamped), so the line lands exactly when the change did.
import type { ConnectorAccountStore } from '../db/connector-accounts.ts'
import type { PermissionStore } from '../permissions/grants.ts'
import type { ToolsAccounts } from './tools.ts'

export function toolsAccounts(store: ConnectorAccountStore, permissions: Pick<PermissionStore, 'enabledOperations'>): ToolsAccounts {
  return {
    enabledOperations: () => permissions.enabledOperations(),
    async list() {
      return (await store.list()).map(r => ({
        accountId: r.accountId, connector: r.connector, lastState: r.lastState, lastStateAtMs: r.lastStateAtMs, connectedBy: r.connectedBy, connectedAtMs: r.connectedAtMs,
      }))
    },
    recordPause: (at, accountId, line) => store.recordPause(accountId, line, at),
    lastPauses: () => store.lastPauses(),
    lastStoreRead: () => store.lastStoreRead(),
    recordDisconnect: (at, accountId, connector, line) => store.recordDisconnect(accountId, connector, line, at),
  }
}
