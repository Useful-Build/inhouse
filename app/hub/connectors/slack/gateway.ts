// DeliveryGateway's logic as plain functions over the SignIn stubs, so the Node project tests it without workerd.
// delivery.ts is the WorkerEntrypoint over these. `scope.kind` must be `server` on every method: the runner's `run`
// scope is refused. Every argument is checked; the post goes through `postToSlack`. Each runs on the brand's Slack
// connection (connection.ts `findBrandSlack`), never one a caller names: with none, `not_configured`. Every SignIn
// answer is returned as plain data, released (`settledAnswer`), never passed on as is.
import type { AccountStatus, CallerScope, HubResult } from '../../index/contract'
import { err } from '../../index/errors'
import { CallerScopeSchema } from '../../index/schemas'
import type { PostNoticeRequest, SlackChannel } from './contract'
import { findBrandSlack } from './connection'
import { postToSlack, type SlackPostStub } from './post'
import { settledAnswer } from '../../../shared/rpc-answer'

export type DeliveryStub = SlackPostStub & {
  slackChannelInfo(accountId: string, channelId: string): Promise<HubResult<SlackChannel>>
  slackChannelList(accountId: string, cursor?: string): Promise<HubResult<{ channels: SlackChannel[]; nextCursor: string | null }>>
  slackStatus(accountId: string): Promise<HubResult<AccountStatus | null>>
}

export type DeliveryDeps = {
  signIn(accountId: string): DeliveryStub
  /** The connections the index lists now. */
  listed(): Promise<HubResult<readonly { accountId: string }[]>>
}

const NOTICE_ID = /^n_[A-Za-z0-9_-]{22}$/

export function serverScope(scope: unknown): boolean {
  const parsed = CallerScopeSchema.safeParse(scope)
  return parsed.success && parsed.data.kind === 'server'
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The brand's Slack connection's account id now, or the reason there is none to use. */
async function slackAccount(deps: DeliveryDeps): Promise<HubResult<string>> {
  const found = await findBrandSlack(deps.listed, accountId => settledAnswer(deps.signIn(accountId).slackStatus(accountId)))
  if (!found.ok) return found
  return found.value === null ? err('not_configured', 'slack') : { ok: true, value: found.value.accountId }
}

export async function postNotice(deps: DeliveryDeps, scope: CallerScope, req: PostNoticeRequest): Promise<HubResult<{ ts: string }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (!isObject(req)) return err('invalid_args')
  if (typeof req.noticeId !== 'string' || !NOTICE_ID.test(req.noticeId)) return err('invalid_args', 'noticeId')
  if (typeof req.channelId !== 'string' || typeof req.title !== 'string' || typeof req.text !== 'string') return err('invalid_args')
  if (req.link !== undefined && !isObject(req.link)) return err('invalid_args', 'link')
  const account = await slackAccount(deps)
  if (!account.ok) return account
  return settledAnswer(postToSlack(deps.signIn(account.value), account.value, { channelId: req.channelId, title: req.title, text: req.text, link: req.link }))
}

export async function listChannels(deps: DeliveryDeps, scope: CallerScope, req: { cursor?: string }): Promise<HubResult<{ channels: SlackChannel[]; nextCursor: string | null }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (!isObject(req)) return err('invalid_args')
  if (req.cursor !== undefined && typeof req.cursor !== 'string') return err('invalid_args', 'cursor')
  const account = await slackAccount(deps)
  if (!account.ok) return account
  return settledAnswer(deps.signIn(account.value).slackChannelList(account.value, req.cursor))
}

export async function checkChannel(deps: DeliveryDeps, scope: CallerScope, req: { channelId: string }): Promise<HubResult<SlackChannel>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (!isObject(req)) return err('invalid_args')
  if (typeof req.channelId !== 'string') return err('invalid_args', 'channelId')
  const account = await slackAccount(deps)
  if (!account.ok) return account
  return settledAnswer(deps.signIn(account.value).slackChannelInfo(account.value, req.channelId))
}
