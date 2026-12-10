// Unit and store tests for the demo's long jobs, helpers and web switches.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from './mock'
import type { RunEvent, RunFrame } from './types'
import { JobSchema } from '../../shared/contract/jobs'
import { ChatPageSchema } from '../../shared/contract/chats'
import { RunFrameSchema } from '../../shared/contract/run-event'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function load() {
  vi.resetModules()
  const store = await import('../state/store')
  const { agent } = await import('./index')
  await import('../screens/chat/run')
  await (agent as unknown as MockAgent).preload()
  return { store, mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}

async function loadCold() {
  vi.resetModules()
  const store = await import('../state/store')
  const { agent } = await import('./index')
  await import('../screens/chat/run')
  return { store, mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}

async function reloadWithStorage(warm = false) {
  const savedStorage = new Map(storage)
  vi.resetModules()
  storage = savedStorage
  const store = await import('../state/store')
  const { agent } = await import('./index')
  await import('../screens/chat/run')
  const mock = agent as unknown as MockAgent
  if (warm) await mock.preload()
  return { store, mock, ui: () => store.useUi.getState() }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('demo seeded long jobs and bell notices (J2, J3, J4)', () => {
  test('catalog-audit returns a seeded running job with 2 helpers, Cancel ends it and notifies the bell', async () => {
    const l = await load()
    const job = await l.mock.job('catalog-audit')
    expect(job).toMatchObject({
      chatId: 'catalog-audit',
      state: 'running',
      outcome: null,
      progress: { label: 'Checking variant margins on Shopify', helpers: 2 },
    })

    const page = await l.mock.getChat('catalog-audit')
    expect(page.messages.some(m => m.role === 'event' && m.text === 'Your Inhouse agent carried on with this task by itself.')).toBe(true)

    const ended = await l.mock.cancelJob(job!.jobId)
    expect(ended).toMatchObject({ state: 'ended', outcome: 'cancelled' })
    // Cancelling an already-ended job is idempotent.
    expect(await l.mock.cancelJob(job!.jobId)).toMatchObject({ state: 'ended', outcome: 'cancelled' })

    const notices = l.mock.listNotifications()
    expect(notices[0]).toMatchObject({
      icon: 'error',
      text: 'A long job stopped',
      unread: true,
      link: { to: 'chat', id: 'catalog-audit' },
    })

    // Issue 637: marking the live job notice read flips unread to false.
    await l.mock.markNoticesRead([notices[0].id])
    expect(l.mock.listNotifications().find(n => n.id === notices[0].id)?.unread).toBe(false)

    // Cancelling the seeded job persists across reload.
    const reloaded = await reloadWithStorage()
    expect(await reloaded.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
  })

  test('seasonal-restock ran 2 h 14 min and ad-spend-audit stopped at its budget; both seed quiet bell notices', async () => {
    const l = await load()
    const done = await l.mock.job('seasonal-restock')
    expect(done).toMatchObject({ state: 'ended', outcome: 'done' })
    expect(done!.endedAt!.ms - done!.startedAt.ms).toBe(134 * 60_000)

    const restockPage = await l.mock.getChat('seasonal-restock')
    const carryOns = restockPage.messages.filter(m => m.role === 'event')
    expect(carryOns).toHaveLength(2)

    const budget = await l.mock.job('ad-spend-audit')
    expect(budget).toMatchObject({ state: 'ended', outcome: 'budget' })

    const notices = l.mock.listNotifications()
    expect(notices.find(n => n.text === 'A long job finished')).toMatchObject({ icon: 'check', link: { to: 'chat', id: 'seasonal-restock' } })
    expect(notices.find(n => n.text === 'A long job stopped')).toMatchObject({ icon: 'error', link: { to: 'chat', id: 'ad-spend-audit' } })
  })

  test('seeded lazy job and web chats match JobSchema and ChatPageSchema (issue 639)', async () => {
    const l = await load()
    for (const chatId of ['catalog-audit', 'seasonal-restock', 'ad-spend-audit', 'competitor-prices']) {
      const page = await l.mock.getChat(chatId)
      expect(() => ChatPageSchema.parse(page)).not.toThrow()
      const job = await l.mock.job(chatId)
      if (chatId === 'competitor-prices') expect(job).toBeNull()
      else expect(() => JobSchema.parse(job)).not.toThrow()
    }
  })

  test('First day hides seeded jobs and job notices', async () => {
    const l = await load()
    l.mock.setDemo({ scenario: 'First day' })
    expect(await l.mock.job('catalog-audit')).toBeNull()
    expect(l.mock.listNotifications()).toEqual([])
  })
})

describe('typed long tasks, Follow-up during running job, and Job budget (J1, J5)', () => {
  test('a typed long task finishes Turn 0 at max_turns, steps helpers 2 -> 1 -> 0 over 24s, and satisfies RunFrameSchema/JobSchema/ChatPageSchema', async () => {
    const l = await load()
    const frames: RunFrame[] = []
    await l.mock.createChat({ id: 'typed-job', title: 'Catalog audit' })
    const sent = await l.mock.send('typed-job', { clientTurnKey: 'typed-long-task-1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => frames.push(f))
    await run(60_000)
    off()

    for (const f of frames) expect(() => RunFrameSchema.parse(f)).not.toThrow()
    const events = frames.map(f => f.event)
    const rootIdx = events.findIndex(e => e.type === 'turn.finished' && e.turnId === sent.turnId)
    const startIdx = events.findIndex(e => e.type === 'job.started')
    expect(rootIdx).toBeGreaterThan(-1)
    expect(events[rootIdx]).toMatchObject({ type: 'turn.finished', outcome: 'failed', reason: 'max_turns' })
    expect(startIdx).toBeGreaterThan(rootIdx)

    const rootText = events.filter(e => e.type === 'part' && e.turnId === sent.turnId).map(e => (e.type === 'part' && e.part.type === 'text' ? e.part.text : '')).join('\n')
    expect(rootText).not.toContain('Opened a long job')

    const progress = events.filter((e): e is Extract<RunEvent, { type: 'job.progress' }> => e.type === 'job.progress')
    expect(progress.map(p => p.helpers)).toEqual([2, 1, 0])
    expect(events.find(e => e.type === 'turn.queued' && e.source === 'job')).toBeDefined()
    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome: 'done' })

    const page = await l.mock.getChat('typed-job')
    const typedJob = await l.mock.job('typed-job')
    expect(() => ChatPageSchema.parse(page)).not.toThrow()
    expect(() => JobSchema.parse(typedJob)).not.toThrow()
    expect(page.messages.some(m => m.role === 'event' && m.text === 'Your Inhouse agent carried on with this task by itself.')).toBe(true)
    expect(l.mock.listNotifications()[0]).toMatchObject({ icon: 'check', text: 'A long job finished', unread: true, link: { to: 'chat', id: 'typed-job' } })
  })

  test('typed long task starts cleanly a second time in the same chat and after an ended seeded job (H1)', async () => {
    const l = await load()
    await l.mock.createChat({ id: 'two-jobs', title: 'Two jobs' })
    const s1 = await l.mock.send('two-jobs', { clientTurnKey: 'two-jobs-key-01', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    await run(60_000)
    const j1 = await l.mock.job('two-jobs')
    expect(j1?.state).toBe('ended')

    const s2 = await l.mock.send('two-jobs', { clientTurnKey: 'two-jobs-key-02', text: 'Run a deep audit on drinkware', model: 'opus' })
    await run(60_000)
    const j2 = await l.mock.job('two-jobs')
    expect(s2.turnId).not.toBe(s1.turnId)
    expect(j2?.jobId).not.toBe(j1?.jobId)
    expect(j2).toMatchObject({ state: 'ended', outcome: 'done' })

    const audit = await l.mock.job('catalog-audit')
    await l.mock.cancelJob(audit!.jobId)
    await l.mock.send('catalog-audit', { clientTurnKey: 'reopen-audit-01', text: 'Run a deep audit on packs', model: 'opus' })
    await run(60_000)
    expect(await l.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'done' })
  })

  test('a low Job budget stops a typed long task with outcome budget (including $1.20 <= $1.45)', async () => {
    const l = await load()
    await l.mock.setSetting('s:job_cap', '$1.20')
    const events: RunEvent[] = []
    await l.mock.createChat({ id: 'cap-job', title: 'Budget stop' })
    const sent = await l.mock.send('cap-job', { clientTurnKey: 'budget-job-1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => events.push(f.event))
    await run(60_000)
    off()

    const contTurnId = events.find((e): e is Extract<RunEvent, { type: 'turn.queued' }> => e.type === 'turn.queued' && e.source === 'job')?.turnId
    expect(contTurnId).toBeDefined()
    expect(events.some(e => e.type === 'part' && e.turnId === contTurnId)).toBe(false)
    expect((await l.mock.getChat('cap-job')).messages.some(m => m.turnId === contTurnId && m.role === 'agent')).toBe(false)
    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome: 'budget' })
    expect(await l.mock.job('cap-job')).toMatchObject({ state: 'ended', outcome: 'budget' })
    expect(l.mock.listNotifications()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped' })
  })

  test('Cancel job interrupts a freshly started live long job immediately', async () => {
    const l = await load()
    const events: RunEvent[] = []
    await l.mock.createChat({ id: 'cancel-live', title: 'Cancel live job' })
    const sent = await l.mock.send('cancel-live', { clientTurnKey: 'cancel-live-1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => events.push(f.event))
    await run(5_000)
    const liveJob = await l.mock.job('cancel-live')
    expect(liveJob?.state).toBe('running')
    await l.mock.cancelJob(liveJob!.jobId)
    await settle()
    await run(10_000)
    off()

    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome: 'cancelled' })
    expect(await l.mock.job('cancel-live')).toMatchObject({ state: 'ended', outcome: 'cancelled' })
  })

  test('cancelling mid-follow-up never emits a stale job.progress after cancellation (issue 643)', async () => {
    const l = await load()
    const events: RunEvent[] = []
    const audit = await l.mock.job('catalog-audit')
    const sent = await l.mock.send('catalog-audit', { clientTurnKey: 'followup-cancel-1', text: 'Which margin is lowest so far?', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => events.push(f.event))
    await run(200)
    await l.mock.cancelJob(audit!.jobId)
    await run(10_000)
    off()

    expect(events.filter(e => e.type === 'job.progress')).toEqual([])
    expect(await l.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled' })
  })

  test('interrupting a helper continuation step does not finish as done', async () => {
    const l = await load()
    const events: RunEvent[] = []
    await l.mock.createChat({ id: 'interrupt-job', title: 'Interrupt job' })
    const sent = await l.mock.send('interrupt-job', { clientTurnKey: 'interrupt-job-01', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => events.push(f.event))
    await run(12_000)
    const queuedCont = events.find((e): e is Extract<RunEvent, { type: 'turn.queued' }> => e.type === 'turn.queued' && e.source === 'job')
    expect(queuedCont).toBeDefined()
    await l.mock.interrupt(queuedCont!.turnId)
    await run(30_000)
    off()

    const contEnd = events.find(e => e.type === 'turn.finished' && e.turnId === queuedCont!.turnId)
    expect(contEnd).toMatchObject({ outcome: 'interrupted' })
    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome: 'cancelled' })
    expect(events.some(e => e.type === 'part' && e.turnId === queuedCont!.turnId)).toBe(false)
  })

  test('deleting a chat during a live job aborts the job without done and adds a stopped bell notice', async () => {
    const l = await load()
    for (const [chatId, delayMs] of [['del-between', 5_000], ['del-mid-step', 12_000]] as const) {
      const beforeNotices = l.mock.listNotifications().length
      const events: RunEvent[] = []
      await l.mock.createChat({ id: chatId, title: chatId })
      const sent = await l.mock.send(chatId, { clientTurnKey: `del-key-${chatId}`, text: 'Run a full catalog audit across every SKU', model: 'opus' })
      const off = l.mock.attach(sent.runId, f => events.push(f.event))
      await run(delayMs)
      await l.mock.deleteChats([chatId])
      await run(60_000)
      off()

      expect(events.find(e => e.type === 'job.ended')?.outcome).not.toBe('done')
      expect(events.some(e => e.type === 'run.finished')).toBe(true)
      expect(l.mock.listNotifications()).toHaveLength(beforeNotices + 1)
      expect(l.mock.listNotifications()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped', unread: true, link: { to: 'chat', id: chatId } })
    }
  })

  test('asking a follow-up inside catalog-audit answers the question and keeps the job running (J5)', async () => {
    const l = await load()
    const events: RunEvent[] = []
    const sent = await l.mock.send('catalog-audit', { clientTurnKey: 'followup-audit-1', text: 'Which margin is lowest so far?', model: 'opus' })
    const off = l.mock.attach(sent.runId, f => events.push(f.event))
    await run(20_000)
    off()

    expect(await l.mock.job('catalog-audit')).toMatchObject({ state: 'running', progress: { label: 'Checking variant margins on Shopify', helpers: 2 } })
    const part = events.find(e => e.type === 'part')
    expect(part && part.type === 'part' && part.part.type === 'text' ? part.part.text : '').toContain('33% net margin')
  })

  test('Regenerate on lazy job and web chats replays each seeded opening answer (issues 636 and 644)', async () => {
    const l = await load()
    const replay = async (chatId: string, q: string) => {
      const events: RunEvent[] = []
      const sent = await l.mock.send(chatId, { clientTurnKey: `regen-${chatId}-1`, text: q, model: 'opus' })
      const off = l.mock.attach(sent.runId, f => events.push(f.event))
      await run(15_000)
      off()
      const tr = await l.mock.getTrace(sent.turnId)
      const parts = events.filter((e): e is Extract<RunEvent, { type: 'part' }> => e.type === 'part').map(e => e.part)
      return { parts, traceTitle: tr?.title }
    }

    const bottles = await replay('competitor-prices', "Compare competitor prices for 750ml insulated bottles before Friday's email.")
    expect(bottles.parts.map(p => p.type)).toEqual(['table', 'text'])
    expect(bottles.traceTitle).toBe('Compare competitor prices for 750ml insulated bottles')

    const restock = await replay('seasonal-restock', 'Build a full restock plan across Shopify, ShipBob and open purchase orders for every SKU under 30 days of cover.')
    expect(restock.parts[0]).toMatchObject({ type: 'text' })
    expect(restock.traceTitle).toBe('Pull stock on hand across stores')

    const ads = await replay('ad-spend-audit', 'Compare every Meta Ads campaign over the last 90 days by contribution margin after returns and shipping.')
    expect(ads.parts[0]).toMatchObject({ type: 'text' })
    expect(ads.traceTitle).toBe('Audit 90-day Meta Ads contribution margin')

    const audit = await l.mock.job('catalog-audit')
    await l.mock.cancelJob(audit!.jobId)
    const auditReplay = await replay('catalog-audit', 'Audit gross margin across every SKU, factor in shipping and ad spend, and flag any variant under 35%.')
    expect(auditReplay.parts[0]).toMatchObject({ type: 'text' })
    expect(auditReplay.traceTitle).toBe('Audit gross margin across every SKU')
    // The question starts a new job; the cancelled one keeps its saved end.
    const again = await l.mock.job('catalog-audit')
    expect(again).toMatchObject({ state: 'running' })
    expect(again!.jobId).not.toBe(audit!.jobId)
  })
})

describe('helper traces and web switches (J6, J7, J8)', () => {
  test('helper traces include handoff, Researcher (Sonnet) reading apps, and Analyst (Opus) with Bash only (H2)', async () => {
    const l = await load()
    const tr = await l.mock.getTrace('catalog-audit-progress')
    expect(tr).not.toBeNull()
    expect(tr!.steps.some(s => s.kind === 'handoff' && s.label.includes('Asking a helper'))).toBe(true)
    expect(tr!.steps.some(s => s.kind === 'agent' && s.depth === 1 && s.label.startsWith('Researcher'))).toBe(true)
    expect(tr!.steps.some(s => s.kind === 'agent' && s.depth === 1 && s.label.startsWith('Analyst'))).toBe(true)
    expect(tr!.steps.some(s => s.kind === 'tool' && s.depth === 2 && s.label.startsWith('Bash ·'))).toBe(true)
    expect(tr!.steps.some(s => s.kind === 'model' && s.detail.startsWith('Sonnet 5.5'))).toBe(true)
    expect(tr!.steps.filter(s => s.kind === 'model').at(-1)?.detail.startsWith('Opus 5.5')).toBe(true)
  })

  test('Search the web, Read web pages, and Websites it may read change live answers and trace steps (J7, J8, H2)', async () => {
    const l = await load()
    await l.mock.createChat({ id: 'web-test', title: 'Web test' })
    const ask = async (key: string, text: string) => {
      const evs: RunEvent[] = []
      const s = await l.mock.send('web-test', { clientTurnKey: key, text, model: 'opus' })
      const off = l.mock.attach(s.runId, f => evs.push(f.event))
      await run(20_000)
      off()
      const tr = await l.mock.getTrace(s.turnId)
      const labels = tr?.steps.map(st => st.label) ?? []
      const texts = evs.flatMap(e => (e.type === 'part' && e.part.type === 'text' ? [e.part] : []))
      return {
        text: texts.map(p => p.text).join('\n'),
        // Demo parity: an answer that gives a source is marked checked, as the server marks every answer it stores.
        checked: texts.filter(p => /https:\/\//.test(p.text)).every(p => p.linksChecked === true),
        labels,
      }
    }

    // Search the web defaults to on, and the demo seeds its list of websites: it searches and reads a listed site.
    const defaultSearch = await ask('web-key-00', 'Search the web for competitor prices on insulated bottles')
    expect(defaultSearch.text).toContain('Checked the allowed websites')
    // A search result on a site the list doesn't hold is given as a source (the chat shows its address as text).
    expect(defaultSearch.text).toContain('Also in the search results (not opened): [Trailgear insulated bottles](https://trailgear.example.test/bottles/insulated-750)')
    expect(defaultSearch.labels).toContain('Searching the web')
    expect(defaultSearch.labels).toContain('Reading a web page')

    // Turn off Search the web -> refuses without Searching or Reading steps.
    await l.mock.setToggle('t:websearch', false)
    const offSearch = await ask('web-key-01', 'Search the web for competitor prices on insulated bottles')
    expect(offSearch.text).toContain('Search the web is turned off in Settings')
    expect(offSearch.labels).not.toContain('Searching the web')
    expect(offSearch.labels).not.toContain('Reading a web page')

    // With Search the web still off, a direct URL for an allowed host reads the page without Searching steps.
    await l.mock.setSetting('t:webfetch', 'trailgear.example.test')
    const urlFetch = await ask('web-key-url-01', 'Check https://trailgear.example.test/bottles')
    expect(urlFetch.text).toContain('[trailgear.example.test](https://trailgear.example.test)')
    expect(urlFetch.labels).toContain('Reading a web page')
    expect(urlFetch.labels).not.toContain('Searching the web')

    // Clear allowed websites and turn on Search the web -> snippets only, Searching step and no Reading step.
    await l.mock.setSetting('t:webfetch', '')
    await l.mock.setToggle('t:websearch', true)
    const emptyHosts = await ask('web-key-02', 'Search the web for competitor prices on insulated bottles')
    expect(emptyHosts.text).toContain('Websites it may read is empty')
    // The search's own results are the sources.
    expect(emptyHosts.text).toContain('Sources: [Trailgear insulated bottles](https://trailgear.example.test/bottles/insulated-750), [Peak Supply 750ml bottles](https://peaksupply.example.test/insulated)')
    expect(emptyHosts.labels).toContain('Searching the web')
    expect(emptyHosts.labels).not.toContain('Reading a web page')
    expect(emptyHosts.checked).toBe(true)

    // Add allowed host with Read web pages ON -> both Searching and Reading steps.
    await l.mock.setSetting('t:webfetch', 'trailgear.example.test')
    const ok = await ask('web-key-03', 'Search the web for competitor prices on insulated bottles')
    expect(ok.text).toContain('[trailgear.example.test](https://trailgear.example.test/)')
    // Listed, Trailgear is opened, not a search-only source; the unlisted Peak Supply result is.
    expect(ok.text).toContain('Also in the search results (not opened): [Peak Supply 750ml bottles](https://peaksupply.example.test/insulated)')
    expect(ok.checked).toBe(true)
    expect(urlFetch.checked).toBe(true)
    expect(ok.labels).toContain('Searching the web')
    expect(ok.labels).toContain('Reading a web page')

    // Turn off Read web pages -> snippet search skips Reading steps, and direct URL fetch refuses with neither step.
    await l.mock.setToggle('t:webfetch_on', false)
    const fetchOffSearch = await ask('web-key-03b', 'Search the web for competitor prices on insulated bottles')
    expect(fetchOffSearch.text).toContain('Read web pages is turned off')
    expect(fetchOffSearch.labels).toContain('Searching the web')
    expect(fetchOffSearch.labels).not.toContain('Reading a web page')

    const urlBlocked = await ask('web-key-04', 'Check https://trailgear.example.test/bottles')
    expect(urlBlocked.text).toContain('Read web pages is turned off in Settings')
    expect(urlBlocked.labels).not.toContain('Searching the web')
    expect(urlBlocked.labels).not.toContain('Reading a web page')
  })

  test('no list means no website; only the open mode is any public website; a list is exactly its hosts (B13, A2: webFetchMode)', async () => {
    const l = await load()
    await l.mock.createChat({ id: 'web-open', title: 'Web open' })
    const ask = async (key: string, text: string) => {
      const evs: RunEvent[] = []
      const s = await l.mock.send('web-open', { clientTurnKey: key, text, model: 'opus' })
      const off = l.mock.attach(s.runId, f => evs.push(f.event))
      await run(20_000)
      off()
      const tr = await l.mock.getTrace(s.turnId)
      return { text: evs.filter(e => e.type === 'part').map(e => (e.type === 'part' && e.part.type === 'text' ? e.part.text : '')).join('\n'), labels: tr?.steps.map(st => st.label) ?? [] }
    }
    // Never saved: the list is the default, so no website opens, and the answer points to an admin.
    const unlisted = await ask('open-key-00', 'Check https://anywhere.example.test/bottles')
    expect(unlisted.text).toContain("isn't in Websites it may read")
    expect(unlisted.text).toContain('An admin can add it there')
    expect(unlisted.labels).not.toContain('Reading a web page')
    // An admin's list opens exactly its hosts.
    await l.mock.setSetting('t:webfetch', 'anywhere.example.test')
    const listed = await ask('open-key-00b', 'Check https://anywhere.example.test/bottles')
    expect(listed.labels).toContain('Reading a web page')
    // The open mode: a public website no list names opens.
    await l.mock.setSetting('t:webfetch', '')
    await l.mock.setSetting('t:webfetch_mode', 'open')
    const anySite = await ask('open-key-01', 'Check https://anywhere.example.test/bottles')
    expect(anySite.text).toContain('[anywhere.example.test](https://anywhere.example.test)')
    expect(anySite.labels).toContain('Reading a web page')
    // Still any public website only: an address that isn't one is refused, as the egress's address block does.
    const local = await ask('open-key-02', 'Check http://localhost/admin')
    expect(local.text).toContain("localhost isn't a public website")
    expect(local.labels).not.toContain('Reading a web page')
    // A search reads the invented competitors without any list.
    await l.mock.setToggle('t:websearch', true)
    const search = await ask('open-key-03', 'Search the web for competitor prices on insulated bottles')
    expect(search.text).toContain('Checked these websites')
    expect(search.labels).toContain('Reading a web page')
    // Back to the list (the mode reset): the saved empty list is no website at all.
    await l.mock.setSetting('t:webfetch_mode', null)
    const none = await ask('open-key-04', 'Check https://anywhere.example.test/bottles')
    expect(none.text).toContain("isn't in Websites it may read")
    expect(none.labels).not.toContain('Reading a web page')
  })
})

describe('round 3 parity and plant regression tests (H1, H2, issue 707)', () => {
  test('Pause ends the seeded catalog-audit job on both cold and warm stores and persists across reload (H1, issue 759)', async () => {
    const cold = await loadCold()
    expect(cold.mock.loadedJobs()).toBeNull()
    await cold.mock.pause()
    expect(cold.mock.loadedJobs()).not.toBeNull()
    expect(await cold.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
    expect(cold.mock.listNotifications()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped', unread: true, link: { to: 'chat', id: 'catalog-audit' } })
    await cold.mock.resume()
    expect(await cold.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled' })

    // Reloading after Pause keeps catalog-audit ended instead of resurrecting it as running.
    const reloaded = await reloadWithStorage()
    expect(await reloaded.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
    reloaded.mock.reset()
    expect(await reloaded.mock.job('catalog-audit')).toMatchObject({ state: 'running', outcome: null })

    const warm = await load()
    expect(await warm.mock.job('catalog-audit')).toMatchObject({ state: 'running', outcome: null })
    await warm.mock.pause()
    expect(await warm.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
    expect(warm.mock.listNotifications()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped', unread: true, link: { to: 'chat', id: 'catalog-audit' } })
    const warmReloaded = await reloadWithStorage()
    expect(await warmReloaded.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
  })

  test('Delete then Undo ends catalog-audit cancelled, notifies the bell, and persists across reload (H1, issue 759)', async () => {
    for (const coldFirst of [true, false]) {
      storage.clear()
      const l = coldFirst ? await loadCold() : await load()
      if (coldFirst) expect(l.mock.loadedJobs()).toBeNull()
      else expect(await l.mock.job('catalog-audit')).toMatchObject({ state: 'running' })
      const before = l.mock.listNotifications().length
      await l.mock.deleteChats(['catalog-audit'])
      if (coldFirst) expect(l.mock.loadedJobs()).not.toBeNull()
      await l.mock.restoreChats(['catalog-audit'])
      expect(await l.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
      expect(l.mock.listNotifications()).toHaveLength(before + 1)
      expect(l.mock.listNotifications()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped', unread: true, link: { to: 'chat', id: 'catalog-audit' } })

      const reloaded = await reloadWithStorage()
      expect(await reloaded.mock.job('catalog-audit')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
    }
  })

  test('Pause ends a live long job both mid-step and in the first 4s, with one notice and nothing after (issue 707)', async () => {
    for (const [chatId, pauseAtMs] of [['pause-live-mid', 12_000], ['pause-live-gap', 4_000]] as const) {
      storage.clear()
      const l = await load()
      const events: RunEvent[] = []
      const beforeNotices = l.mock.listNotifications().length
      await l.mock.createChat({ id: chatId, title: chatId })
      const sent = await l.mock.send(chatId, { clientTurnKey: `${chatId}-key`, text: 'Run a full catalog audit across every SKU', model: 'opus' })
      const off = l.mock.attach(sent.runId, f => events.push(f.event))
      await run(pauseAtMs)
      expect(events.some(e => e.type === 'job.started')).toBe(true)
      if (chatId === 'pause-live-gap') {
        expect(events.some(e => e.type === 'turn.queued' && e.source === 'job')).toBe(false)
      }
      await l.mock.pause()
      await settle()

      const endedEvents = events.filter(e => e.type === 'job.ended')
      expect(endedEvents).toHaveLength(1)
      expect(endedEvents[0]).toMatchObject({ outcome: 'cancelled' })
      expect(await l.mock.job(chatId)).toMatchObject({ state: 'ended', outcome: 'cancelled' })
      const forChat = () => l.mock.listNotifications().filter(n => n.link.to === 'chat' && n.link.id === chatId)
      expect(forChat()).toHaveLength(1)
      expect(forChat()[0]).toMatchObject({ icon: 'error', text: 'A long job stopped', unread: true })
      // Pause ends both the live job and the seeded catalog-audit job (1 notice each).
      expect(l.mock.listNotifications()).toHaveLength(beforeNotices + 2)

      const countAtPause = events.length
      await l.mock.resume()
      await run(60_000)
      off()
      expect(events).toHaveLength(countAtPause)
      expect(forChat()).toHaveLength(1)
      expect(l.mock.listNotifications()).toHaveLength(beforeNotices + 2)
    }
  })

  test('typed long task, scripted limit turns, and long-job-run trace never narrate limits or budgets (issue 707)', async () => {
    const l = await load()
    const checkParts = async (chatId: string, key: string, text: string, scripted?: 'maxTurns' | 'turnBudget') => {
      await l.mock.createChat({ id: chatId, title: chatId })
      if (scripted) l.mock.scriptNextTurn(scripted)
      const events: RunEvent[] = []
      const sent = await l.mock.send(chatId, { clientTurnKey: key, text, model: 'opus' })
      const off = l.mock.attach(sent.runId, f => events.push(f.event))
      await run(60_000)
      off()
      const allText = events
        .filter((e): e is Extract<RunEvent, { type: 'part' }> => e.type === 'part')
        .map(e => (e.part.type === 'text' ? e.part.text : ''))
        .join('\n')
      expect(allText.length).toBeGreaterThan(0)
      expect(allText).not.toMatch(/step limit|spend budget/i)
    }

    await checkParts('words-typed', 'words-typed-01', 'Run a full catalog audit across every SKU')
    await checkParts('words-maxturns', 'words-maxturns1', 'Which orders are stuck over 3 days?', 'maxTurns')
    await checkParts('words-budget', 'words-budget-01', 'Which orders are stuck over 3 days?', 'turnBudget')

    const tr = await l.mock.getTrace('long-job-run')
    expect(tr).not.toBeNull()
    const labels = tr!.steps.map(s => `${s.label} ${s.detail}`).join('\n')
    expect(labels).not.toMatch(/step limit|spend budget/i)
  })
})

describe('round 2 parity fixes (issues 677, 678, 681, 682, 683, 684)', () => {
  test('Send now during a continuation or in the first 4s answers immediately and carries the job on (issue 677)', async () => {
    // Mid-continuation: Send now interrupts contTurn without cancelling the job, answers now, and resumes to done.
    const l1 = await load()
    await l1.mock.createChat({ id: 'now-mid', title: 'Now mid' })
    const ev1: RunEvent[] = []
    const root1 = await l1.mock.send('now-mid', { clientTurnKey: 'now-mid-root-01', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off1 = l1.mock.attach(root1.runId, f => ev1.push(f.event))
    await run(12_000)
    const urgent1 = await l1.mock.send('now-mid', { clientTurnKey: 'now-mid-ask-02', text: 'Which orders are stuck over 3 days?', model: 'opus', priority: 'now' })
    expect(urgent1.position).toBe('queued')
    await run(5_000)
    expect(ev1.some(e => e.type === 'part' && e.turnId === urgent1.turnId)).toBe(true)
    expect(await l1.mock.job('now-mid')).toMatchObject({ state: 'running', outcome: null })
    await run(40_000)
    off1()
    expect(ev1.filter(e => e.type === 'job.ended').map(e => (e.type === 'job.ended' ? e.outcome : null))).toEqual(['done'])
    expect(await l1.mock.job('now-mid')).toMatchObject({ state: 'ended', outcome: 'done' })
    expect(l1.mock.listNotifications()[0]).toMatchObject({ icon: 'check', text: 'A long job finished' })

    // First 4s gap before continuation starts: Send now wakes the pause, answers immediately, then finishes the job.
    const l2 = await load()
    await l2.mock.createChat({ id: 'now-gap', title: 'Now gap' })
    const ev2: RunEvent[] = []
    const root2 = await l2.mock.send('now-gap', { clientTurnKey: 'now-gap-root-01', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const off2 = l2.mock.attach(root2.runId, f => ev2.push(f.event))
    await run(4_000)
    expect(ev2.some(e => e.type === 'job.started')).toBe(true)
    expect(ev2.some(e => e.type === 'turn.queued' && e.source === 'job')).toBe(false)
    const urgent2 = await l2.mock.send('now-gap', { clientTurnKey: 'now-gap-ask-02', text: 'Which orders are stuck over 3 days?', model: 'opus', priority: 'now' })
    expect(urgent2.position).toBe('queued')
    await run(4_000)
    expect(ev2.some(e => e.type === 'part' && e.turnId === urgent2.turnId)).toBe(true)
    expect(await l2.mock.job('now-gap')).toMatchObject({ state: 'running', outcome: null })
    await run(40_000)
    off2()
    expect(await l2.mock.job('now-gap')).toMatchObject({ state: 'ended', outcome: 'done' })
  })

  test('limit turns never promote when a job already runs or a person turn waits queued (issues 678 and 684)', async () => {
    const l = await load()
    // Case 1a: typed long task while catalog-audit already runs ends failed(max_turns) with no new job.
    const evLive: RunEvent[] = []
    const sLive = await l.mock.send('catalog-audit', { clientTurnKey: 'live-limit-ask1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const offLive = l.mock.attach(sLive.runId, f => evLive.push(f.event))
    await run(10_000)
    offLive()
    expect(evLive.find(e => e.type === 'turn.finished' && e.turnId === sLive.turnId)).toMatchObject({ outcome: 'failed', reason: 'max_turns' })
    expect(evLive.some(e => e.type === 'job.started')).toBe(false)
    expect(await l.mock.job('catalog-audit')).toMatchObject({ jobId: 'j_demoCatalogAudit000001', state: 'running' })

    // Case 1b: scripted maxTurns/turnBudget while catalog-audit runs does not overwrite the running job.
    for (const [kind, reason] of [['maxTurns', 'max_turns'], ['turnBudget', 'turn_budget']] as const) {
      l.mock.scriptNextTurn(kind)
      const evScript: RunEvent[] = []
      const sScript = await l.mock.send('catalog-audit', { clientTurnKey: `live-script-${kind}`, text: 'Which orders are stuck?', model: 'opus' })
      const offScript = l.mock.attach(sScript.runId, f => evScript.push(f.event))
      await run(10_000)
      offScript()
      expect(evScript.find(e => e.type === 'turn.finished' && e.turnId === sScript.turnId)).toMatchObject({ outcome: 'failed', reason })
      expect(evScript.some(e => e.type === 'job.started')).toBe(false)
      expect(await l.mock.job('catalog-audit')).toMatchObject({ jobId: 'j_demoCatalogAudit000001', state: 'running' })
    }

    // Case 2: a queued person turn behind a limit turn blocks job promotion and runs right after.
    await l.mock.createChat({ id: 'queued-behind', title: 'Queued behind' })
    const evQ: RunEvent[] = []
    const first = await l.mock.send('queued-behind', { clientTurnKey: 'queued-first-01', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    const offQ = l.mock.attach(first.runId, f => evQ.push(f.event))
    await run(200)
    const second = await l.mock.send('queued-behind', { clientTurnKey: 'queued-second-2', text: 'Which orders are stuck over 3 days?', model: 'opus', priority: 'next' })
    await run(6_000)
    offQ()
    expect(evQ.find(e => e.type === 'turn.finished' && e.turnId === first.turnId)).toMatchObject({ outcome: 'failed', reason: 'max_turns' })
    expect(evQ.some(e => e.type === 'job.started')).toBe(false)
    expect(evQ.some(e => e.type === 'part' && e.turnId === second.turnId)).toBe(true)
    expect(await l.mock.job('queued-behind')).toBeNull()

    // Asking for "long job" by name no longer triggers a long job.
    await l.mock.createChat({ id: 'literal-long-job', title: 'Literal phrase' })
    const evPhrase: RunEvent[] = []
    const sPhrase = await l.mock.send('literal-long-job', { clientTurnKey: 'phrase-key-0001', text: 'Tell me about a long job', model: 'opus' })
    const offPhrase = l.mock.attach(sPhrase.runId, f => evPhrase.push(f.event))
    await run(10_000)
    offPhrase()
    expect(evPhrase.some(e => e.type === 'job.started')).toBe(false)
  })

  test('Reset demo mid-continuation drops post-reset history writes and job events (issue 681)', async () => {
    const l = await load()
    const seedCount = (await l.mock.getChat('stuck')).messages.length
    const sent = await l.mock.send('stuck', { clientTurnKey: 'reset-mid-cont1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    void sent
    await run(12_000)
    l.mock.reset()
    await run(60_000)

    const after = await l.mock.getChat('stuck')
    expect(after.messages).toHaveLength(seedCount)
    expect(after.messages.some(m => m.role === 'event')).toBe(false)
    expect(await l.mock.job('stuck')).toBeNull()
  })

  test('reloading with persisted readNotices mints fresh live job and notice ids (issue 682)', async () => {
    const first = await load()
    await first.mock.createChat({ id: 'reload-job', title: 'Reload job' })
    await first.mock.send('reload-job', { clientTurnKey: 'reload-job-key1', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    await run(60_000)
    const j1 = await first.mock.job('reload-job')
    await first.mock.createChat({ id: 'reload-cancel', title: 'Reload cancel' })
    await first.mock.send('reload-cancel', { clientTurnKey: 'reload-cancel-k', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    await run(5_000)
    const cancel1 = await first.mock.job('reload-cancel')
    await first.mock.cancelJob(cancel1!.jobId)
    const firstNotices = first.mock.listNotifications().filter(n => n.id.startsWith('job_'))
    expect(firstNotices.length).toBeGreaterThanOrEqual(2)
    await first.mock.markNoticesRead(firstNotices.map(n => n.id))

    const { mock: second } = await reloadWithStorage(true)

    await second.createChat({ id: 'reload-job-2', title: 'Reload job 2' })
    await second.send('reload-job-2', { clientTurnKey: 'reload-job-key2', text: 'Run a full catalog audit across every SKU', model: 'opus' })
    await run(60_000)
    const j2 = await second.job('reload-job-2')
    const audit2 = await second.job('catalog-audit')
    await second.cancelJob(audit2!.jobId)

    expect(j2!.jobId).not.toBe(j1!.jobId)
    expect(j2!.jobId).toMatch(/^j_[A-Za-z0-9_-]{22}$/)
    const secondNotices = second.listNotifications().filter(n => n.id.startsWith('job_'))
    expect(secondNotices).toHaveLength(2)
    expect(secondNotices.every(n => n.unread)).toBe(true)
  })

  test('limit turns and budget traces never mention step limits or budgets (issue 683)', async () => {
    const l = await load()
    for (const chatId of ['catalog-audit', 'seasonal-restock', 'ad-spend-audit']) {
      const page = await l.mock.getChat(chatId)
      const allText = page.messages.map(m => (m.role === 'agent' && m.part.type === 'text' ? m.part.text : m.role === 'user' || m.role === 'event' ? m.text : '')).join('\n')
      expect(allText).not.toMatch(/step limit|spend budget/i)
    }
    for (const id of ['catalog-audit-start', 'restock-plan-part1', 'ad-audit-part2']) {
      const tr = await l.mock.getTrace(id)
      const labels = tr!.steps.map(s => `${s.label} ${s.detail}`).join('\n')
      expect(labels).not.toMatch(/step limit|spend budget/i)
    }
    expect((await l.mock.getTrace('ad-audit-part2'))!.steps.some(s => s.kind === 'answer')).toBe(false)
  })
})
