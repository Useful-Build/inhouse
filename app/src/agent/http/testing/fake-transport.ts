// Two `Transport`s over a fake `fetch` for the tests of one call each, with every request they sent.
import { Transport } from '../transport'

type Sent = { method: string; path: string; body: unknown }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** One that gives `answer` for each request, by its method, path and body; `sent` has the path with its query. */
export function fake(answer: (method: string, path: string, body: unknown) => { status: number; body: unknown }) {
  const sent: Sent[] = []
  const http = new Transport({
    origin: 'http://brand.test',
    fetch: async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body))
      sent.push({ method, path: url.pathname + url.search, body })
      const a = answer(method, url.pathname, body)
      return json(a.status, a.body)
    },
  })
  return { http, sent }
}

/** One that gives the same answer to every request. */
export function server(status: number, body: unknown) {
  const calls: Sent[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return json(status, body)
  }
  return { transport: new Transport({ fetch }), calls }
}
