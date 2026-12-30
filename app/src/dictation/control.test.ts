// @vitest-environment jsdom
// One composer's dictation against its field, with an engine that answers when the test says. It would fail if text from a
// dictation that was cancelled still landed, if a change made while the words write themselves in was undone, if the end of
// that movement took the next recording's trace away, or if the text landed any way but as an edit of the field.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DictationEngine } from './engine'

const env = vi.hoisted(() => ({ answers: [] as ((text: string) => void)[], inserted: [] as string[], slow: false }))
vi.mock('../agent', () => ({
  agent: {
    dictation: async (): Promise<DictationEngine> => ({
      canRun: () => true, slow: () => env.slow, ready: async () => {}, status: () => ({ state: 'ready', share: 1, left: '' }), subscribe: () => () => {},
      download() {}, cancelDownload() {}, remove: async () => {},
      listen: async () => ({ level: () => 0, cancel() {}, finish: () => new Promise<string>(done => { env.answers.push(done) }) }),
    }),
  },
}))
vi.mock('../state/store', () => ({ useUi: { getState: () => ({ showToast() {} }) } }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
vi.stubGlobal('DOMMatrixReadOnly', class { m41 = 0 })
vi.stubGlobal('matchMedia', () => ({ matches: true }))
Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation
// jsdom has no editing commands. As in a browser, an insert needs focus and a field that isn't read-only, stops at the
// field's length limit, and is heard at the page's root. That Undo takes it back is e2e/dictation.spec.ts's to prove.
document.execCommand = (_command, _ui, text = '') => {
  const el = document.activeElement
  if (!(el instanceof HTMLTextAreaElement) || el.readOnly) return false
  env.inserted.push(text)
  const room = el.maxLength < 0 ? text.length : Math.max(0, el.maxLength - el.value.length + el.selectionEnd - el.selectionStart)
  el.setRangeText(text.slice(0, room), el.selectionStart, el.selectionEnd, 'end')
  el.dispatchEvent(new InputEvent('input', { bubbles: true }))
  return true
}

const { DictationControl } = await import('./control')

let draft: string
let field: HTMLTextAreaElement
let control: InstanceType<typeof DictationControl>
const settled = () => new Promise(done => { setTimeout(done) })
const press = (key: string) => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }

beforeEach(() => {
  env.answers = []
  env.inserted = []
  env.slow = false
  document.body.innerHTML = '<div id="page"><textarea></textarea><div><div id="ink"></div></div></div>'
  field = document.querySelector('textarea')!
  field.value = draft = 'Draft I keep'
  control = new DictationControl({
    flex: () => false, open: () => true, box: () => null, field: () => field, value: () => draft, set: value => { draft = value },
    scope: () => 'today', names: () => new Set(),
  })
  control.setInk(document.querySelector<HTMLElement>('#ink'))
  // As React does: a render puts the draft it knows back into the field, and it hears of a change at the page's root.
  control.subscribe(() => { field.readOnly = control.busy; if (field.value !== draft) field.value = draft })
  document.querySelector('#page')!.addEventListener('input', () => { draft = field.value; control.movedOn() })
})
afterEach(() => { control.dispose() })

async function dictate() {
  await control.press()
  expect(control.view().phase).toBe('recording')
}

test('text that was ready when they cancelled never lands, nor in the next dictation', async () => {
  await dictate()
  press('Enter')
  expect(control.view().phase).toBe('finishing')
  env.answers[0]!('Cancelled words.')
  press('Escape')
  await settled()
  expect([control.view().phase, draft, field.value]).toEqual(['idle', 'Draft I keep', 'Draft I keep'])

  await dictate()
  press('Enter')
  press('Escape')
  await dictate()
  env.answers[1]!('Late words.')
  await settled()
  expect([control.view().phase, draft]).toEqual(['recording', 'Draft I keep'])
  press('Enter')
  env.answers[2]!('and these.')
  await settled()
  expect(draft).toBe('Draft I keep and these.')
})

test('a change made without a key while the words write themselves in is kept', async () => {
  await dictate()
  press('Enter')
  env.answers[0]!('and these.')
  await settled()
  expect([control.view().layered, draft]).toEqual([true, 'Draft I keep and these.'])
  field.value = 'Something else'
  field.dispatchEvent(new InputEvent('input', { bubbles: true }))
  expect([control.view().layered, draft, field.value]).toEqual([false, 'Something else', 'Something else'])
})

test('the text lands as one edit of the field, its space included, and is still drawn writing itself in', async () => {
  field.setSelectionRange(5, 5)
  await dictate()
  press('Enter')
  env.answers[0]!('That')
  await settled()
  expect([env.inserted, control.view().layered, draft, field.value]).toEqual([[' that'], true, 'Draft that I keep', 'Draft that I keep'])
  expect([document.activeElement === field, field.selectionStart, field.selectionEnd]).toEqual([true, 10, 10])
})

test('text that lands while a dialog holds focus goes to the draft, never into the dialog', async () => {
  const search = document.createElement('textarea')
  search.value = 'my search'
  document.body.append(search)
  await dictate()
  press('Enter')
  // As a dialog's focus trap does: focus that leaves it is taken back.
  field.addEventListener('focus', () => { search.focus() })
  search.focus()
  env.answers[0]!('and these.')
  await settled()
  expect([env.inserted, search.value, draft, field.value]).toEqual([[], 'my search', 'Draft I keep and these.', 'Draft I keep and these.'])
})

test('text longer than the field takes lands whole', async () => {
  field.maxLength = 15
  await dictate()
  press('Enter')
  env.answers[0]!('and these.')
  await settled()
  expect([control.view().layered, draft, field.value]).toEqual([true, 'Draft I keep and these.', 'Draft I keep and these.'])
})

test.each([[true, 'Dictation is slower in this browser'], [false, 'Almost there']])('where the model is slow (%s), a wait says "%s"', async (slow, says) => {
  env.slow = slow
  await dictate()
  vi.useFakeTimers()
  try {
    press('Enter')
    vi.advanceTimersByTime(600)
    expect(control.view().foot).toBe(says)
  } finally { vi.useRealTimers() }
})

test('the mic pressed again while the words write themselves in keeps the new recording drawn', async () => {
  await dictate()
  press('Enter')
  env.answers[0]!('and these.')
  await settled()
  expect(control.view().layered).toBe(true)
  await dictate()
  // Past the end of the last text's movement.
  await new Promise(done => { setTimeout(done, 300) })
  expect([control.view().phase, control.view().layered]).toEqual(['recording', true])
  field.dispatchEvent(new Event('pointerdown'))
  expect(control.view().layered).toBe(true)
  expect(document.querySelector<HTMLElement>('.dictation-head')?.dataset.open).toBe('true')
})
