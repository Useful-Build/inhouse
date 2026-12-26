// A turn played by the spec, on a test build with no container: the send (route 29) is answered and the run's socket
// (route 34) is held with `routeWebSocket`, each frame sent when the spec chooses. The page's side is all real.
import type { Page, WebSocketRoute } from '@playwright/test'
import { SOCKET_PING } from '../../../shared/contract/keys.ts'

export const AT = { iso: '2026-12-03T10:00:00.000Z', ms: Date.UTC(2026, 11, 3, 10, 0, 0) }

/** `chatGlob` is the chat whose send this run answers (`*` when the spec learns the id only after sending). */
export async function fakeRun(page: Page, chatGlob: string, runId: string, turnId: string) {
  await page.route(`**/api/chats/${chatGlob}/turns`, route => (route.request().method() === 'POST'
    ? route.fulfill({ json: { runId, turnId, messageId: `${turnId}.u`, position: 'starting' } })
    : route.fallback()))
  let socket: WebSocketRoute | null = null
  let attachedRun: (() => void) | null = null
  const attached = new Promise<void>(resolve => { attachedRun = resolve })
  await page.routeWebSocket(/\/api\/socket/, ws => {
    socket = ws
    ws.onMessage(raw => {
      // The client's heartbeat is a bare word, not a JSON message: a slow test sees one every 25 s.
      if (String(raw) === SOCKET_PING) return
      const m = JSON.parse(String(raw)) as { type: string; runId?: string }
      if (m.type === 'attach' && m.runId === runId) { ws.send(JSON.stringify({ type: 'attached', runId, lastSeq: 0 })); attachedRun?.() }
    })
  })
  let seq = 0
  return {
    attached,
    frame: (chatId: string, event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId, seq: ++seq, at: AT, event } })),
    live: (frames: Record<string, unknown>[]) => socket!.send(JSON.stringify({ type: 'live', runId, frames })),
  }
}
