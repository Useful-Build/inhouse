// @vitest-environment jsdom
// A file card's early read (panel/early-read.ts): ways it could break, written first:
//  - a finger going down on the card (the start of a scroll on a phone) downloads the file;
//  - a tap, or a mouse's main button going down, doesn't start the read before the panel asks for it.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('./panel/early-read', () => ({ startPanel: fake.start }))
const { FileCard } = await import('./FileChip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await vi.importActual('./panel/early-read')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.start.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const FILE = 'f_AAAAAAAAAAAAAAAAAAAAAA'
const render = (onOpen: () => void) => act(() => root.render(createElement(TooltipProvider, null,
  createElement(FileCard, { fileId: FILE, name: 'orders.csv', contentType: 'text/csv', bytes: 1200, onOpen }))))
const opener = () => host.querySelector<HTMLElement>('[data-file-open]')!
const down = (pointerType: string, button = 0) => act(async () => {
  opener().dispatchEvent(new PointerEvent('pointerdown', { pointerType, button, bubbles: true }))
  // The early read loads on the press (a dynamic import): let it land.
  await vi.dynamicImportSettled()
})

test('a touch going down on the card starts nothing; its tap opens the panel and starts the read', async () => {
  const onOpen = vi.fn()
  render(onOpen)
  await down('touch')
  expect(fake.start).not.toHaveBeenCalled()
  await act(async () => { opener().click(); await vi.dynamicImportSettled() })
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(fake.start).toHaveBeenCalledTimes(1)
  expect(fake.start.mock.calls[0]![0]).toEqual({ fileId: FILE, bytes: 1200, kind: 'sheet' })
})

test("a mouse's main button going down starts the read; another button doesn't", async () => {
  render(() => undefined)
  await down('mouse', 2)
  expect(fake.start).not.toHaveBeenCalled()
  await down('mouse')
  expect(fake.start).toHaveBeenCalledTimes(1)
})
