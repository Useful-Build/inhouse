// The team's rules for the store check over HTTP (routes 191 to 193). Loaded on first use: Today's first load never needs them.
import type { AddCheckRule, AddedCheckRule, CheckRule } from '../../../shared/contract/check-rules'
import type { Contract, Transport } from './transport'

export const readCheckRules = async (http: Transport): Promise<CheckRule[]> => (await http.call({ method: 'GET', path: '/api/today/rules', schema: 'checkRules' })).rules
export const postCheckRule = (http: Transport, k: Contract, rule: AddCheckRule): Promise<AddedCheckRule> =>
  http.call({ method: 'POST', path: '/api/today/rules', schema: 'checkRuleAdded', json: k.BODIES.addCheckRule.parse(rule) })
export const deleteCheckRule = (http: Transport, id: string): Promise<void> => http.call({ method: 'DELETE', path: `/api/today/rules/${encodeURIComponent(id)}`, schema: 'checkRuleRemoved' })
