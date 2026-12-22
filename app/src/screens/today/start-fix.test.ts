// Pressing a card's button. Ways it could go wrong, written first: two presses make two tasks; a refusal says nothing, or
// the code's words; someone who left Today is pulled into the task; a teammate who was first isn't named; a press after a
// refusal still shows the old one.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ startFix: vi.fn(), openChat: vi.fn(), showToast: vi.fn(), page: 'today', model: { id: 'sonnet' } as { id: string } | null }))
vi.mock('../../agent', () => ({ agent: { startFix: fake.startFix, read: () => ({}), getSnapshot: () => ({ settings: {} }) } }))
vi.mock('../../state/derive', () => ({ activeMode: () => fake.model }))
vi.mock('../../state/store', () => ({ useUi: { getState: () => ({ page: fake.page, modelSel: 'sonnet', openChat: fake.openChat, showToast: fake.showToast }) } }))
const { refusalText, startFix, useFixStarts } = await import('./start-fix')

const nameOf = (id: string) => (id === 'm_priya' ? 'Priya' : 'A teammate')
const refused = () => useFixStarts.getState().refused
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}); fake.page = 'today'; fake.model = { id: 'sonnet' }; useFixStarts.setState({ going: {}, refused: {} }) })

describe('starting a fix', () => {
  test('a second press while the first is out sends nothing, and the task opens once', async () => {
    let land: (r: { taskId: string }) => void = () => {}
    fake.startFix.mockReturnValueOnce(new Promise(r => { land = r }))
    const first = startFix('p_a', nameOf)
    await startFix('p_a', nameOf)
    expect(useFixStarts.getState().going).toEqual({ p_a: true })
    land({ taskId: 'c_1' })
    await first
    expect(fake.startFix.mock.calls).toEqual([['p_a', 'sonnet']])
    expect(fake.openChat.mock.calls).toEqual([['c_1']])
    expect(useFixStarts.getState().going).toEqual({})
  })
  test('someone who left Today before the answer stays where they are', async () => {
    fake.startFix.mockImplementationOnce(async () => { fake.page = 'library'; return { taskId: 'c_1' } })
    await startFix('p_a', nameOf)
    expect(fake.openChat).not.toHaveBeenCalled()
  })
  test('a refusal stays on its own card until the next press', async () => {
    fake.startFix.mockRejectedValueOnce(new AgentError('forbidden', 'x', { reason: 'paused' }))
    await startFix('p_a', nameOf)
    expect(refused()).toEqual({ p_a: "Your Inhouse agent is paused, so it can't start until an admin resumes it." })
    fake.startFix.mockResolvedValueOnce({ taskId: 'c_1' })
    await startFix('p_a', nameOf)
    expect(refused()).toEqual({})
  })
  test('a teammate who was first is named beside the card, which shows their fix', async () => {
    fake.startFix.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: { by: 'm_priya' } }))
    await startFix('p_a', nameOf)
    expect(fake.showToast.mock.calls[0]?.[0]).toBe('Priya started on this first.')
    expect(refused()).toEqual({})
  })
  test('with every model off nothing is sent', async () => {
    fake.model = null
    await startFix('p_a', nameOf)
    expect(fake.startFix).not.toHaveBeenCalled()
    expect(refused().p_a).toBe('No model is on. An admin can turn one on in Settings.')
  })
})

test('every refusal the server gives has words that say what happened', () => {
  const words = (code: ConstructorParameters<typeof AgentError>[0], reason?: string) => refusalText(new AgentError(code, 'raw server words', reason ? { reason: reason as never } : undefined), nameOf)
  const said = [words('forbidden', 'paused'), words('invalid', 'model_off'), words('unavailable', 'draining'), words('conflict', 'waiting_answer'), words('not_found'), words('rate_limited'), words('unavailable')]
  expect(new Set(said).size).toBe(said.length)
  for (const s of said) expect(s).not.toContain('raw server words')
  expect(refusalText(new Error('boom'), nameOf)).toBe('Something went wrong. Try again.')
})
