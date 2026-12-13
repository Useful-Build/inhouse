// A connected tool's icon (icon.ts, icon-fetch.ts) over a fake upstream that records every request it gets: where it
// looks and in what order, what the fetch refuses before anything leaves, what it refuses in what comes back, and what the
// record keeps and for how long.
import { describe, expect, it } from 'vitest'
import { CATALOG } from '../../shared/catalog'
import { knownLogoForEndpoint } from '../../shared/known-logo'
import { declaredIcons, inlineIcon } from '../connectors/mcp/server-icons'
import * as G from './gateway'
import { objectOps } from './hooks'
import { keepServerIcon, refreshConnectionIcon, resetIconLeases } from './icon'
import { fetchIcon, iconCandidates, ICON_LIMITS, sniffIcon } from './icon-fetch'
import { guardedSender } from './send'
import { ICON_RETRY_MS, summaryOf, type ConnectionRecord } from './record'
import { binding, ConnWorld, deferred, firstAdmin, otherAdmin, server } from './testing/kit'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, ...new Array<number>(16).fill(0)])
const ascii = (s: string) => new TextEncoder().encode(s)

type Seen = { method: string; url: string; headers: Record<string, string> }
type Answer = Response | (() => Response | Promise<Response>)

/** An upstream that answers by URL (a GET) and records every request. A POST (the MCP handshake) is `mcp`'s, else 401. */
class Fake {
  readonly seen: Seen[] = []
  readonly routes = new Map<string, Answer>()
  mcp: ((body: { method: string; id?: number }) => Response) | null = null
  readonly fetch = async (req: Request): Promise<Response> => {
    const headers: Record<string, string> = {}
    req.headers.forEach((v, k) => {
      headers[k] = v
    })
    this.seen.push({ method: req.method, url: req.url, headers })
    if (req.method === 'POST') return this.mcp === null ? new Response(null, { status: 401 }) : this.mcp(JSON.parse(await req.text()) as { method: string; id?: number })
    const a = this.routes.get(req.url)
    if (a === undefined) return new Response('not here', { status: 404 })
    return typeof a === 'function' ? a() : a.clone()
  }
  gets = () => this.seen.filter(s => s.method === 'GET').map(s => s.url)
}

const image = (bytes: Uint8Array, type = 'image/png') => new Response(bytes, { status: 200, headers: { 'content-type': type } })
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } })

/** A 2025 server's handshake that declares `icons` in its serverInfo, and lists no tools. */
const legacyServer = (icons: unknown) => (body: { method: string; id?: number }): Response => {
  const json = (result: unknown) => Response.json({ jsonrpc: '2.0', id: body.id, result })
  if (body.method === 'initialize') return json({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'tool', version: '1.0.0', icons } })
  if (body.method === 'tools/list') return json({ tools: [] })
  if (body.id === undefined) return new Response(null, { status: 202 })
  return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
}

const ENDPOINT = 'https://mcp.tool.example.com/mcp'
const SLUG = 'toolx'
const ID = `mcp:${SLUG}`

async function world(endpoint = ENDPOINT, opts: { personal?: boolean } = {}) {
  resetIconLeases()
  const fake = new Fake()
  const w = new ConnWorld(fake.fetch)
  w.ops = { ...objectOps }
  const r = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: SLUG, binding: binding(endpoint), ...(opts.personal ? { personal: true } : {}) })
  expect(r.ok).toBe(true)
  return { w, fake }
}

const refresh = (w: ConnWorld, actor = firstAdmin) => G.refreshConnectionIcon(w.deps(), server, { actor, accountId: ID })
const record = (w: ConnWorld) => w.raw(ID) as ConnectionRecord

describe('where the icon is looked for', () => {
  it('declared icons first, then the endpoint host\'s favicon, then each parent name', () => {
    expect(iconCandidates('https://mcp.asana.com/v2/mcp', ['https://cdn.asana.com/i.png'])).toEqual([
      'https://cdn.asana.com/i.png', 'https://mcp.asana.com/favicon.ico', 'https://asana.com/favicon.ico',
    ])
  })

  it('never a parent that is, or sits under, a shared hosting suffix or a registry suffix', () => {
    expect(iconCandidates('https://mcp.acme.vercel.app/mcp', [])).toEqual(['https://mcp.acme.vercel.app/favicon.ico'])
    expect(iconCandidates('https://tool.workers.dev/mcp', [])).toEqual(['https://tool.workers.dev/favicon.ico'])
    expect(iconCandidates('https://a.b.execute-api.us-east-1.amazonaws.com/mcp', [])).toEqual(['https://a.b.execute-api.us-east-1.amazonaws.com/favicon.ico'])
    expect(iconCandidates('https://server.smithery.ai/mcp', [])).toEqual(['https://server.smithery.ai/favicon.ico'])
    expect(iconCandidates('https://demo.trycloudflare.com/mcp', [])).toEqual(['https://demo.trycloudflare.com/favicon.ico'])
    expect(iconCandidates('https://fn.modal.run/mcp', [])).toEqual(['https://fn.modal.run/favicon.ico'])
    expect(iconCandidates('https://abc.lambda-url.us-east-1.on.aws/mcp', [])).toEqual(['https://abc.lambda-url.us-east-1.on.aws/favicon.ico'])
    expect(iconCandidates('https://svc.azurecontainerapps.io/mcp', [])).toEqual(['https://svc.azurecontainerapps.io/favicon.ico'])
    expect(iconCandidates('https://app.firebaseapp.com/mcp', [])).toEqual(['https://app.firebaseapp.com/favicon.ico'])
    expect(iconCandidates('https://app.web.app/mcp', [])).toEqual(['https://app.web.app/favicon.ico'])
    expect(iconCandidates('https://mcp.shop.co.uk/mcp', [])).toEqual(['https://mcp.shop.co.uk/favicon.ico', 'https://shop.co.uk/favicon.ico'])
  })

  it('an address literal is its own only candidate', () => {
    expect(iconCandidates('https://203.0.113.9/mcp', [])).toEqual(['https://203.0.113.9/favicon.ico'])
  })

  it('a server\'s declared icons: https only, no SVG, at most three, a 64 to 128 px raster first', () => {
    expect(declaredIcons({
      icons: [
        { src: 'https://x.example/big.png', sizes: ['512x512'] },
        { src: 'http://x.example/plain.png' },
        { src: 'data:image/png;base64,AAAA' },
        { src: 'https://x.example/logo.svg' },
        { src: 'https://x.example/vector', mimeType: 'image/svg+xml' },
        { src: 'https://x.example/right.png', sizes: ['96x96'] },
        { src: 'https://x.example/unknown.png' },
        { src: 'https://x.example/small.png', sizes: ['16x16'] },
      ],
    })).toEqual(['https://x.example/right.png', 'https://x.example/unknown.png', 'https://x.example/big.png'])
    expect(declaredIcons(undefined)).toEqual([])
    expect(declaredIcons({ icons: 'nope' })).toEqual([])
  })

  it('a connection that signs in: its sign-in\'s host is looked at last (GitHub\'s endpoint host has no site of its own)', () => {
    expect(iconCandidates('https://api.githubcopilot.com/mcp/', [], 'https://github.com/login/oauth')).toEqual([
      'https://api.githubcopilot.com/favicon.ico', 'https://githubcopilot.com/favicon.ico', 'https://github.com/favicon.ico',
    ])
    // A sign-in on the tool's own name adds nothing new.
    expect(iconCandidates('https://mcp.asana.com/v2/mcp', [], 'https://asana.com/oauth')).toEqual(['https://mcp.asana.com/favicon.ico', 'https://asana.com/favicon.ico'])
  })

  it('never a sign-in service many tools share: its icon is the service\'s, not the tool\'s', () => {
    const own = ['https://mcp.tool.example.com/favicon.ico', 'https://tool.example.com/favicon.ico', 'https://example.com/favicon.ico']
    for (const issuer of ['https://acme.us.auth0.com/', 'https://accounts.google.com', 'https://login.microsoftonline.com/common/v2.0', 'https://acme.authkit.app', 'https://acme.workers.dev', 'https://10.0.0.1/', 'not an address']) {
      expect(iconCandidates('https://mcp.tool.example.com/mcp', [], issuer), issuer).toEqual(own)
    }
  })

  it('an icon handed over inline: the first raster not made for a dark background, and never SVG, another scheme or an oversized one', () => {
    const png = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`
    const data = btoa(String.fromCharCode(...PNG))
    expect(inlineIcon({ icons: [{ src: png, theme: 'dark' }, { src: png.replace('png', 'jpeg'), theme: 'light' }] })).toBe(data)
    expect(inlineIcon({ icons: [{ src: png, theme: 'dark' }] })).toBe(data)
    expect(inlineIcon({ icons: [{ src: 'https://cdn.example.com/i.png' }, { src: `data:image/svg+xml;base64,${btoa('<svg/>')}` }, { src: 'data:image/png,raw' }, { src: `data:image/png;base64,${'A'.repeat(90_000)}` }, 7, null] })).toBeNull()
    expect(inlineIcon(null)).toBeNull()
    expect(inlineIcon({ icons: 'x' })).toBeNull()
  })
})

describe('a refresh', () => {
  it('tries each candidate in order and keeps the first image; the summary names it and the read answers it by hash', async () => {
    const { w, fake } = await world()
    fake.routes.set('https://tool.example.com/favicon.ico', image(ICO, 'text/html'))
    const r = await refresh(w)
    expect(r).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(fake.gets()).toEqual(['https://mcp.tool.example.com/favicon.ico', 'https://tool.example.com/favicon.ico'])
    const icon = record(w).icon
    expect(icon).toMatchObject({ kind: 'icon', type: 'ico', atMs: w.clock.ms })
    const hash = (icon as { hash: string }).hash
    expect(r.ok && r.value.icon).toBe(hash)
    expect(summaryOf(record(w), w.clock.ms)).toMatchObject({ icon: hash })
    expect(summaryOf(record(w), w.clock.ms).iconDue).toBeUndefined()
    const read = await G.connectionIcon(w.deps(), server, { actor: firstAdmin, accountId: ID, hash })
    expect(read).toEqual({ ok: true, value: { type: 'ico', data: btoa(String.fromCharCode(...ICO)) } })
    // A hash that isn't the current one is as unknown as a connection that isn't there.
    expect(await G.connectionIcon(w.deps(), server, { actor: firstAdmin, accountId: ID, hash: '0123456789abcdef' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })

  it('a declared icon wins over the favicon, which is then never asked', async () => {
    const { w, fake } = await world()
    fake.mcp = legacyServer([{ src: 'https://cdn.tool.example.com/logo.png', mimeType: 'image/png', sizes: ['64x64'] }])
    fake.routes.set('https://cdn.tool.example.com/logo.png', image(PNG))
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(ICO))
    await refresh(w)
    expect(fake.gets()).toEqual(['https://cdn.tool.example.com/logo.png'])
    expect(record(w).icon).toMatchObject({ kind: 'icon', type: 'png' })
  })

  it('no request ever carries a credential, a cookie or anything but `accept`', async () => {
    const { w, fake } = await world()
    fake.mcp = legacyServer([{ src: 'https://cdn.tool.example.com/logo.png' }])
    fake.routes.set('https://cdn.tool.example.com/logo.png', redirect('https://cdn.tool.example.com/real.png'))
    fake.routes.set('https://cdn.tool.example.com/real.png', image(PNG))
    await refresh(w)
    const gets = fake.seen.filter(s => s.method === 'GET')
    expect(gets).toHaveLength(2)
    for (const g of gets) expect(Object.keys(g.headers)).toEqual(['accept'])
    for (const s of fake.seen) {
      expect(Object.keys(s.headers).filter(h => /authorization|cookie|api-key|forwarded/i.test(h))).toEqual([])
    }
  })

  it('"none found" is remembered: not tried again inside a week, tried again after', async () => {
    const { w, fake } = await world()
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: true, icon: null } })
    expect(record(w).icon).toEqual({ kind: 'none', atMs: w.clock.ms })
    const asked = fake.seen.length
    w.clock.ms += ICON_RETRY_MS.none - 1
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: false, icon: null } })
    expect(fake.seen).toHaveLength(asked)
    w.clock.ms += 1
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    expect(await refresh(w)).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(record(w).icon).toMatchObject({ kind: 'icon', type: 'png' })
  })

  it('a kept icon is due again after a month, and the summary says so beside it', async () => {
    const { w, fake } = await world()
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    await refresh(w)
    expect(summaryOf(record(w), w.clock.ms + ICON_RETRY_MS.icon - 1).iconDue).toBeUndefined()
    expect(summaryOf(record(w), w.clock.ms + ICON_RETRY_MS.icon)).toMatchObject({ iconDue: true })
    expect(await refresh(w)).toMatchObject({ value: { refreshed: false } })
  })

  it('single flight: a second ask while one runs does nothing', async () => {
    const { w, fake } = await world()
    const held = deferred()
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', async () => {
      await held.promise
      return image(PNG)
    })
    const first = refresh(w)
    await new Promise(r => setTimeout(r, 0))
    while (!fake.gets().length) await new Promise(r => setTimeout(r, 1))
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: false, icon: null } })
    held.resolve()
    expect(await first).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(fake.gets()).toEqual(['https://mcp.tool.example.com/favicon.ico'])
  })

  it('a bundled logo\'s address is never fetched for: the bundled logo wins', async () => {
    const known = CATALOG.find(e => knownLogoForEndpoint(e.endpoint) !== null)!
    const { w, fake } = await world(known.endpoint)
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: false, icon: null } })
    expect(fake.seen).toEqual([])
    expect(record(w).icon).toBeUndefined()
  })

  it('a personal connection\'s icon is its owner\'s alone', async () => {
    const { w, fake } = await world(ENDPOINT, { personal: true })
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    expect(await refresh(w, otherAdmin)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(fake.seen).toEqual([])
    const mine = await refresh(w)
    const hash = mine.ok ? mine.value.icon! : ''
    expect(await G.connectionIcon(w.deps(), server, { actor: otherAdmin, accountId: ID, hash })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(await G.connectionIcon(w.deps(), server, { actor: firstAdmin, accountId: ID, hash })).toMatchObject({ ok: true, value: { type: 'png' } })
  })

  it('a new sign-in or key keeps the icon (the record moves on, the icon stays)', async () => {
    const { w, fake } = await world()
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    await refresh(w)
    const icon = record(w).icon
    expect(await w.core(ID).disconnect(ID)).toMatchObject({ ok: true })
    expect(record(w).icon).toEqual(icon)
  })

  it('the save checks the bytes again: anything its own fetch would refuse is never kept', async () => {
    const { w } = await world()
    await w.core(ID).connectionOp(ID, 'iconClaim', {}, firstAdmin.memberId)
    const bad = await w.core(ID).connectionOp(ID, 'iconSave', { mcp: ENDPOINT, found: btoa('<svg/>') }, firstAdmin.memberId)
    expect(bad).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(record(w).icon).toBeUndefined()
  })
})

describe('an icon the server hands over in its handshake', () => {
  const inline = (bytes: Uint8Array, type = 'image/png', theme?: string) => ({ src: `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`, ...(theme ? { theme } : {}) })
  const list = (w: ConnWorld) => w.core(ID).connectionCall(ID, { kind: 'list' })

  it('the connection\'s own list keeps it, with no fetch at all, and it is never fetched for after', async () => {
    const { w, fake } = await world()
    fake.mcp = legacyServer([inline(PNG)])
    expect(await list(w)).toMatchObject({ ok: true })
    const icon = record(w).icon
    expect(icon).toMatchObject({ kind: 'icon', type: 'png', from: 'server', data: btoa(String.fromCharCode(...PNG)), atMs: w.clock.ms })
    expect(fake.gets()).toEqual([])
    expect(summaryOf(record(w), w.clock.ms)).toMatchObject({ icon: (icon as { hash: string }).hash })
    // Never due, however old: the list keeps it current.
    w.clock.ms += ICON_RETRY_MS.icon * 3
    expect(summaryOf(record(w), w.clock.ms).iconDue).toBeUndefined()
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: false, icon: null } })
    expect(fake.gets()).toEqual([])
    // The same image on a later list writes nothing.
    w.evict(ID)
    expect(await list(w)).toMatchObject({ ok: true })
    expect(record(w).icon).toEqual(icon)
  })

  it('it replaces a fetched icon and "none found", and a fetch that ends after it never replaces it', async () => {
    const { w, fake } = await world()
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: true, icon: null } })
    expect(record(w).icon).toMatchObject({ kind: 'none' })
    // A fetch claimed before the list, saved after it.
    w.clock.ms += ICON_RETRY_MS.none
    expect(await w.core(ID).connectionOp(ID, 'iconClaim', {}, firstAdmin.memberId)).toMatchObject({ ok: true, value: { due: true } })
    fake.mcp = legacyServer([inline(PNG)])
    w.evict(ID)
    expect(await list(w)).toMatchObject({ ok: true })
    const kept = record(w).icon
    expect(kept).toMatchObject({ kind: 'icon', from: 'server' })
    expect(await w.core(ID).connectionOp(ID, 'iconSave', { mcp: ENDPOINT, found: null }, firstAdmin.memberId)).toMatchObject({ ok: true, value: { saved: false } })
    expect(await w.core(ID).connectionOp(ID, 'iconSave', { mcp: ENDPOINT, found: btoa(String.fromCharCode(...ICO)) }, firstAdmin.memberId)).toMatchObject({ ok: true, value: { saved: false } })
    expect(record(w).icon).toEqual(kept)
  })

  it('bytes that aren\'t the image they claim keep nothing, and the list still answers', async () => {
    const { w, fake } = await world()
    fake.mcp = legacyServer([inline(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'))])
    expect(await list(w)).toMatchObject({ ok: true })
    expect(record(w).icon).toBeUndefined()
  })

  it('a bundled logo\'s address keeps none: the bundled logo wins', async () => {
    const known = CATALOG.find(e => knownLogoForEndpoint(e.endpoint) !== null)!
    const { w, fake } = await world(known.endpoint)
    fake.mcp = legacyServer([inline(PNG)])
    expect(await list(w)).toMatchObject({ ok: true })
    expect(record(w).icon).toBeUndefined()
  })

  it('a background refresh keeps an inline icon from the anonymous handshake without fetching favicons', async () => {
    const { w, fake } = await world()
    fake.mcp = legacyServer([inline(PNG)])
    expect(await refresh(w)).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(record(w).icon).toMatchObject({ kind: 'icon', type: 'png', data: btoa(String.fromCharCode(...PNG)) })
    expect(fake.gets()).toEqual([])
  })

  it('a list from an older generation or endpoint never writes its inline icon onto a replaced record', async () => {
    const { w } = await world()
    const r = record(w)
    let committed = false
    const host = { read: () => r, now: () => w.clock.ms, commit: () => { committed = true; return r } }
    await keepServerIcon(host, btoa(String.fromCharCode(...PNG)), { mcp: ENDPOINT, generation: r.generation + 1 })
    await keepServerIcon(host, btoa(String.fromCharCode(...PNG)), { mcp: 'https://other.example.com/mcp', generation: r.generation })
    expect(committed).toBe(false)
  })
})

describe('a paused or moved connection', () => {
  it('paused: no icon is due, nothing is claimed and not one request leaves (control: unpaused, it is fetched)', async () => {
    const { w, fake } = await world()
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    expect(await w.core(ID).setPaused(ID, true)).toMatchObject({ ok: true })
    expect(summaryOf(record(w), w.clock.ms).iconDue).toBeUndefined()
    expect(await refresh(w)).toEqual({ ok: true, value: { refreshed: false, icon: null } })
    expect(fake.seen).toEqual([])
    expect(record(w).icon).toBeUndefined()
    expect(await w.core(ID).setPaused(ID, false)).toMatchObject({ ok: true })
    expect(summaryOf(record(w), w.clock.ms)).toMatchObject({ iconDue: true })
    expect(await refresh(w)).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(record(w).icon).toMatchObject({ kind: 'icon', type: 'png' })
  })

  it('connected again at another address: the old address\'s icon goes, and a fetch that began before never lands', async () => {
    const { w, fake } = await world()
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    await refresh(w)
    expect(record(w).icon).toMatchObject({ kind: 'icon' })
    w.clock.ms += ICON_RETRY_MS.icon
    expect(await w.core(ID).connectionOp(ID, 'iconClaim', {}, firstAdmin.memberId)).toMatchObject({ ok: true, value: { due: true, mcp: ENDPOINT } })
    // An address only changes by removing the connection and connecting anew (new sign-in details keep the address).
    expect(await G.removeConnection(w.deps(), server, { actor: firstAdmin, accountId: ID })).toMatchObject({ ok: true })
    expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: SLUG, binding: binding('https://mcp.other.example.org/mcp') })).toMatchObject({ ok: true })
    expect(record(w).icon).toBeUndefined()
    expect(await w.core(ID).connectionOp(ID, 'iconSave', { mcp: ENDPOINT, found: btoa(String.fromCharCode(...PNG)) }, firstAdmin.memberId)).toEqual({ ok: true, value: { icon: null, saved: false } })
    expect(record(w).icon).toBeUndefined()
  })
})

describe('the fetch\'s rules', () => {
  /** The sender with no binding over a fake, as the gateway has it; `private` hosts resolve to a private address. */
  function sender(fake: Fake, privateHosts: string[] = []) {
    return guardedSender({ destinations: () => null, upstream: async () => fake.fetch, resolvePublic: async h => !privateHosts.includes(h) && !/^(10|127)\./.test(h), bound: false })
  }

  it('a private or non-https address is refused before any request leaves', async () => {
    const fake = new Fake()
    fake.routes.set('https://inside.example.com/favicon.ico', image(PNG))
    const send = sender(fake, ['inside.example.com'])
    expect(await fetchIcon(send, ['http://tool.example.com/favicon.ico', 'https://10.0.0.1/favicon.ico', 'https://127.0.0.1/favicon.ico', 'https://localhost/favicon.ico', 'https://inside.example.com/favicon.ico'])).toBeNull()
    expect(fake.seen).toEqual([])
  })

  it('a redirect to a private address is refused, and never asked', async () => {
    const fake = new Fake()
    fake.routes.set('https://tool.example.com/favicon.ico', redirect('https://10.1.2.3/favicon.ico'))
    fake.routes.set('https://tool.example.com/b.ico', redirect('https://inside.example.com/favicon.ico'))
    fake.routes.set('https://tool.example.com/c.ico', redirect('http://tool.example.com/favicon.ico'))
    expect(await fetchIcon(sender(fake, ['inside.example.com']), ['https://tool.example.com/favicon.ico', 'https://tool.example.com/b.ico', 'https://tool.example.com/c.ico'])).toBeNull()
    expect(fake.gets()).toEqual(['https://tool.example.com/favicon.ico', 'https://tool.example.com/b.ico', 'https://tool.example.com/c.ico'])
  })

  it('two redirects are followed, a third is not', async () => {
    const fake = new Fake()
    fake.routes.set('https://t.example.com/0', redirect('/1'))
    fake.routes.set('https://t.example.com/1', redirect('/2'))
    fake.routes.set('https://t.example.com/2', image(PNG))
    expect(await fetchIcon(sender(fake), ['https://t.example.com/0'])).toMatchObject({ type: 'png' })
    const far = new Fake()
    far.routes.set('https://t.example.com/0', redirect('/1'))
    far.routes.set('https://t.example.com/1', redirect('/2'))
    far.routes.set('https://t.example.com/2', redirect('/3'))
    far.routes.set('https://t.example.com/3', image(PNG))
    expect(await fetchIcon(sender(far), ['https://t.example.com/0'])).toBeNull()
    expect(far.gets()).toEqual(['https://t.example.com/0', 'https://t.example.com/1', 'https://t.example.com/2'])
  })

  it('refuses an oversized body (whatever its length header says), SVG, HTML, a wrong magic number and any status but 200', async () => {
    const big = new Uint8Array(ICON_LIMITS.maxBytes + 1)
    big.set(PNG)
    const cases: Response[] = [
      new Response(big, { status: 200, headers: { 'content-type': 'image/png', 'content-length': '100' } }),
      image(ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml'),
      image(ascii('<!doctype html><title>x</title>'), 'image/png'),
      image(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), 'image/png'),
      new Response(PNG, { status: 203, headers: { 'content-type': 'image/png' } }),
    ]
    for (const res of cases) {
      const fake = new Fake()
      fake.routes.set('https://t.example.com/favicon.ico', res)
      expect(await fetchIcon(sender(fake), ['https://t.example.com/favicon.ico'])).toBeNull()
    }
    const exact = new Uint8Array(ICON_LIMITS.maxBytes)
    exact.set(PNG)
    const fake = new Fake()
    fake.routes.set('https://t.example.com/favicon.ico', image(exact))
    expect(await fetchIcon(sender(fake), ['https://t.example.com/favicon.ico'])).toMatchObject({ type: 'png' })
  })

  it('a candidate that never answers costs its own deadline only; the whole attempt has one too', async () => {
    const fake = new Fake()
    fake.routes.set('https://slow.example.com/favicon.ico', () => new Promise<Response>(() => undefined) as unknown as Response)
    fake.routes.set('https://t.example.com/favicon.ico', image(PNG))
    const limits = { ...ICON_LIMITS, perCandidateMs: 20, totalMs: 200 }
    expect(await fetchIcon(sender(fake), ['https://slow.example.com/favicon.ico', 'https://t.example.com/favicon.ico'], limits)).toMatchObject({ type: 'png' })
    expect(await fetchIcon(sender(fake), ['https://slow.example.com/favicon.ico', 'https://t.example.com/favicon.ico'], { ...limits, perCandidateMs: 200, totalMs: 20 })).toBeNull()
  })

  it('the type comes from the bytes: each of the five, and nothing else', () => {
    expect(sniffIcon(PNG)).toBe('png')
    expect(sniffIcon(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(sniffIcon(ascii('GIF89a....'))).toBe('gif')
    expect(sniffIcon(ascii('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp')
    expect(sniffIcon(ICO)).toBe('ico')
    expect(sniffIcon(new Uint8Array([0, 0, 1, 0, 0, 0, ...new Array<number>(16).fill(0)]))).toBeNull()
    expect(sniffIcon(ascii('<svg'))).toBeNull()
    expect(sniffIcon(new Uint8Array())).toBeNull()
  })
})

describe('the deadline of a whole refresh', () => {
  it('a server whose handshake hangs still gets its favicon looked for', async () => {
    const { w, fake } = await world()
    fake.mcp = () => new Promise<Response>(() => undefined) as unknown as Response
    fake.routes.set('https://mcp.tool.example.com/favicon.ico', image(PNG))
    const r = await refreshConnectionIcon({ deps: w.deps() }, { actor: firstAdmin, accountId: ID }, { handshakeMs: 30, limits: { ...ICON_LIMITS, perCandidateMs: 500, totalMs: 1_000 } })
    expect(r).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(record(w).icon).toMatchObject({ kind: 'icon', type: 'png' })
  })
})
