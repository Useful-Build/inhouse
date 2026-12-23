// Slack's request signature (https://docs.slack.dev/authentication/verifying-requests-from-slack, read 2026-12-23): the
// X-Slack-Signature header is `v0=` and the hex HMAC-SHA256 of `v0:<X-Slack-Request-Timestamp>:<raw body>`, keyed with the
// app's signing secret. A request more than five minutes from now is refused, so a captured one can't be sent again later.
import { readCapped } from '../db/handler-kit.ts'
import { apiError } from '../http.ts'
import type { WebhookContext } from '../webhooks/serve.ts'

/** Past any event Slack sends: a message's words, its blocks and its files' details. */
export const MAX_BODY_BYTES = 512 * 1024
export const MAX_AGE_S = 300

const enc = new TextEncoder()
const SIGNATURE = /^v0=([0-9a-f]{64})$/
/** Workers' constant-time compare; the DOM lib's SubtleCrypto type lacks it. */
const timingSafeEqual = (a: ArrayBuffer, b: Uint8Array): boolean =>
  (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: Uint8Array): boolean }).timingSafeEqual(a, b)

async function hmac(body: Uint8Array, timestamp: string, secret: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', key, await new Blob([`v0:${timestamp}:`, new Uint8Array(body)]).arrayBuffer())
}

/** The header Slack would send for `body` (tests). */
export async function signSlackBody(body: Uint8Array, timestamp: string, secret: string): Promise<string> {
  return `v0=${[...new Uint8Array(await hmac(body, timestamp, secret))].map(b => b.toString(16).padStart(2, '0')).join('')}`
}

/** Whether Slack signed `body` within the last five minutes. A missing or malformed header is false. */
export async function slackSigned(body: Uint8Array, headers: Headers, secret: string, nowMs: number): Promise<boolean> {
  const timestamp = headers.get('X-Slack-Request-Timestamp') ?? ''
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowMs / 1000 - Number(timestamp)) > MAX_AGE_S) return false
  const hex = SIGNATURE.exec(headers.get('X-Slack-Signature') ?? '')?.[1]
  if (hex === undefined) return false
  return timingSafeEqual(await hmac(body, timestamp, secret), Uint8Array.from(hex.match(/../g)!, h => parseInt(h, 16)))
}

/** The body as text once Slack's signature holds, else the refusal. No secret set is ours to fix, so Slack is asked to come again (503). */
export async function readSigned({ request, env, requestId, nowMs }: WebhookContext): Promise<{ body: string } | { refused: Response }> {
  const refuse = (reason: string, refused: Response) => {
    console.warn({ event: 'slack_request_refused', requestId, reason })
    return { refused }
  }
  const bytes = await readCapped(request, MAX_BODY_BYTES)
  if (bytes === null) return refuse('too_large', apiError('invalid', { reason: 'too_large' }))
  if (!env.SLACK_SIGNING_SECRET) return refuse('no_secret', apiError('unavailable'))
  if (!(await slackSigned(bytes, request.headers, env.SLACK_SIGNING_SECRET, nowMs))) return refuse('signature', apiError('unauthorized'))
  try {
    return { body: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return refuse('encoding', apiError('invalid'))
  }
}
