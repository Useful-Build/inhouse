// Route 152: what the agent does in Shopify, for the tool's page. Its reads come from the installed pack's data and its
// writes are the pack's operations on the ceiling, each with its state and limits (the rows route 150 gives an Admin).
// A Member reads it too: it shows what is on and how much, and changes nothing (switching a write is route 151, an Admin's).
import { ToolListSchema } from '../../shared/contract/tools.ts'
import type { ToolList } from '../../shared/contract/tools.ts'
import { packOfConnector } from '../../shared/packs/installed.ts'
import { storesOf } from '../db/handler-kit.ts'
import { apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'
import { mayChange } from './ceiling.ts'

export const getShopifyTools: Handler = async c => {
  const pack = packOfConnector('shopify')
  // The pack is built into every bundle; none here is a wiring bug, not a state a person can reach.
  if (pack === undefined) throw new Error('tool list: no installed pack owns the shopify connector')
  const keys = new Set(pack.operations.map(o => o.key))
  const writes = (await storesOf(c).ceiling.list()).filter(r => keys.has(r.operation))
  const list: ToolList = { reads: [...pack.reads], writes, can: { edit: mayChange(c.principal) } }
  return apiJson(ToolListSchema.parse(list))
}
