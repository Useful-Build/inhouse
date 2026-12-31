// What a step row says. Ways it can fail: a read that starts with a write verb ("sent mail") loses "Checked", a real
// write ("saved the report") counts as a read, or two sources get the same read.
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import tracesJson from '@sample/traces.json'
import type { AgentData, MessagePart, Trace, TraceStep, TraceStepKind } from '../../agent/types'
import { ICON_NAMES } from '../../ui/icon-manifest'
import { CONNECTOR_NAMES, GENERIC_LABEL, stepOf } from '../../../shared/step-label'
import { PACKS } from '../../../shared/packs/installed'
import { isWrite } from '../activity/plain-steps'
import { foldRepeats, toolsUsed } from './lists-data'
import { pastWords } from './past-words'
import { ConnectionSlugSchema, RESERVED_CONNECTION_SLUGS } from '../../../shared/contract/connections'
import { KIND_ICON, PLAIN_STEP_FAILED, isScriptStep, spokenStatus, mapLiveStepsToTraceRows, mapTraceToTraceRows, moveOf, plainStepDetail, SCRIPT_STEP, sourcesOf, splitStep, stepsShown, toolInText, toolKeyOf, toolLogo, toolOfCall, stepWords, stepLater, plainStepWords, workSteps, type TraceLiveOutcome, type TraceRow } from './step-data'

// The old labels and the connected words load just after the chat's code.
await stepLater.load()

const data = { tools: { details: { klaviyo: { name: 'Klaviyo' }, gmail: { name: 'Gmail' }, library: { name: 'Library' }, shopify: { name: 'Shopify' }, shipbob: { name: 'ShipBob' } } } } as unknown as AgentData
const step = (label: string, startMs = 0, endMs = 100, kind: TraceStepKind = 'tool', depth = 1, detail = ''): TraceStep => ({ label, kind, startMs, endMs, depth, detail })
const trace = (...labels: string[]): Trace => ({ id: 't', title: '', durationMs: 1, cost: {} as Trace['cost'], tokens: '', steps: labels.map(l => step(l)) })
const flatten = (rows: readonly TraceRow[]): TraceRow[] => rows.flatMap(r => [r, ...flatten(r.children)])
const checkDepthOrder = (rows: readonly TraceRow[]) => {
  for (const r of rows) {
    for (const c of r.children) expect(c.depth).toBeGreaterThan(r.depth)
    checkDepthOrder(r.children)
  }
}

// The move comes from the raw tool only. Ways it can fail: a script moves like a read because it sits on the `apps` server, a
// proposed change whose name ends in `_read` moves like a read, or a tool nobody listed throws or claims a read.
describe('moveOf', () => {
  test.each([
    ['mcp__apps__code_run', 'working'], ['Bash', 'working'], ['Skill', 'working'], ['Agent', 'working'], ['TodoWrite', 'working'],
    ['mcp__inhouse__memory_save', 'working'], ['SomethingNew', 'working'], ['toString', 'working'], ['', 'working'], [undefined, 'working'],
    ['Read', 'reading'], ['WebFetch', 'reading'], ['mcp__apps__shopify_orders_search', 'reading'], ['mcp__apps__kestreldesk_tickets_list', 'reading'],
    ['mcp__inhouse__history_read', 'reading'], ['mcp__inhouse__library_get', 'reading'],
    ['Glob', 'searching'], ['Grep', 'searching'], ['WebSearch', 'searching'], ['mcp__inhouse__memory_search', 'searching'], ['mcp__inhouse__memory_list', 'searching'],
    ['mcp__inhouse__library_search', 'searching'], ['mcp__inhouse__history_search', 'searching'],
    ['Write', 'writing'], ['Edit', 'writing'], ['mcp__actions__shopify_order_tag_add', 'writing'], ['mcp__actions__desk_mark_read', 'writing'],
  ])('%s: %s', (tool, move) => {
    expect(moveOf(tool)).toBe(move)
  })
})

describe('isWrite', () => {
  test.each([
    ['Klaviyo · sent campaigns, last 30 days', true],
    ['Gmail · sent mail', true],
    ['Library · saved the report', false],
    ['Library · saved a chart', false],
    ['Gmail · drafted a reply to Sam', false],
    ['Gmail · sent email to Sam', false],
    ['Shopify · created draft order #12', false],
    ['Library · saved notes', false],
    ['Library · sent the weekly report, this morning', false],
    ['Shopify · updated orders, this week', true],
  ])('%s is a read: %s', (label, read) => {
    expect(isWrite(splitStep(label).text)).toBe(!read)
  })
})

describe('sourcesOf', () => {
  test('two sources never take the same read', () => {
    const table = (sources: string[]): MessagePart => ({ type: 'table', table: { title: '', summary: '', rows: [], sources } })
    const t = trace('Shopify · Orders from last week', 'Shopify · Orders from this month')
    const out = sourcesOf(data, [table(['Shopify · Orders', 'Shopify · Orders again'])], t)
    expect(out.map(s => s.read)).toEqual(['Orders from last week', 'Orders from this month'])
  })
})

describe('mapLiveStepsToTraceRows', () => {
  const live = [
    { id: '1', label: 'Reading Shopify orders…', tool: 'Shopify' },
    { id: '2', label: 'Checking ShipBob shipments…' },
    { id: '3', label: 'Writing the answer…' },
  ]
  test('marks earlier steps done, latest running, and matches connected tool logos', () => {
    const rows = mapLiveStepsToTraceRows(data, live)
    expect(rows.map(r => [r.status, r.tool, r.icon])).toEqual([
      ['done', 'shopify', 'check'],
      ['done', 'shipbob', 'check'],
      ['running', null, 'progress_activity'],
    ])
  })
  test("a step the server keyed to a connector gets that connector's logo, even when its words name none (U-13)", () => {
    const rows = mapLiveStepsToTraceRows(data, [{ id: 's', label: 'Asking to change Shopify', tool: 'mcp__actions__shopify_order_tag_add', app: 'shopify' }])
    expect(rows[0]).toMatchObject({ tool: 'shopify', title: 'Getting a change ready in Shopify' })
    // A key the brand doesn't have, or one with no logo (a connection by address), draws no logo.
    expect(mapLiveStepsToTraceRows(data, [{ label: 'Using a tool', app: 'stripe' }])[0]).toMatchObject({ tool: null, title: 'Using one of your tools' })
    expect(mapLiveStepsToTraceRows(data, [{ label: 'Using a tool', app: 'mcp:kestrel' }])[0]).toMatchObject({ tool: null, title: 'Using one of your tools' })
  })
  test('marks the last row error when failed, and clears running on stopped/interrupted/cancelled', () => {
    const failed = mapLiveStepsToTraceRows(data, live, { outcome: 'failed' })
    expect(failed.map(r => r.status)).toEqual(['done', 'done', 'error'])
    expect(failed[2].icon).toBe('error')
    for (const outcome of ['stopped', 'interrupted', 'cancelled', 'done'] as const) {
      const rows = mapLiveStepsToTraceRows(data, live, { outcome })
      expect(rows.every(r => r.status === 'done'), outcome).toBe(true)
    }
  })
})

describe('stepsShown', () => {
  test('the count is the rows shown: live steps while the view has them, even once the trace (with more steps) is read', () => {
    const live = [{ id: '1', label: 'Reading Shopify orders…', tool: 'Shopify' }, { id: '2', label: 'Writing the answer…' }]
    const full: Trace = { ...trace('Shopify · orders', 'ShipBob · shipments', 'Gmail · inbox', 'Klaviyo · flows'), id: 't' }
    const s = stepsShown(data, full, live)
    expect(s.n).toBe(2)
    expect(flatten(s.tree).map(r => r.id)).toEqual(['1', '2'])
    // From history (no live steps): the trace's rows, its root line left out, nested rows counted.
    const nested: Trace = { ...full, steps: [step('Inhouse agent', 0, 1, 'root', 0), step('Shopify · orders'), step('Waiting', 0, 1, 'wait', 2)] }
    const h = stepsShown(data, nested, undefined)
    expect(h.n).toBe(2)
    expect(flatten(h.tree)).toHaveLength(2)
    expect(stepsShown(data, null, undefined).n).toBe(0)
    // No step shown live (an answer that read nothing): the trace's rows, so the row and its Details are still there.
    expect(stepsShown(data, nested, []).n).toBe(2)
  })
})

describe('mapTraceToTraceRows', () => {
  const sample: Trace = {
    id: 'run-1',
    title: 'Stuck orders',
    durationMs: 10_000,
    cost: { minor: 4, currency: 'USD' },
    tokens: '12k',
    steps: [
      step('Inhouse agent', 0, 10_000, 'root', 0, 'Chats'),
      step('Shopify · paid orders', 0, 2000, 'tool', 1, 'Input: unfulfilled'),
      step('Routine builder · set up check', 2000, 8000, 'agent', 1, 'Setup'),
      step('Waiting for ShipBob', 3000, 5000, 'wait', 2, 'Rate limit'),
      step('Message waits for approval', 8000, 9000, 'approval', 1, 'Paused'),
      step('Gorgias · failed login', 9000, 10_000, 'fail', 1, '401'),
    ],
  }

  test('maps kinds, connected tools, nesting from depth, and slowest', () => {
    const rows = mapTraceToTraceRows(data, sample)
    expect(rows).toHaveLength(1)
    expect(rows[0].children).toHaveLength(4)
    expect(rows[0].children[0]).toMatchObject({ tool: 'shopify', title: 'Paid orders', status: 'done' })
    expect(rows[0].children[1]).toMatchObject({ icon: 'account_tree', slowest: true })
    expect(rows[0].children[1].children[0]).toMatchObject({ icon: 'hourglass_empty', depth: 2, status: 'done' })
    expect(rows[0].children[2]).toMatchObject({ status: 'pending', icon: 'front_hand' })
    expect(rows[0].children[3]).toMatchObject({ status: 'error', icon: 'error' })
  })

  test('maps replay time t to pending, running, or finished status', () => {
    const flat = flatten(mapTraceToTraceRows(data, sample, { t: 4000 }))
    expect(flat.map(r => r.status)).toEqual(['running', 'done', 'running', 'running', 'pending', 'pending'])
  })

  test('marks a tool step with outcome error as error with plain failure detail and errorText', () => {
    const tr: Trace = {
      id: 'err-1',
      title: 'Failed tool',
      durationMs: 2000,
      cost: { minor: 1, currency: 'USD' },
      tokens: '1k',
      steps: [
        step('Inhouse agent', 0, 2000, 'root', 0, '1 question'),
        { ...step('Bash', 100, 500, 'tool', 1, 'Bash'), outcome: 'error', errorText: 'Exit code 1' },
        { ...step(SCRIPT_STEP, 600, 1000, 'tool', 1, 'mcp__apps__code_run'), outcome: 'error' },
      ],
    }
    const [root] = mapTraceToTraceRows(data, tr)
    expect(root.children[0]).toMatchObject({ status: 'error', icon: 'error', outcome: 'error', errorText: 'Exit code 1', plainDetail: PLAIN_STEP_FAILED })
    expect(root.children[1]).toMatchObject({ status: 'error', icon: 'code', outcome: 'error', plainDetail: PLAIN_STEP_FAILED })
    // The tool's own text never reaches the plain line.
    expect(root.children[0]!.plainDetail).not.toContain('Exit code')
    expect(flatten(mapTraceToTraceRows(data, tr, { t: 300 })).map(r => r.status)).toEqual(['running', 'running', 'pending'])
  })
})

// Stage 1 M4-U2b. Ways it could break, written first: a script's step reads as any tool's (no icon of its own, so a person can't tell
// the one call that read from several tools); a step that names a tool connected by address asks for a logo file that doesn't exist
// (a broken image in the trace); a step labelled like a script but of another kind (a model's, a failure) takes the script's icon;
// a connection whose address earned a vendor logo (as on the Tools page) shows none, or a raw call to it isn't traced to it.
describe('a script step and the tools connected by address', () => {
  const conn = (slug: string, logo?: string) => ({ id: `mcp:${slug}`, state: 'live', path: 'none', trusted: false, changed: 0, ...(logo === undefined ? {} : { logo }) })
  const withAddress = { tools: { details: {
    shopify: { name: 'Shopify' },
    'mcp:kestreldesk': { name: 'Kestrel Desk', connection: conn('kestreldesk') },
    'mcp:mailchimp': { name: 'Mailchimp', connection: conn('mailchimp', 'mailchimp') },
    'mcp:web': { name: 'Web', connection: conn('web') },
    'mcp:memory': { name: 'Memory', connection: conn('memory') },
    'mcp:task': { name: 'Task', connection: conn('task') },
    'mcp:k2desk': { name: 'K2 Desk', connection: conn('k2desk', 'onepassword') },
  } } } as unknown as AgentData
  test('a script step has its own icon, and every icon is a real one', () => {
    const rows = flatten(mapTraceToTraceRows(withAddress, { ...trace(), steps: [step(SCRIPT_STEP), step('Shopify · paid orders')] }))
    expect(rows[0]).toMatchObject({ icon: 'code', title: SCRIPT_STEP, tool: null })
    expect(rows[1]).toMatchObject({ icon: KIND_ICON.tool, tool: 'shopify' })
    expect(ICON_NAMES as readonly string[]).toContain('code')
    // A script step stored before the words changed keeps its code icon and reads in the new words.
    const old = flatten(mapTraceToTraceRows(withAddress, { ...trace(), steps: [step('Running a script')] }))
    expect(old[0]).toMatchObject({ icon: 'code', title: SCRIPT_STEP, tool: null })
  })
  test("the ticket chat's script step is listed as a script and its window says what it asked for and got back (CH-37: the demo's browser check)", () => {
    const sample = (tracesJson as unknown as { traces: Record<string, { steps: { label: string; kind: TraceStepKind; detail: string }[] }> }).traces
    const found = Object.values(sample).flatMap(t => t.steps).filter(x => plainStepWords(x.label) === SCRIPT_STEP && x.detail.includes("Maya Lin's open ticket"))
    expect(found).toHaveLength(1)
    expect(isScriptStep({ ...step(found[0]!.label), kind: found[0]!.kind })).toBe(true)
    const plain = plainStepDetail(found[0]!)
    expect(plain).toContain("Asked for: Maya Lin's open ticket in Larkdesk, the refund on order 4807 in Shopify")
    expect(plain).toContain('Got back: ticket 5102')
    expect(plain).toContain('1 change sent to an admin')
    expect(plain).not.toMatch(/Input:|Output:/)
  })
  test('only a tool step with that label is a script step', () => {
    expect(isScriptStep(step(SCRIPT_STEP))).toBe(true)
    expect(isScriptStep(step(SCRIPT_STEP, 0, 1, 'model'))).toBe(false)
    expect(isScriptStep(step(SCRIPT_STEP, 0, 1, 'fail'))).toBe(false)
    expect(isScriptStep(step('Running a command'))).toBe(false)
    expect(isScriptStep(step('Running a script'))).toBe(true)
  })
  test('a step that names a tool connected by address shows no logo, in a finished trace and a live one', () => {
    // Kestrel Desk's address earned no logo: its steps are its own (named, counted as read), no image, and a done row keeps
    // its check like any step with no logo.
    expect(toolKeyOf(withAddress, 'Kestrel Desk')).toBe('mcp:kestreldesk')
    expect(toolLogo(withAddress, 'mcp:kestreldesk')).toBeNull()
    const [row] = mapTraceToTraceRows(withAddress, { ...trace(), steps: [step('Kestrel Desk · open tickets')] })
    expect(row).toMatchObject({ tool: 'mcp:kestreldesk', logo: null, icon: KIND_ICON.tool, title: 'Kestrel Desk · open tickets' })
    expect(mapLiveStepsToTraceRows(withAddress, [{ label: 'Kestrel Desk · open tickets', tool: 'Kestrel Desk' }], { outcome: 'done' })[0])
      .toMatchObject({ tool: 'mcp:kestreldesk', logo: null, icon: 'check' })
  })
  test("a step's logo is resolved as the Tools page's: a built-in tool's key, a connection's earned vendor logo, else none", () => {
    expect(toolLogo(withAddress, 'shopify')).toBe('shopify')
    expect(toolLogo(withAddress, 'mcp:mailchimp')).toBe('mailchimp')
    expect(toolLogo(withAddress, 'mcp:kestreldesk')).toBeNull()
    expect(toolLogo(withAddress, 'stripe')).toBeNull()
    // A raw call names its tool (`<id>_<tool>` on the apps or actions server): a built-in connector's key first, else a
    // connection's slug (a letter, then letters and digits: ConnectionSlugSchema), even under generic words.
    expect(toolOfCall(withAddress, 'mcp__apps__shopify_orders_list')).toBe('shopify')
    expect(toolOfCall(withAddress, 'mcp__apps__mailchimp_audiences_list')).toBe('mcp:mailchimp')
    expect(toolOfCall(withAddress, 'mcp__actions__kestreldesk_ticket_close')).toBe('mcp:kestreldesk')
    expect(toolOfCall(withAddress, 'mcp__apps__k2desk_tickets_list')).toBe('mcp:k2desk')
    expect(toolOfCall(withAddress, 'mcp__apps__2desk_tickets_list')).toBeNull()
    expect(toolOfCall(withAddress, 'mcp__apps__notion_pages_search')).toBeNull()
    expect(toolOfCall(withAddress, 'mcp__apps__code_run')).toBeNull()
    expect(toolOfCall(withAddress, 'WebSearch')).toBeNull()
    const live = (s: { label: string; tool?: string; app?: string }) => mapLiveStepsToTraceRows(withAddress, [s])[0]
    expect(live({ label: 'Reading Shopify', tool: 'mcp__apps__shopify_orders_list', app: 'shopify' })).toMatchObject({ tool: 'shopify', logo: 'shopify', title: 'Looking at your Shopify' })
    expect(live({ label: 'Using one of your tools', tool: 'mcp__apps__mailchimp_audiences_list' })).toMatchObject({ tool: 'mcp:mailchimp', logo: 'mailchimp', title: 'Reading audiences in Mailchimp' })
    expect(live({ label: 'Using one of your tools', tool: 'mcp__apps__kestreldesk_tickets_list' })).toMatchObject({ tool: 'mcp:kestreldesk', logo: null })
    // A step that uses no tool (thinking, writing, a web search) has none.
    expect(live({ label: 'Searching the web', tool: 'WebSearch' })).toMatchObject({ tool: null, logo: null })
    expect(live({ label: 'Thinking' })).toMatchObject({ tool: null, logo: null })
    // The finished list and the sources row read the same mapping.
    const [done] = mapTraceToTraceRows(withAddress, { ...trace(), steps: [step('Mailchimp · audiences')] })
    expect(done).toMatchObject({ tool: 'mcp:mailchimp', logo: 'mailchimp' })
    expect(live({ label: 'Using one of your tools', tool: 'mcp__apps__k2desk_tickets_list' })).toMatchObject({ tool: 'mcp:k2desk', logo: 'onepassword' })
    const table: MessagePart = { type: 'table', table: { title: '', summary: '', rows: [], sources: ['Mailchimp · Audiences', 'Kestrel Desk · Tickets'] } }
    expect(sourcesOf(withAddress, [table], null).map(x => [x.tool, x.logo])).toEqual([['mcp:mailchimp', 'mailchimp'], ['mcp:kestreldesk', null]])
  })
  test("a connection can never take a built-in connector's id, so a call to it never wears a built-in vendor's logo", () => {
    // toolOfCall reads `<id>` as the built-in connector first: that's only safe while no connection's slug can be one.
    for (const id of CONNECTOR_NAMES.keys()) {
      expect(RESERVED_CONNECTION_SLUGS as readonly string[]).toContain(id)
      expect(ConnectionSlugSchema.safeParse(id).success).toBe(false)
    }
  })
  test("the agent's own steps are never claimed by a connection whose name their words use (a connection named Web or Memory)", () => {
    const keys = Object.keys(withAddress.tools.details)
    expect(toolInText(withAddress, 'Searching the web', keys)).toBeNull()
    expect(toolInText(withAddress, 'Searching memory', keys)).toBeNull()
    expect(toolInText(withAddress, 'Reading Kestrel Desk tickets', keys)).toBeNull()
    expect(toolInText(withAddress, 'Reading Shopify orders', keys)).toBe('shopify')
    const live = (label: string, tool: string) => mapLiveStepsToTraceRows(withAddress, [{ label, tool }], { outcome: 'done' })[0]
    expect(live('Searching the web', 'WebSearch')).toMatchObject({ tool: null, logo: null, icon: 'check', title: 'Searching the web' })
    expect(live('Searching memory', 'mcp__inhouse__memory_search')).toMatchObject({ tool: null, logo: null, icon: 'check' })
    // Nor by its raw name: a connection named Task isn't the agent's helper.
    expect(live('Asking a helper', 'Task')).toMatchObject({ tool: null, logo: null })
    // Its own calls still name it.
    expect(live('Using one of your tools', 'mcp__apps__web_pages_read')).toMatchObject({ tool: 'mcp:web', logo: null })
  })
  test('a step keeps the logo its live line showed once the turn is over: the stored step keeps its call', () => {
    const calls = [
      { label: 'Reading Shopify', tool: 'mcp__apps__shopify_orders_list', app: 'shopify' },
      { label: 'Using one of your tools', tool: 'mcp__apps__mailchimp_audiences_list' },
      { label: 'Using one of your tools', tool: 'mcp__actions__kestreldesk_ticket_close' },
      { label: 'Using one of your tools', tool: 'mcp__apps__notion_pages_search' },
      { label: 'Searching the web', tool: 'WebSearch' },
    ]
    const live = flatten(mapLiveStepsToTraceRows(withAddress, calls, { outcome: 'done' }))
    // runs-read.ts stores a tool step's label and its call (as `detail`): no connector key, no logo.
    const stored: Trace = { ...trace(), steps: calls.map(c => step(c.label, 0, 100, 'tool', 1, c.tool)) }
    const done = flatten(mapTraceToTraceRows(withAddress, stored))
    expect(done.map(r => [r.tool, r.logo])).toEqual(live.map(r => [r.tool, r.logo]))
    expect(done.map(r => r.logo)).toEqual(['shopify', 'mailchimp', null, null, null])
    // A call to a tool this reader doesn't have (Notion) matches none, live and finished: the plain words, no tool.
    expect(live[3]).toMatchObject({ tool: null, logo: null, title: 'Using one of your tools' })
    expect(done[3]).toMatchObject({ tool: null, logo: null, title: 'Using one of your tools', icon: KIND_ICON.tool })
    // And stepsShown draws the same rows from the stored trace as it did from the live steps.
    expect(flatten(stepsShown(withAddress, stored, undefined).tree).map(r => r.logo)).toEqual(flatten(stepsShown(withAddress, null, calls).tree).map(r => r.logo))
  })
})

describe('a call to a tool connected by address names the tool', () => {
  const conn = (slug: string, logo?: string) => ({ id: `mcp:${slug}`, state: 'live', path: 'none', trusted: false, changed: 0, ...(logo === undefined ? {} : { logo }) })
  const data = { tools: { details: {
    shopify: { name: 'Shopify' },
    'mcp:notion': { name: 'Notion', connection: conn('notion', 'notion') },
    'mcp:kestreldesk': { name: 'Kestrel Desk', connection: conn('kestreldesk') },
  } } } as unknown as AgentData
  const calls = [
    { label: 'Reading Shopify', tool: 'mcp__apps__shopify_orders_list', app: 'shopify' },
    { label: 'Using one of your tools', tool: 'mcp__apps__notion_pages_search' },
    { label: 'Using one of your tools', tool: 'mcp__apps__notion_pages_read' },
    { label: 'Using one of your tools', tool: 'mcp__actions__kestreldesk_ticket_close' },
    { label: 'Using one of your tools', tool: 'mcp__apps__linear_issues_list' },
    { label: 'Searching the web', tool: 'WebSearch' },
  ]
  const stored: Trace = { ...trace(), steps: [step('Run', 0, 600, 'root', 0), ...calls.map((c, i) => step(c.label, i * 100, i * 100 + 50, 'tool', 1, c.tool)), step('Thinking', 0, 10, 'model', 1, 'claude · 10 in')] }

  test('the server\'s words are the ones the client replaces', () => {
    expect(spokenStatus(data, 'Using a tool', calls.slice(0, 2))).toBe('Searching pages in Notion')
  })
  test('"Using Notion" live and once finished, with or without a logo; a tool this reader has no record of keeps "Using a tool"', () => {
    const titles = ['Looking at your Shopify', 'Searching pages in Notion', 'Reading pages in Notion', 'Using Kestrel Desk', 'Using one of your tools', 'Searching the web']
    expect(flatten(mapLiveStepsToTraceRows(data, calls, { outcome: 'done' })).map(r => r.title)).toEqual(titles)
    expect(flatten(mapTraceToTraceRows(data, stored)).filter(r => r.kind === 'tool').map(r => r.title)).toEqual(titles)
    // The raw label is kept as the server sent it.
    expect(flatten(mapTraceToTraceRows(data, stored)).filter(r => r.kind === 'tool').map(r => r.label)).toEqual(calls.map(c => c.label))
  })
  test('a screen reader hears the same words as the visible line, and only for the newest step', () => {
    expect(spokenStatus(data, 'Using one of your tools', calls.slice(0, 2))).toBe('Searching pages in Notion')
    expect(spokenStatus(data, 'Using one of your tools', calls.slice(0, 5))).toBe('Using one of your tools')
    expect(spokenStatus(data, 'Thinking…', calls.slice(0, 2))).toBe('Thinking…')
    expect(spokenStatus(data, 'Using one of your tools', undefined)).toBe('Using one of your tools')
  })
  test('Details counts each tool used once, by its kept call when the label names none', () => {
    // Shopify, Notion (twice) and Kestrel Desk; Linear is no tool of this reader's and its label names none; the web and thinking use none.
    expect(toolsUsed(data, stored.steps)).toBe(3)
    // A label that names a tool counts too, once whatever its case, even one this reader has no record of.
    expect(toolsUsed(data, [...stored.steps, step('Shopify · paid orders'), step('Gorgias · tickets'), step('gorgias · macros')])).toBe(4)
    expect(toolsUsed(data, stored.steps.filter(x => x.kind !== 'tool'))).toBe(0)
  })
})

// A stored trace labels a model call with the model's id, and a helper's chat holds many calls to tools this reader has no
// record of. Ways it can fail: a model id reaches the list as a step's words, or a run of the same plain words is listed
// again and again.
describe('a stored trace reads in plain steps', () => {
  const stored: Trace = { ...trace(), steps: [
    step('Inhouse agent', 0, 900, 'root', 0), step('claude-sonnet-5-6', 0, 100, 'model'), step('Using a tool', 100, 150, 'tool', 1, 'mcp__apps__linear_issues_list'),
    step(GENERIC_LABEL, 150, 190, 'tool', 1, 'mcp__apps__linear_issues_read'), step(GENERIC_LABEL, 190, 200, 'tool', 1, 'mcp__apps__linear_cycles_list'),
    step('claude-haiku-5-5', 200, 300, 'model'), step('Shopify · orders', 300, 400, 'tool', 1, 'mcp__apps__shopify_orders_list'),
  ] }
  test('a model call says Thinking, never its id, whatever model made it', () => {
    const rows = flatten(mapTraceToTraceRows(data, stored))
    expect(rows.filter(r => r.kind === 'model').map(r => r.title)).toEqual(['Thinking', 'Thinking'])
    expect(rows.map(r => r.title).join(' ')).not.toMatch(/claude/)
  })
  test('an image model\'s call never shows its id, and the steps list leaves its row to the image tool\'s', () => {
    const made: Trace = { ...trace(), steps: [
      step('Inhouse agent', 0, 900, 'root', 0), step('Working on your images', 0, 400, 'tool', 1, 'mcp__inhouse__make_image'),
      step('black-forest-labs/flux-3.1-image', 100, 300, 'model'), step('recraft/remove-background', 300, 400, 'model'),
    ] }
    const shown = flatten(stepsShown(data, made, undefined).tree)
    expect(shown.map(r => r.kind)).toEqual(['tool'])
    expect(flatten(mapTraceToTraceRows(data, made)).map(r => r.title).join(' ')).not.toContain('/')
  })
  test('a model call already labelled in words keeps its words', () => {
    const worded: Trace = { ...trace(), steps: [step('Inhouse agent', 0, 900, 'root', 0), step('Wrote the answer', 0, 400, 'model')] }
    expect(flatten(mapTraceToTraceRows(data, worded)).filter(r => r.kind === 'model').map(r => r.title)).toEqual(['Wrote the answer'])
  })
  test('a run of the same plain words is one row with its count and added time; a row with a tool\'s logo or its own words is not folded', () => {
    const folded = foldRepeats(stepsShown(data, stored, undefined).tree)
    expect(folded.map(r => r.title)).toEqual(['Thinking', 'Using one of your tools, 3 times', 'Thinking', 'Orders'])
    expect(folded[1]).toMatchObject({ startMs: 100, endMs: 100 + 50 + 40 + 10 })
    const logos = mapLiveStepsToTraceRows(data, [{ label: 'Shopify · orders' }, { label: 'Shopify · orders' }], { outcome: 'done' })
    expect(foldRepeats(logos)).toHaveLength(2)
  })
  test('the steps\' count stays the count of the steps, folded or not', () => {
    expect(stepsShown(data, stored, undefined).n).toBe(6)
  })
})

describe('trace mapper properties', () => {
  const outcomes: TraceLiveOutcome[] = ['running', 'done', 'failed', 'stopped', 'interrupted', 'cancelled']
  const kinds: TraceStepKind[] = ['root', 'model', 'tool', 'agent', 'wait', 'handoff', 'approval', 'answer', 'fail']

  test('live steps: every step appears once, depth order holds, at most one running', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 8 }),
            label: fc.string({ minLength: 1, maxLength: 40 }),
            depth: fc.integer({ min: 0, max: 5 }),
          }),
          { maxLength: 20 },
        ),
        fc.constantFrom(...outcomes),
        (steps, outcome) => {
          const tree = mapLiveStepsToTraceRows(data, steps, { outcome })
          const flat = flatten(tree)
          expect(flat).toHaveLength(steps.length)
          expect(flat.map(r => r.label)).toEqual(steps.map(s => s.label))
          checkDepthOrder(tree)
          expect(flat.filter(r => r.status === 'running').length).toBeLessThanOrEqual(1)
        },
      ),
    )
  })

  test('finished trace: every step appears once, depth order holds, no running when not replaying', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            label: fc.string({ minLength: 1, maxLength: 40 }),
            kind: fc.constantFrom(...kinds),
            startMs: fc.integer({ min: 0, max: 10_000 }),
            spanMs: fc.integer({ min: 0, max: 5_000 }),
            depth: fc.integer({ min: 0, max: 5 }),
            detail: fc.string({ maxLength: 40 }),
          }),
          { maxLength: 25 },
        ),
        steps => {
          const input: Trace = {
            id: 'prop',
            title: 'Prop',
            durationMs: 15_000,
            cost: { minor: 0, currency: 'USD' },
            tokens: '0',
            steps: steps.map(s => ({ label: s.label, kind: s.kind, startMs: s.startMs, endMs: s.startMs + s.spanMs, depth: s.depth, detail: s.detail })),
          }
          const tree = mapTraceToTraceRows(data, input)
          const flat = flatten(tree)
          expect(flat).toHaveLength(input.steps.length)
          expect(flat.map(r => r.label)).toEqual(input.steps.map(s => s.label))
          checkDepthOrder(tree)
          expect(flat.filter(r => r.status === 'running').length).toBeLessThanOrEqual(1)
        },
      ),
    )
  })
})

// A step says the work and the tool. Ways it can fail: an old trace's generic label stays generic although it kept the
// call; a tool nobody reviewed gets words made from its name; a change reads as already done; finding a tool hides the
// only step or a failed one; the running and finished rows name different things.
describe('a step says its work and tool', () => {
  const connected = (name: string, logo?: string) => ({ name, connection: logo === undefined ? {} : { logo } })
  const brand = { tools: { details: {
    shopify: { name: 'Shopify' }, 'mcp:slackworkspace': connected('Slack', 'slack'), 'mcp:stripe': connected('Stripe', 'stripe'),
    'mcp:kestreldesk': connected('Kestrel Desk'), 'mcp:gmail': connected('Gmail', 'gmail'),
    'mcp:higgsfield': connected('Higgsfield', 'higgsfield'),
  } } } as unknown as AgentData
  const GENERIC = 'Using one of your tools'
  const said = (call: string, label = GENERIC) => stepWords(brand, label, toolOfCall(brand, call), call)

  test.each([
    ['mcp__apps__orders_search', 'Reading orders in Shopify', 'shopify'],
    ['mcp__apps__inventory_levels_get', 'Checking stock in Shopify', 'shopify'],
    ['mcp__apps__slackworkspace_slack_search_public', 'Searching messages in Slack', 'mcp:slackworkspace'],
    ['mcp__apps__stripe_stripe_api_read', 'Reading records in Stripe', 'mcp:stripe'],
    ['mcp__actions__slackworkspace_slack_send_message', 'Getting a change ready in Slack', 'mcp:slackworkspace'],
    ['mcp__apps__higgsfield_estimate_image_cost', 'Checking a price in Higgsfield', 'mcp:higgsfield'],
    ['mcp__actions__higgsfield_generate_image', 'Getting a change ready in Higgsfield', 'mcp:higgsfield'],
    ['mcp__apps__kestreldesk_tickets_list', 'Using Kestrel Desk', 'mcp:kestreldesk'],
    ['mcp__apps__gmail_search_threads', 'Using Gmail', 'mcp:gmail'],
    ['mcp__apps__nobody_things_list', GENERIC, null],
    ['mcp__inhouse__routine_list', 'Looking at your routines', null],
  ])('%s: %s', (call, words, tool) => {
    expect(said(call)).toBe(words)
    expect(toolOfCall(brand, call)).toBe(tool)
  })

  test('a connected tool that only reads and asks first is asked for, never a change got ready', () => {
    const ASK_READ = 'Asking to read in one of your tools'
    const call = 'mcp__actions__slackworkspace_slack_read_channel'
    expect(said(call, ASK_READ)).toBe('Asking to read in Slack')
    expect(said('mcp__actions__kestreldesk_tickets_list', ASK_READ)).toBe('Using Kestrel Desk')
    expect(said('mcp__actions__nobody_things_list', ASK_READ)).toBe(ASK_READ)
    const ended = (end?: 'ran' | 'unknown' | 'failed') => pastWords(stepWords(brand, ASK_READ, toolOfCall(brand, call), call, end))
    expect([ended(), ended('ran'), ended('unknown')]).toEqual(['Asked to read in Slack', 'Read from Slack', 'Asked to read in Slack'])
    // Refused before any card: live and reopened alike, nothing says it asked. One that a card was made for still does.
    const live = mapLiveStepsToTraceRows(brand, [{ label: ASK_READ, tool: call, failed: true }, { label: ASK_READ, tool: call }], { outcome: 'done' })
    expect(live.map(r => [r.title, r.status])).toEqual([['Reading from Slack', 'error'], ['Asking to read in Slack', 'done']])
    const saved = (o: Partial<TraceStep>) => stepsShown(brand, { ...trace(), steps: [{ ...step(ASK_READ, 0, 100, 'tool', 1, call), ...o }] }, undefined).tree[0]
    expect(saved({ outcome: 'error' })).toMatchObject({ title: 'Reading from Slack', status: 'error' })
    expect(saved({ refused: true })).toMatchObject({ title: 'Reading from Slack', status: 'error' })
    expect(saved({ outcome: 'ok' })).toMatchObject({ title: 'Asking to read in Slack', status: 'done' })
    expect(spokenStatus(brand, ASK_READ, [{ label: ASK_READ, tool: call, failed: true }])).toBe('Reading from Slack')
  })

  test('a look at what a connected tool takes names the tool, reviewed or not, and never says it asked or changed', () => {
    const INPUTS = "Looking up a tool's inputs"
    const call = 'mcp__actions__slackworkspace_slack_read_channel'
    expect(said(call, INPUTS)).toBe("Looking up a tool's inputs in Slack")
    expect(said('mcp__actions__kestreldesk_tickets_list', INPUTS)).toBe("Looking up a tool's inputs in Kestrel Desk")
    expect(said('mcp__actions__nobody_things_list', INPUTS)).toBe(INPUTS)
    for (const end of ['ran', 'unknown', undefined] as const) expect(pastWords(stepWords(brand, INPUTS, toolOfCall(brand, call), call, end))).toBe("Looked up a tool's inputs in Slack")
  })

  test('a past task reads the same from its old stored label and kept call, running and finished alike', () => {
    for (const label of ['Using a tool', GENERIC]) {
      const [live] = mapLiveStepsToTraceRows(brand, [{ label, tool: 'mcp__apps__orders_search' }])
      expect(live).toMatchObject({ title: 'Reading orders in Shopify', logo: 'shopify', status: 'running' })
      const [done] = stepsShown(brand, { ...trace(), steps: [step(label, 0, 100, 'tool', 1, 'mcp__apps__orders_search')] }, undefined).tree
      expect(done).toMatchObject({ title: 'Reading orders in Shopify', logo: 'shopify', status: 'done' })
      expect(pastWords(done!.title)).toBe('Read orders in Shopify')
    }
    expect(spokenStatus(brand, GENERIC, [{ label: GENERIC, tool: 'mcp__apps__orders_search' }])).toBe('Reading orders in Shopify')
  })

  // What the Worker really sends, not the generic line: a new label must never be taken for an old one.
  test("the server's own label reads as sent, running and finished, for every pack read and connected tool", () => {
    const calls = [
      ...PACKS.flatMap(p => p.reads.map(r => `mcp__apps__${r.key}`)),
      'mcp__apps__slack_search_public', 'mcp__actions__shopify_order_tag_add', 'mcp__apps__slackworkspace_slack_read_channel',
      'mcp__apps__stripe_stripe_api_read', 'mcp__actions__slackworkspace_slack_send_message',
    ]
    for (const call of calls) {
      const sent = stepOf(call).label
      const words = sent === GENERIC ? said(call) : sent
      expect(plainStepWords(sent), call).toBe(sent)
      const [live] = mapLiveStepsToTraceRows(brand, [{ label: sent, tool: call }])
      const [done] = mapTraceToTraceRows(brand, { ...trace(), steps: [{ ...step(sent, 0, 100, 'tool', 1, call), outcome: 'ok' }] })
      expect([said(call, sent), live!.title, done!.title], call).toEqual([words, words, words])
    }
  })

  // A row can't always tell that a call was refused, so a change's past words must be true either way.
  test.each(['approval_withdraw', 'connect_propose', 'routine_create', 'routine_update', 'routine_delete', 'routine_run_now', 'skill_save', 'check_back'])('%s claims no result', tool => {
    expect(pastWords(stepOf(`mcp__inhouse__${tool}`).label)).toMatch(/^Worked on /)
  })

  const picking = { label: 'Picking the right tool', tool: 'ToolSearch' }
  const read = { label: GENERIC, tool: 'mcp__apps__orders_search' }
  test('finding a tool leaves a finished list, live or stored, but not the running line', () => {
    expect(stepsShown(brand, null, [picking, read]).tree.map(r => r.title)).toEqual(['Reading orders in Shopify'])
    const stored = { ...trace(), steps: [step(picking.label, 0, 10, 'tool', 1, picking.tool), step(read.label, 10, 20, 'tool', 1, read.tool)] }
    expect(stepsShown(brand, stored, undefined)).toMatchObject({ n: 1 })
    expect(mapLiveStepsToTraceRows(brand, [picking]).map(r => r.title)).toEqual(['Picking the right tool'])
  })

  test('it stays when it is all there is, or when it failed', () => {
    expect(stepsShown(brand, null, [picking]).n).toBe(1)
    expect(workSteps([picking, { label: 'Finding a tool' }])).toHaveLength(2)
    const failed = { ...trace(), steps: [{ ...step(picking.label, 0, 10), outcome: 'error' as const }, step(read.label, 10, 20, 'tool', 1, read.tool)] }
    expect(stepsShown(brand, failed, undefined).n).toBe(2)
    expect(stepsShown(brand, failed, [picking, read]).n).toBe(2)
  })
})
