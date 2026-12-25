// Which waiting cards are like requests: the same operation on the same account with every argument the same but the record
// it's for. Only the server knows the arguments, so it says it on the card (`like`, with the records so a group
// never holds one twice), and only where a group's yes is safe.
import type { ActionCard } from '../../shared/contract/actions.ts'
import { isAlone } from '../../shared/alone.ts'
import { canonicalJson } from '../../shared/protocol/index.ts'
import type { OperationEntry } from './operations/types.ts'
import type { OutboxActionRow } from './types.ts'

export function likeOf(
  card: ActionCard, row: Pick<OutboxActionRow, 'operation' | 'account_id' | 'account_gen' | 'args_json'>, entry: Pick<OperationEntry, 'effects' | 'like'>,
): ActionCard['like'] {
  if (entry.like === undefined || !(card.can.allowOnce || card.can.approve)) return undefined
  if (isAlone(card) || Object.values(entry.effects).some(Boolean)) return undefined
  const args = JSON.parse(row.args_json) as Record<string, unknown>
  const { [entry.like.record]: record, ...rest } = args
  // In doubt, alone: a card that names no record is still listed, never grouped.
  if (record === undefined) return undefined
  return { key: canonicalJson([row.operation, row.account_id, row.account_gen, rest]), records: [record].flat() as string[], what: entry.like.what(args as never) }
}
