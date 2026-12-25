// Slack's requests on the test build (routes 180 and 181), end to end: signed with the test build's invented signing secret,
// one is taken; forged, changed or old, it's 401, whoever is signed in. What Inhouse then does is server/slack/*.test.ts.
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { appOrigin, expectError, fetchRaw } from './kit.ts'

const SECRET = /"SLACK_SIGNING_SECRET":\s*"([^"]+)"/.exec(readFileSync(new URL('../../wrangler.test.jsonc', import.meta.url), 'utf8'))![1]!
const CHALLENGE = JSON.stringify({ type: 'url_verification', challenge: 'e2e-challenge' })

function send(request: APIRequestContext, o: { path?: string; body?: string; sent?: string; secret?: string; ageS?: number } = {}) {
  const body = o.body ?? CHALLENGE
  const at = String(Math.floor(Date.now() / 1000) - (o.ageS ?? 0))
  const signature = `v0=${createHmac('sha256', o.secret ?? SECRET).update(`v0:${at}:${body}`).digest('hex')}`
  // Playwright quotes a body that isn't JSON when it's sent as JSON, which would break the signature. Slack sends a click as a form.
  const type = body.startsWith('payload=') ? 'application/x-www-form-urlencoded' : 'application/json'
  return fetchRaw(request, 'POST', `${appOrigin()}${o.path ?? '/api/webhooks/slack/events'}`, { 'Content-Type': type, 'X-Slack-Request-Timestamp': at, 'X-Slack-Signature': signature }, o.sent ?? body)
}

test('a request Slack signed is taken; a forged, changed or old one is 401', async ({ request }) => {
  const ok = await send(request)
  expect([ok.status, JSON.parse(ok.text)]).toEqual([200, { challenge: 'e2e-challenge' }])
  const click = `payload=${encodeURIComponent('{"type":"block_actions"}')}`
  expect((await send(request, { path: '/api/webhooks/slack/actions', body: click })).status).toBe(200)
  for (const o of [{ secret: 'invented-other-secret' }, { sent: CHALLENGE.replace('e2e', 'xxx') }, { ageS: 400 }, { path: '/api/webhooks/slack/actions', body: click, ageS: 400 }]) {
    expectError(await send(request, o), 401, 'unauthorized')
  }
})
