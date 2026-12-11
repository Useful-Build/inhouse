// The agent's actions (routes 120 to 126), the permissions (110 and 111) and the questions (140 and
// 141) over HTTP. No zod here (the entry's size budget, schemas.ts): the transport parses each answer with the lazily
// loaded schemas, and a body is built from them by the caller's `Contract`.
import type { ActionAnswerTotals, ActionCard, ActionChoice, ActionFilter, ActionItemsPage, ActionResolution, ActionsList, AnswerFrom } from '../../../shared/contract/actions'
import type { Permission, PermissionsList } from '../../../shared/contract/permissions'
import type { Question, QuestionsList } from '../../../shared/contract/questions'
import type { Contract, Transport } from './transport'

const enc = encodeURIComponent

/** Route 120's query: `?states=a,b&chatId=`, or nothing. */
export function actionsQuery(filter: ActionFilter = {}): string {
  const q = new URLSearchParams()
  if (filter.states) q.set('states', filter.states.join(','))
  if (filter.chatId) q.set('chatId', filter.chatId)
  const text = q.toString()
  return text ? `?${text}` : ''
}

/** Route 120: the cards this person may see, newest first. */
export const readActions = (http: Transport, filter?: ActionFilter): Promise<ActionsList> =>
  http.call({ method: 'GET', path: `/api/actions${actionsQuery(filter)}`, schema: 'actions' })

/** Route 121: one card. */
export const readAction = (http: Transport, id: string): Promise<ActionCard> =>
  http.call({ method: 'GET', path: `/api/actions/${enc(id)}`, schema: 'actionCard' })

/**
 * Route 122: an answer to a waiting card, at the rev it was read at. A batch's names the items it covers
 * and their totals as the card showed them; `from` says where it was answered (it sets an approval's hold).
 */
export const postAnswer = (http: Transport, k: Contract, id: string, ifRev: number, choice: ActionChoice, covers?: { upTo: number; totals: ActionAnswerTotals }, from?: AnswerFrom): Promise<ActionCard> =>
  http.call({ method: 'POST', path: `/api/actions/${enc(id)}/answer`, schema: 'actionCard', json: k.BODIES.answerAction.parse({ choice, ifRev, ...(covers ? { upTo: covers.upTo, totals: covers.totals } : {}), ...(from ? { from } : {}) }) })

/** Route 123: Undo during the hold. */
export const postUndo = (http: Transport, k: Contract, id: string, ifRev: number): Promise<ActionCard> =>
  http.call({ method: 'POST', path: `/api/actions/${enc(id)}/undo`, schema: 'actionCard', json: k.BODIES.undoAction.parse({ ifRev }) })

/** Route 124: whether a "Needs a check" action went out; a batch's one item at a time, by position. */
export const postResolve = (http: Transport, k: Contract, id: string, ifRev: number, outcome: ActionResolution, item?: number): Promise<ActionCard> =>
  http.call({ method: 'POST', path: `/api/actions/${enc(id)}/resolve`, schema: 'actionCard', json: k.BODIES.resolveAction.parse({ outcome, ifRev, ...(item !== undefined ? { item } : {}) }) })

/** Route 125: one page of a batch's items, after position `after`. */
export const readActionItems = (http: Transport, id: string, after: number): Promise<ActionItemsPage> =>
  http.call({ method: 'GET', path: `/api/actions/${enc(id)}/items?after=${after}`, schema: 'actionItems' })

/** Route 126: the asker takes back their own waiting card. */
export const postWithdraw = (http: Transport, k: Contract, id: string, ifRev: number): Promise<ActionCard> =>
  http.call({ method: 'POST', path: `/api/actions/${enc(id)}/withdraw`, schema: 'actionCard', json: k.BODIES.withdrawAction.parse({ ifRev }) })

/** Route 110: this person's permissions (an admin's: everyone's). */
export const readPermissions = async (http: Transport): Promise<Permission[]> =>
  (await http.call({ method: 'GET', path: '/api/permissions', schema: 'permissions' }) satisfies PermissionsList).items

/** Route 111: removes one, at the rev it was read at; answers the list after it. */
export const postRemovePermission = async (http: Transport, k: Contract, id: string, ifRev: number): Promise<Permission[]> =>
  (await http.call({ method: 'POST', path: `/api/permissions/${enc(id)}/remove`, schema: 'permissions', json: k.BODIES.removePermission.parse({ ifRev }) }) satisfies PermissionsList).items

/** Route 140: the open questions asked of this person, oldest first. */
export const readQuestions = async (http: Transport): Promise<Question[]> =>
  (await http.call({ method: 'GET', path: '/api/questions', schema: 'questions' }) satisfies QuestionsList).items

/** Route 140 with `?settled=`: that question once it isn't open, or null. */
export const readSettledQuestion = async (http: Transport, id: string): Promise<Question | null> =>
  (await http.call({ method: 'GET', path: `/api/questions?settled=${enc(id)}`, schema: 'questions' }) satisfies QuestionsList).items[0] ?? null

/** Route 141: answers one with the option chosen, or the person's own words. */
export const postQuestionAnswer = (http: Transport, k: Contract, id: string, answer: string | { text: string }): Promise<Question> =>
  http.call({ method: 'POST', path: `/api/questions/${enc(id)}/answer`, schema: 'question', json: k.BODIES.answerQuestion.parse(typeof answer === 'string' ? { choice: answer } : { text: answer.text }) })
