// The client error reporter's log line (worker/client-error.ts). A report is free text from a browser: its
// message and stack can quote what was on screen (a customer's name, an order note, a file name, a chat line), which the
// scrubber's patterns don't catch. Ways it could fail, written down first:
//  1. the report's message reaches Workers Logs;
//  2. a stack's header line (`TypeError: <message>`) or any other non-frame line reaches it;
//  3. a frame keeps its URL's query string;
//  4. what an operator needs is lost: the kind, the release, the page path, the error's name, the code locations.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportClientError } from './routes.ts'

const CANARY = 'CANARY-customer-name-7f3a'
let ip = 0

async function logged(report: Record<string, unknown>): Promise<Record<string, unknown>> {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await reportClientError(new Request('https://brand.example/api/client-error', {
    method: 'POST', body: JSON.stringify(report), headers: { 'CF-Connecting-IP': `198.51.100.${++ip}` },
  }))
  expect(res.status).toBe(204)
  const lines = error.mock.calls.map(([line]) => line as Record<string, unknown>).filter(l => l.event === 'client_error')
  expect(lines).toHaveLength(1)
  return lines[0]!
}

afterEach(() => vi.restoreAllMocks())

describe('client_error log line', () => {
  it('carries no message or stack text, only the name and the code locations (failures 1, 2, 4)', async () => {
    const line = await logged({
      message: `Unexpected token in JSON at position 3: "${CANARY}"`,
      stack: [
        `SyntaxError: Unexpected token in JSON at position 3: "${CANARY}"`,
        `    and the order note said ${CANARY}`,
        '    at JSON.parse (<anonymous>)',
        '    at parseNote (https://brand.example/assets/index-abc123.js:1:2345)',
        '    at https://brand.example/assets/index-abc123.js:2:10',
        `    at ${CANARY} said hello (https://brand.example/assets/index-abc123.js:3:4)`,
        'parseNote@https://brand.example/assets/index-abc123.js:1:2345',
      ].join('\n'),
      url: 'https://brand.example/chats/c1?q=secret#frag',
      release: 'abc123',
      kind: 'error',
    })
    expect(JSON.stringify(line)).not.toContain(CANARY)
    expect(line).toMatchObject({ event: 'client_error', kind: 'error', release: 'abc123', url: 'https://brand.example/chats/c1', name: 'SyntaxError' })
    expect(line.frames).toEqual([
      'at parseNote (https://brand.example/assets/index-abc123.js:1:2345)',
      'at https://brand.example/assets/index-abc123.js:2:10',
      'parseNote@https://brand.example/assets/index-abc123.js:1:2345',
    ])
    expect(line).not.toHaveProperty('message')
    expect(line).not.toHaveProperty('stack')
  })
  it("a frame's URL loses its query string (failure 3)", async () => {
    const line = await logged({ stack: 'Error: x\n    at f (https://brand.example/a.js?token=abc:1:2)', kind: 'rejection' })
    expect(line.frames).toEqual(['at f (https://brand.example/a.js:1:2)'])
    expect(line.name).toBe('Error')
  })
  it("keeps only frames on the page's own http(s) origin: a message line shaped like a frame doesn't survive", async () => {
    const line = await logged({
      stack: [
        'Error: x',
        '    at x (note:Jane_Smith:1:2)',
        '    at y (https://other.example/evil.js:1:2)',
        'z@note:Jane_Smith:3:4',
        '    at ok (https://brand.example/assets/a.js:5:6)',
      ].join('\n'),
      kind: 'error',
    })
    expect(JSON.stringify(line)).not.toContain('Jane_Smith')
    expect(line.frames).toEqual(['at ok (https://brand.example/assets/a.js:5:6)'])
  })
  it('a report with no stack logs no name and no frames', async () => {
    const line = await logged({ message: CANARY, kind: 'boundary' })
    expect(JSON.stringify(line)).not.toContain(CANARY)
    expect(line).toMatchObject({ kind: 'boundary', name: 'unknown', frames: [] })
  })
})

describe('client_error trace context', () => {
  const trace = {
    req: 'req-7f3a', route: '#/chats/:id', label: 'could-not-follow-the-answer-being-written', code: 'offline',
    crumbs: [
      { k: 'route', t: 1_800_000_000_000, p: '#/chats/:id' },
      { k: 'socket.close', t: 1_800_000_001_000, n: 1006 },
      { k: 'run.started', t: 1_800_000_002_000, id: 'r_ABC123' },
      { k: 'fetch.fail', t: 1_800_000_003_000, n: 503, p: '/api/chats/:id/turns' },
    ],
  }

  async function status(body: unknown): Promise<number> {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await reportClientError(new Request('https://brand.example/api/client-error', {
      method: 'POST', body: JSON.stringify(body), headers: { 'CF-Connecting-IP': `198.51.100.${++ip}` },
    }))
    return res.status
  }

  it('logs the request id, route, label, code and breadcrumbs beside the allowlisted fields', async () => {
    const line = await logged({ kind: 'failure', stack: 'Error: x\n    at f (https://brand.example/a.js:1:2)', url: 'https://brand.example/', release: 'abc123', trace })
    expect(line).toMatchObject({ kind: 'failure', release: 'abc123', ...trace })
    expect(line).not.toHaveProperty('message')
  })

  it('still takes a report without a trace (an older tab)', async () => {
    const line = await logged({ kind: 'error', release: 'abc123' })
    expect(line).not.toHaveProperty('crumbs')
  })

  it.each(['failure', 'attach', 'no-attach'])('takes the new report kind %s', async kind => {
    expect((await logged({ kind, trace: { crumbs: [] } })).kind).toBe(kind)
  })

  it('refuses a trace with a key it does not name, at any level', async () => {
    expect(await status({ kind: 'error', trace: { ...trace, message: CANARY } })).toBe(400)
    expect(await status({ kind: 'error', trace: { ...trace, crumbs: [{ k: 'route', t: 1, title: CANARY }] } })).toBe(400)
    expect(await status({ kind: 'error', note: CANARY })).toBe(400)
  })

  it('refuses a crumb kind, an id or a path that is not ours, and a text where a number goes', async () => {
    const bad = (crumb: Record<string, unknown>) => status({ kind: 'error', trace: { crumbs: [{ k: 'route', t: 1, ...crumb }] } })
    expect(await bad({ k: 'chat.title' })).toBe(400)
    expect(await bad({ id: `Q3 plan for ${CANARY}` })).toBe(400)
    expect(await bad({ p: '/api/files/Quarterly Plan.pdf?token=1' })).toBe(400)
    expect(await bad({ n: 'offline' })).toBe(400)
    expect(await bad({ n: 70_000 })).toBe(400)
    expect(await bad({ t: -1 })).toBe(400)
    expect(await status({ kind: 'error', trace: { crumbs: [], label: 'could not follow' } })).toBe(400)
  })

  it('refuses more than 10 breadcrumbs and an id or route over its size', async () => {
    const crumb = { k: 'refetch', t: 1 }
    expect(await status({ kind: 'error', trace: { crumbs: Array.from({ length: 10 }, () => crumb) } })).toBe(204)
    expect(await status({ kind: 'error', trace: { crumbs: Array.from({ length: 11 }, () => crumb) } })).toBe(400)
    expect(await status({ kind: 'error', trace: { crumbs: [], req: 'a'.repeat(65) } })).toBe(400)
    expect(await status({ kind: 'error', trace: { crumbs: [], route: `#/${'a'.repeat(100)}` } })).toBe(400)
  })

  it('still refuses a body over 8 KB with a trace in it (the route turns the Worker\'s 413 into its `invalid`, reason `too_large`)', async () => {
    expect(await status({ kind: 'error', message: 'x'.repeat(9 * 1024), trace })).toBe(400)
  })
})
