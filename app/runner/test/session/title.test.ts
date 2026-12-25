// A new chat's title call. Ways it could break: it asks another model than the run's side model, or not through the
// proxy's model route (so the Worker's gate, ledger and trace never see it); the message rides outside its tags; an
// answer with no text, or a refusal by the proxy, passes as a title; an answer past the event's cap reaches the wire.
import { describe, expect, it } from 'vitest'
import { TITLE_SYSTEM } from '../../../shared/chat-title.ts'
import { TITLE_TEXT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { TITLE_MAX_TOKENS, TitleUnanswered, askTitle } from '../../src/session/title.ts'
import type { Fetch } from '../../src/store/adapter.ts'

const PROXY = 'http://127.0.0.1:8081'

/** A fetch that answers every call with `answer` and keeps what was asked. */
function fakeFetch(answer: () => Response) {
  const calls: { url: string; init: Parameters<Fetch>[1] }[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, init })
    return answer()
  }
  return { fetch, calls }
}

const message = (content: unknown[]) => Response.json({ id: 'msg_1', type: 'message', role: 'assistant', content, stop_reason: 'end_turn' })

describe('askTitle', () => {
  it("asks the run's side model through the proxy's model route, the message in its tags, at low effort", async () => {
    const f = fakeFetch(() => message([{ type: 'thinking', thinking: 'a topic' }, { type: 'text', text: '  Best sellers by channel\n' }]))
    const title = await askTitle({ fetch: f.fetch, proxyUrl: PROXY }, 'claude-haiku-5-5', 'What sold best last week?', new AbortController().signal)
    expect(title).toBe('Best sellers by channel')
    expect(f.calls).toHaveLength(1)
    const { url, init } = f.calls[0]!
    expect(url).toBe(`${PROXY}/model/v1/messages`)
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01' })
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: TITLE_MAX_TOKENS,
      output_config: { effort: 'low' },
      system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: '<message>\nWhat sold best last week?\n</message>' }],
    })
  })

  it("joins the answer's text blocks and cuts it to the event's cap (the Worker cleans it)", async () => {
    const long = 'x'.repeat(TITLE_TEXT_MAX_CHARS + 50)
    const f = fakeFetch(() => message([{ type: 'text', text: long.slice(0, 100) }, { type: 'text', text: long.slice(100) }]))
    expect(await askTitle({ fetch: f.fetch, proxyUrl: PROXY }, 'm', 'q', new AbortController().signal)).toBe('x'.repeat(TITLE_TEXT_MAX_CHARS))
  })

  it.each([
    ['an answer with no text', () => message([]), 'empty'],
    ['an answer of blanks', () => message([{ type: 'text', text: ' \n ' }]), 'empty'],
    ['a body with no content', () => Response.json({ type: 'message' }), 'empty'],
    ['an answer cut at the token cap', () => Response.json({ type: 'message', content: [{ type: 'text', text: 'Best sellers by' }], stop_reason: 'max_tokens' }), 'unfinished'],
    ["the gate's refusal", () => Response.json({ error: 'over budget' }, { status: 429 }), '429'],
    ['an upstream error', () => new Response('nope', { status: 500 }), '500'],
  ])('%s gives no title (%s)', async (_, answer, code) => {
    const f = fakeFetch(answer)
    const err = await askTitle({ fetch: f.fetch, proxyUrl: PROXY }, 'm', 'q', new AbortController().signal).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TitleUnanswered)
    expect((err as TitleUnanswered).code).toBe(code)
  })

  it('passes the signal on, so a cut call ends', async () => {
    const cut = new AbortController()
    const fetch: Fetch = (_url, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
    const asked = askTitle({ fetch, proxyUrl: PROXY }, 'm', 'q', cut.signal)
    cut.abort(new Error('cut'))
    await expect(asked).rejects.toThrow('cut')
  })
})
