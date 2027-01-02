// Known-server manifests: matched by the exact endpoint, never the origin. Ways it could go wrong:
// a manifest for one endpoint applied to another path, port or scheme on its origin; an entry that isn't an exact href.
import { describe, expect, it } from 'vitest'
import { FIXTURE_DOMAIN } from '../../../../test/upstreams/mcp/wire'
import { CATALOG, SIGN_IN_ONLY_ENDPOINTS } from '../../../../shared/catalog'
import { HTTPS_ADDRESS } from '../../../index/schemas'
import { KIND_ACTIONS } from '../../../../shared/contract/today-actions'
import { resourceCovers } from '../../../connections/destinations'
import { FIXTURE_MANIFESTS } from './fixtures'
import { alwaysAsks, isBulk, loadManifests, manifestFor, MANIFESTS, requiresSignIn, toolLinksOf, spendOf } from './index'
import { isLinkHost, isLinkHostEntry, TOOL_LINK_HOSTS_MAX, TOOL_LINKS_MAX } from '../../../../shared/protocol/tool-links'
import { classes, type McpManifest } from './types'
import { GORGIAS_MANIFEST } from './gorgias'
import { KLAVIYO_MANIFEST } from './klaviyo'
import { LINEAR_MANIFEST } from './linear'
import { PAYPAL_MANIFEST } from './paypal'
import { SHIPBOB_MANIFEST } from './shipbob'

describe('manifestFor', () => {
  const list: McpManifest[] = [{ endpoint: 'https://mcp.example.com/mcp', settings: { plain_tools: 'yes' }, tools: {} }]

  it('matches the exact endpoint (in its one spelling) and nothing else on its origin', () => {
    expect(manifestFor('https://mcp.example.com/mcp', list)?.settings).toEqual({ plain_tools: 'yes' })
    expect(manifestFor('https://MCP.example.com:443/mcp', list)?.settings).toEqual({ plain_tools: 'yes' })
    for (const other of ['https://mcp.example.com/mcp2', 'https://mcp.example.com/', 'https://mcp.example.com:8443/mcp', 'http://mcp.example.com/mcp', 'https://mcp.example.com/mcp/', 'not a url']) {
      expect(manifestFor(other, list), other).toBeNull()
    }
  })

  it('every listed manifest\'s review is well formed: rules compile, a policy shows only what is hidden, scopes are scope tokens', () => {
    for (const m of [...MANIFESTS, ...FIXTURE_MANIFESTS]) {
      const ruleSets = [m.rules ?? {}, ...Object.values(m.policies ?? {}).map(p => p.rules ?? {})]
      for (const set of ruleSets) for (const rules of Object.values(set)) for (const r of Object.values(rules)) expect(() => new RegExp(typeof r === 'string' ? r : r.pattern)).not.toThrow()
      for (const policy of Object.values(m.policies ?? {})) for (const n of policy.shows) expect(m.hidden ?? []).toContain(n)
      for (const s of [...(m.scopes ?? []), ...Object.values(m.policies ?? {}).flatMap(p => p.scopes)]) expect(s).toMatch(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/)
      if (m.resource !== undefined) expect(HTTPS_ADDRESS.test(m.resource)).toBe(true)
      // A fixed argument is never also a rule's: the hub sets it, so a rule on it would only test the hub's own value.
      for (const [tool, args] of Object.entries(m.fixed ?? {})) for (const k of Object.keys(args)) for (const set of ruleSets) expect(Object.hasOwn(set[tool] ?? {}, k)).toBe(false)
    }
  })

  it('every listed manifest names an exact https endpoint in its one spelling, with bounded settings', () => {
    for (const m of [...MANIFESTS, ...FIXTURE_MANIFESTS]) {
      expect(m.endpoint).toBe(new URL(m.endpoint).href)
      expect(HTTPS_ADDRESS.test(m.endpoint)).toBe(true)
      expect(Object.keys(m.settings).length).toBeLessThanOrEqual(20)
    }
  })
})

describe('loadManifests', () => {
  it('a deployable build knows only the reviewed servers: the fixtures\' manifests load only where the test seam is on (the e2e spec proves the test bundle)', async () => {
    // This project compiles `__INHOUSE_HUB_TEST__` false, as the deployable hub does.
    expect(await loadManifests()).toEqual([...MANIFESTS])
    expect(MANIFESTS.map(m => m.endpoint)).toEqual(['https://mcp.slack.com/mcp', ...CATALOG.map(e => e.endpoint)])
    for (const m of MANIFESTS) expect(m.endpoint).not.toContain(FIXTURE_DOMAIN)
  })
})

// Ways it could go wrong, written first: a review names a file key with no host to fetch it from (or a host with no
// key), so nothing is saved and nothing says why; a host is a pattern, an address or one of the server's own, so a
// result could point the product's fetch somewhere the review never read.
describe('where a server\'s pictures and videos are', () => {
  it('a review that names file keys names their hosts too: bare lower-case DNS names, never a pattern, an address or the endpoint\'s own host', () => {
    for (const m of [...MANIFESTS, ...FIXTURE_MANIFESTS]) {
      expect(m.mediaHosts === undefined, m.endpoint).toBe(m.mediaFields === undefined)
      if (m.mediaDone !== undefined) expect(m.mediaFields, m.endpoint).toBeDefined()
      if (m.mediaHosts === undefined || m.mediaFields === undefined) continue
      expect(m.mediaHosts.length, m.endpoint).toBeGreaterThan(0)
      expect(m.mediaHosts.length, m.endpoint).toBeLessThanOrEqual(16)
      for (const h of m.mediaHosts) {
        expect(h, m.endpoint).toMatch(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/)
        expect(h, m.endpoint).not.toBe(new URL(m.endpoint).hostname)
      }
      expect(Object.keys(m.mediaFields).length, m.endpoint).toBeGreaterThan(0)
      for (const keys of Object.values(m.mediaFields)) {
        expect(keys.length, m.endpoint).toBeGreaterThan(0)
        for (const k of keys) expect(k, m.endpoint).toMatch(/^[A-Za-z0-9_]{1,64}(?:\.[A-Za-z0-9_]{1,64}){0,3}$/)
      }
      // A finished status is only for a read whose file keys are named, and is a plain word.
      for (const [tool, done] of Object.entries(m.mediaDone ?? {})) {
        expect(Object.hasOwn(m.mediaFields, tool), `${m.endpoint} ${tool}`).toBe(true)
        expect(done, `${m.endpoint} ${tool}`).toMatch(/^[a-z_]{1,32}$/)
      }
    }
  })

  it("only Higgsfield's review names any: its two storage hosts, the full file's path on the four reads that answer for a run or a job, and the finished status on the two job reads", () => {
    expect(MANIFESTS.filter(m => m.mediaHosts !== undefined).map(m => m.endpoint)).toEqual(['https://mcp.higgsfield.ai/mcp'])
    // It classes no tool and sets nothing else: connected by its address, each tool's own hint holds as before.
    expect(manifestFor('https://mcp.higgsfield.ai/mcp')).toEqual({
      endpoint: 'https://mcp.higgsfield.ai/mcp', settings: {}, tools: {}, linkHosts: ['higgsfield.ai'],
      mediaHosts: ['prod-ai-cmo.s3.amazonaws.com', 'd8j0ntlcm91z4.cloudfront.net'],
      mediaFields: { ads_studio_run_progress: ['full_url'], ads_studio_get_run: ['full_url'], job_status: ['results.rawUrl'], jobs_wait: ['result_url'] },
      mediaDone: { job_status: 'completed', jobs_wait: 'completed' },
      spends: expect.any(Object),
    })
  })

  it("only Higgsfield's review names tools that spend: the three with a price of their own, each by its quote's read, and the rest unpriced", () => {
    // Spend credits, that is: the tools that move real money are the next test's. Linear bills credits too, for each
    // automation run and each pull request review, with no quote to price one (this test's name is from before its review).
    // Making or changing an automation is one too: a yes to it covers every run it then starts by itself.
    expect(MANIFESTS.filter(m => Object.values(m.spends ?? {}).some(s => !s.money)).map(m => m.endpoint)).toEqual(['https://mcp.linear.app/mcp', 'https://mcp.higgsfield.ai/mcp'])
    expect(LINEAR_MANIFEST.spends).toEqual(Object.fromEntries([
      ...['CreateAutomation', 'UpdateAutomation', 'EditAutomation'].map(n => [n, { makes: 'other', maybe: true }]),
      ...['RunAutomation', 'RerunPullRequestReview'].map(n => [n, { makes: 'other' }]),
    ]))
    const { generate_image, generate_video, generate_audio, ...others } = manifestFor('https://mcp.higgsfield.ai/mcp')!.spends!
    const rest = Object.fromEntries(Object.entries(others).filter(([, s]) => !s.money))
    expect([generate_image, generate_video, generate_audio]).toEqual([
      { makes: 'image', quotedBy: 'estimate_image_cost' }, { makes: 'video', quotedBy: 'estimate_video_cost' }, { makes: 'audio', quotedBy: 'estimate_audio_cost' },
    ])
    expect(Object.keys(rest)).toEqual(expect.arrayContaining(['generate_image_batch', 'upscale_video', 'gpu_rent', 'apps_invoke',
      'generate_3d', 'scene_builder_3d_generate_angles', 'scene_builder_3d_generate_video', 'marketing_studio_v2_create', 'create_voice_from_confirmed_audio']))
    for (const [name, s] of Object.entries(rest)) expect(s, name).toEqual({ makes: 'other' })
    // The reads that price or follow a job never ask.
    for (const name of ['estimate_image_cost', 'job_status', 'jobs_wait', 'constructor']) expect(spendOf(manifestFor('https://mcp.higgsfield.ai/mcp'), name), name).toBeNull()
  })

  it('the tools that move real money are these, and every tool named to spend is one its review classed, never as a read', () => {
    const moves = Object.fromEntries(MANIFESTS.map(m => [m.endpoint, Object.entries(m.spends ?? {}).filter(([, s]) => s.money).map(([name]) => name)] as const).filter(([, names]) => names.length > 0))
    expect(moves).toEqual({
      'https://mcp.higgsfield.ai/mcp': ['confirm_billing_purchase', 'renew_trial_auto_renewal', 'meta_ads_write'],
      'https://mcp.stripe.com/': ['send_money', 'transfer_money', 'convert_currency', 'stripe_api_write', 'stripe_analytics'],
      'https://mcp.paypal.com/mcp': ['pay_order', 'checkout_cart', 'create_refund', 'accept_dispute_claim'],
      'https://api.loopreturns.com/mcp': ['process-return-tool'],
      'https://api.shipbob.com/developer-api/mcp': ['orders-create-order'],
    })
    for (const m of MANIFESTS) {
      for (const [name, s] of Object.entries(m.spends ?? {})) {
        // Real money has no quote to price it.
        if (s.money) expect(s, name).toEqual({ makes: 'other', money: true, ...(name === 'stripe_analytics' ? { billed: true } : {}) })
        if (Object.keys(m.tools).length > 0) expect(['write', 'send', 'destructive'], `${m.endpoint} ${name}`).toContain(m.tools[name])
      }
    }
  })
})

describe('the catalog\'s manifests', () => {
  it('each catalog entry has exactly one manifest, for exactly its endpoint, with no settings; a closed entry and Linear class no tool', () => {
    for (const e of CATALOG) {
      const matches = MANIFESTS.filter(m => m.endpoint === e.endpoint)
      expect(matches, e.key).toHaveLength(1)
      expect(manifestFor(e.endpoint), e.key).toBe(matches[0])
      expect(matches[0]!.settings, e.key).toEqual({})
      // Classed from the vendor's own whole tool list, Linear too since its live list was read (this test's name is from
      // before that). A closed entry is never connected; Higgsfield's docs name no whole list, and a partial one would
      // make every tool it misses ask, so the server's own hints hold there.
      const unreviewed = e.closed !== undefined || e.key === 'higgsfield'
      expect(Object.keys(matches[0]!.tools).length === 0, e.key).toBe(unreviewed)
      // The nightly check reads the catalog's resource; the sign-in takes it because it covers the endpoint, or because
      // the manifest pins it.
      if (e.resource !== undefined) expect(resourceCovers(e.resource, e.endpoint) || matches[0]!.resource === e.resource, e.key).toBe(true)
    }
  })

  it('no tool a review classes a read is named for a change: its verb never creates, changes, sends, spends or deletes', () => {
    const CHANGES = new Set(['create', 'update', 'delete', 'remove', 'send', 'post', 'patch', 'put', 'cancel', 'publish', 'submit', 'pay', 'refund', 'merge', 'schedule', 'set', 'add', 'move', 'restore', 'upload', 'bulk', 'write', 'transfer', 'convert', 'checkout', 'accept', 'apply', 'reply', 'archive', 'enable', 'disable', 'trigger', 'run', 'refresh', 'clone', 'spawn', 'connect', 'save', 'edit', 'share', 'unshare', 'retire', 'resolve', 'mark', 'pin', 'prepare', 'rerun', 'upsert'])
    for (const m of MANIFESTS) {
      for (const [name, cls] of Object.entries(m.tools)) {
        if (cls !== 'read') continue
        // A vendor's prefix is stripped, so a generic dispatcher (`stripe_api_write`, `cio_write_api`) shows its verb, as
        // does a tool named by its area first (ShipBob's `orders-cancel-order-by-orderid`). A PascalCase name (Linear's
        // `DeleteIssue`) is split at its capitals.
        const verb = name.replace(/^(mailchimp_|notion-calendar-|notion-|stripe_api_|cio_|(?:orders|products|inventory-history|inventory|receiving|returns|billing|tracking|channels|locations|webhooks)-)/, '').split(/[_-]|(?<=[a-z])(?=[A-Z])/)[0]!.toLowerCase()
        expect(CHANGES.has(verb), `${m.endpoint} ${name}`).toBe(false)
      }
    }
  })

  it("a tool the vendor marks read-only but that makes a sign-in link, or returns a config or secret that can hold a credential, asks", () => {
    const asks = (m: McpManifest, names: string[]) => { for (const n of names) expect(m.tools[n], `${m.endpoint} ${n}`).toBe('write') }
    asks(GORGIAS_MANIFEST, ['request_app_authentication', 'list_integrations', 'get_integration', 'list_http_integrations', 'get_http_integration'])
    asks(KLAVIYO_MANIFEST, ['get_agent_secret', 'get_agent_secrets', 'get_secrets_for_agent_tool'])
    // A webhook's address can carry a credential in its query.
    asks(SHIPBOB_MANIFEST, ['webhooks-get-webhook'])
  })

  it('classes() refuses a name in two lists, so a write can never also be a read', () => {
    expect(() => classes({ read: ['a'], write: ['a'] })).toThrow('a is classed twice')
    expect(classes({ read: ['a'], send: ['b'] })).toEqual({ a: 'read', b: 'send' })
  })

  it('a manifest pins a resource only for a reviewed server that needs it pinned (Slack\'s); a covering one needs none (Airtable\'s)', () => {
    const named = MANIFESTS.filter(m => m.resource !== undefined).map(m => [m.endpoint, m.resource])
    expect(named).toEqual([['https://mcp.slack.com/mcp', 'https://mcp.slack.com'], ['https://mcp.triplewhale.com/v1/mcp', 'https://mcp.triplewhale.com/sse']])
    // Triple Whale's metadata names its older SSE address, which doesn't cover this endpoint: only the pin lets it in.
    expect(resourceCovers('https://mcp.triplewhale.com/sse', 'https://mcp.triplewhale.com/v1/mcp')).toBe(false)
  })

  it("Triple Whale's sign-in asks only its read scope and renewal, never `amb:write`, and its one SQL tool asks", () => {
    const m = manifestFor('https://mcp.triplewhale.com/v1/mcp')
    expect(m?.scopes).toEqual(['moby:read', 'offline_access'])
    expect(m?.tools['run-sql']).toBe('write')
  })

  it('Xero\'s sign-in asks only reads: no `accounting.settings`, every other scope a `.read`, plus sign-in and renewal', () => {
    const scopes = manifestFor('https://mcp.xero.com/mcp')?.scopes ?? []
    expect(scopes).not.toContain('accounting.settings')
    expect(scopes).toContain('offline_access')
    for (const s of scopes.filter(s => s.startsWith('accounting.'))) expect(s).toMatch(/\.read$/)
  })

  it('every reviewed link host is an exact public host or a one-label wildcard, few, distinct, and never the exact endpoint host', () => {
    for (const m of [...MANIFESTS, ...FIXTURE_MANIFESTS]) {
      const hosts = m.linkHosts ?? []
      expect(hosts.length, m.endpoint).toBeLessThanOrEqual(TOOL_LINK_HOSTS_MAX)
      expect(new Set(hosts).size, m.endpoint).toBe(hosts.length)
      for (const h of hosts) expect(isLinkHostEntry(h), `${m.endpoint} ${h}`).toBe(true)
      expect(hosts, m.endpoint).not.toContain(new URL(m.endpoint).hostname)
    }
    // The servers reviewed for links, by their signed-in app's host: a change here is a host list change.
    expect(MANIFESTS.filter(m => m.linkHosts !== undefined).map(m => [new URL(m.endpoint).hostname, m.linkHosts])).toEqual([
      ['mcp.klaviyo.com', ['www.klaviyo.com']], ['mcp.notion.com', ['app.notion.com']], ['mcp.linear.app', ['linear.app']], ['mcp.airtable.com', ['airtable.com']],
      ['mcp.canva.com', ['www.canva.com']], ['mcp.mailchimp.com', ['*.admin.mailchimp.com']], ['mcp.gorgias.com', ['*.gorgias.com']], ['mcp.stripe.com', ['dashboard.stripe.com']],
      ['mcp.higgsfield.ai', ['higgsfield.ai']],
    ])
  })

  it('toolLinksOf: an answer\'s links are its addresses on the manifest\'s hosts, never the endpoint\'s own host, none without a review', () => {
    const linear = manifestFor('https://mcp.linear.app/mcp')
    const issue = 'https://linear.app/acme/issue/ENG-12/title'
    expect(toolLinksOf(linear, [issue, 'https://evil.example.com/x', 'https://mcp.linear.app/x', 'http://linear.app/x', issue, 'https://linear.app/oauth/authorize?scope=read'])).toEqual([issue])
    expect(toolLinksOf(linear, Array.from({ length: TOOL_LINKS_MAX + 5 }, (_, i) => `https://linear.app/acme/issue/ENG-${i}`))).toHaveLength(TOOL_LINKS_MAX)
    // A tenant wildcard covers the vendor's MCP host by its shape: the endpoint's own host is refused all the same.
    const gorgias = manifestFor(GORGIAS_MANIFEST.endpoint)
    const own = new URL(GORGIAS_MANIFEST.endpoint).hostname
    expect(isLinkHost(own, GORGIAS_MANIFEST.linkHosts ?? [])).toBe(true)
    expect(toolLinksOf(gorgias, [`https://${own}/app/ticket/1`, 'https://brand.gorgias.com/app/ticket/1', 'https://brand.gorgias.com/oauth/authorize?client_id=x'])).toEqual(['https://brand.gorgias.com/app/ticket/1'])
    // No manifest, or one that names no host: no links, whatever the answer holds.
    expect(toolLinksOf(null, [issue])).toEqual([])
    expect(toolLinksOf({ endpoint: 'https://mcp.example.com/mcp', settings: {}, tools: {} }, [issue])).toEqual([])
    expect(toolLinksOf(linear, [])).toEqual([])
  })

  it('a media address is never a tool link: no reviewed link host covers any media host, and one listed by a slip is still refused', () => {
    const media = MANIFESTS.flatMap(m => m.mediaHosts ?? [])
    expect(media.length).toBeGreaterThan(0)
    for (const m of MANIFESTS) for (const h of media) expect(isLinkHost(h, m.linkHosts ?? []), `${m.endpoint} ${h}`).toBe(false)
    const signed = 'https://files.studio.example.com/runs/7/1.png?X-Amz-Expires=7200&X-Amz-Signature=ab12'
    const page = 'https://app.studio.example.com/runs/7'
    // The wildcard covers both, so only the media rule stands between the signed address and a link.
    const slip: McpManifest = { endpoint: 'https://mcp.example.com/mcp', settings: {}, tools: {}, linkHosts: ['*.studio.example.com'], mediaHosts: ['files.studio.example.com'] }
    expect(toolLinksOf({ ...slip, mediaHosts: undefined }, [signed, page])).toEqual([signed, page])
    expect(toolLinksOf(slip, [signed, page])).toEqual([page])
  })

  it('every manifest that pins workspace or OAuth scopes is listed as sign-in-only for the connect screen', () => {
    expect(MANIFESTS.filter(requiresSignIn).map(m => m.endpoint)).toEqual(SIGN_IN_ONLY_ENDPOINTS)
  })

  it('every write a Today card needs is a change on its vendor\'s reviewed list', () => {
    const endpointOf = new Map<string, string>(CATALOG.map(e => [e.key, e.endpoint]))
    for (const { need } of Object.values(KIND_ACTIONS)) {
      if (need.by !== 'tool') continue
      const m = manifestFor(endpointOf.get(need.tool) ?? '', MANIFESTS)
      for (const name of need.names) expect(['write', 'send', 'destructive'], `${need.tool} ${name}`).toContain(m?.tools[name])
    }
  })
})

// Ways it could go wrong, written first: the server renames a read and it asks as an unreviewed tool; a change slips in
// among the reads; a tool that changes many records at once can be let run unasked, or a read is held as one.
describe('reads and bulk changes a review names', () => {
  it("PayPal's lists are reads by the name its server gives them and the one its docs page still has; its changes never are", () => {
    for (const name of ['list_transactions', 'list_transaction', 'list_products', 'list_product', 'search_invoicing', 'get_recurring_series']) expect(PAYPAL_MANIFEST.tools[name], name).toBe('read')
    for (const [name, cls] of Object.entries(PAYPAL_MANIFEST.tools)) if (cls === 'read') expect(name).toMatch(/^(?:list|get|show|search)_/)
    for (const name of ['generate_invoice_number', 'record_payment_for_invoice', 'create_recurring_series', 'update_plan']) expect(PAYPAL_MANIFEST.tools[name], name).toBeUndefined()
  })

  it("every Klaviyo tool that creates, changes or deletes in bulk always asks, and nothing else is held as one", () => {
    const MANY = /^(?:bulk_|(?:add|remove)_profiles_(?:to|from)_list$|tag_|remove_tag_from_)/
    const changes = Object.entries(KLAVIYO_MANIFEST.tools).filter(([name, cls]) => MANY.test(name) && cls !== 'read').map(([name]) => name)
    expect(changes).toHaveLength(23)
    expect([...KLAVIYO_MANIFEST.bulk!].sort()).toEqual(changes.sort())
    for (const name of changes) expect(alwaysAsks(KLAVIYO_MANIFEST, name), name).toBe(true)
    for (const name of ['get_bulk_create_variants_jobs', 'create_catalog_item', 'constructor']) expect(isBulk(KLAVIYO_MANIFEST, name), name).toBe(false)
  })

  // The names the live server gave, counted by class: one dropped or moved by a slip shows here.
  it("Linear's two lists are classed whole, the one it serves now and the one it served before; what changes many items in one call always asks", () => {
    const entries = Object.entries(LINEAR_MANIFEST.tools)
    const count = (now: boolean) => Object.fromEntries(['read', 'write', 'send', 'destructive'].map(c => [c, entries.filter(([name, cls]) => cls === c && /^[A-Z]/.test(name) === now).length]))
    expect(count(true)).toEqual({ read: 43, write: 57, send: 14, destructive: 22 })
    expect(count(false)).toEqual({ read: 38, write: 27, send: 5, destructive: 6 })
    for (const [name, cls] of entries) if (/^(?:Delete|Merge|delete_|merge_)/.test(name)) expect(cls, name).toBe('destructive')
    for (const name of ['PostComment', 'save_comment', 'CreateProjectSlackChannel', 'CreateProjectUpdate', 'UpdateProjectUpdate', 'save_status_update', 'CreateAutomation', 'RunAutomation', 'submit_diff_review']) expect(LINEAR_MANIFEST.tools[name], name).toBe('send')
    // One fetches the images in any text it is given; the other isn't marked read-only by Linear.
    for (const name of ['extract_images', 'whoami']) expect(LINEAR_MANIFEST.tools[name], name).toBe('write')
    // A delete that names one thing isn't a bulk change.
    const many = entries.filter(([name]) => /^(?:Bulk|Merge)/.test(name)).map(([name]) => name)
    expect([...LINEAR_MANIFEST.bulk!].sort()).toEqual([...many, 'DeleteTeamResource', 'PinDocument'].sort())
  })

  it('a bulk tool is one its review classed, never as a read', () => {
    for (const m of MANIFESTS) for (const name of m.bulk ?? []) expect(['write', 'send', 'destructive'], name).toContain(m.tools[name])
  })
})
