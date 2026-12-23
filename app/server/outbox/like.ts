// Which waiting cards are like requests: the same operation on the same account with every argument the same but the record
// it's for. Only the server knows the arguments, so it says it on the card (`like`), and only where a group's yes is safe.
import type { ActionCard } from '../../shared/contract/actions.ts'
import { isAlone } from '../../shared/alone.ts'
import { canonicalJson } from '../../shared/protocol/index.ts'
import type { StoredCard } from './card.ts'
import type { OperationEntry } from './operations/types.ts'
import type { OutboxActionRow } from './types.ts'

export function likeOf(
  card: ActionCard, row: Pick<OutboxActionRow, 'operation' | 'account_id' | 'account_gen' | 'args_json'>,
  entry: Pick<OperationEntry, 'effects' | 'recordArg'>, always: StoredCard['always'],
): ActionCard['like'] {
  if (entry.recordArg === undefined || always === undefined || !(card.can.allowOnce || card.can.approve)) return undefined
  if (isAlone(card) || Object.values(entry.effects).some(Boolean)) return undefined
  const { [entry.recordArg]: record, ...rest } = JSON.parse(row.args_json) as Record<string, unknown>
  if (record === undefined) throw new Error(`outbox: a stored ${row.operation} names no ${entry.recordArg}`)
  return { key: canonicalJson([row.operation, row.account_id, row.account_gen, rest]), what: always.what }
}
