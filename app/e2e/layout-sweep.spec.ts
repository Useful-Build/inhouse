// Every state in states.ts fits its window, at four desktop sizes: nothing is cut off, covered or out of reach, nothing
// already drawn moves by itself while the page settles, and Escape on a pop-up leaves the keyboard somewhere real. The
// screenshots can't say this: a baseline with the fault in it is simply accepted, and they're taken at one size. The rules
// are in support/layout-rules.ts; a state added to states.ts is held to them from that day.
import { expect, test } from './csp.js'
import { openState, pointerAway, STATES } from './states.js'
import { layoutFaults, layoutStill, POPUPS, recordMoves } from './support/layout-rules.js'
import type { Fault } from './support/layout-rules.js'

const WINDOWS = [{ width: 1440, height: 900 }, { width: 1100, height: 700 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]
/** The browser's layout-shift score a page may add up to while it settles (0.1 is where the web calls a page unsteady). */
const MOVES = 0.05

// Faults that are there today. Each must still be found in every state it names, or the sweep fails: this list only shrinks.
// `element` is part of the element's description in the failure message.
const KNOWN: { states: string[]; rule: Fault['rule']; element: string; why: string }[] = [
  { states: ['act-activity'], rule: 'moves', element: 'read 3 tools', why: "the agent's actions land after the lines and push them 270px down" },
  { states: ['act-channel-slack', 'act-slack-link', 'pop-slack-channels'], rule: 'moves', element: 'In channels', why: 'the channels land after the rest of the page and push it 355px down' },
  { states: ['act-chat-charts'], rule: 'moves', element: 'one of each type', why: 'the chat follows the answer it asked for up the page' },
  { states: ['act-quiet-day', 'act-quiet-day-off', 'act-today-paused', 'act-today-handled'], rule: 'moves', element: 'Good morning, Sam.', why: "a scene's code lands after Today's frame, which then makes room for the header" },
  { states: ['act-library', 'act-library-select'], rule: 'spills', element: 'role=radio', why: 'at 1100px the count on the last file type runs out of the row' },
  { states: ['act-today-ask'], rule: 'reach', element: 'today-tab-todo', why: 'on a short window the lift for the open composer takes the top 5px off the switch' },
  { states: ['act-approvals'], rule: 'shortened', element: 'data-kicker-word', why: "at 1100px a card's kicker ends in dots, and the card has no other place that says it" },
]
const unknown = KNOWN.flatMap(k => k.states).filter(name => !STATES.some(s => s.name === name))
if (unknown.length) throw new Error(`KNOWN names states that states.ts doesn't have: ${unknown.join(', ')}`)

// Less motion, so a resize settles at once; the page's places are the same. No trace: the message says what's wrong, the
// failure's screenshot shows it, and recording each step of every state costs more than the sweep itself.
test.use({ contextOptions: { reducedMotion: 'reduce' }, trace: 'off' })

for (const s of STATES) {
  test(s.name, async ({ page }) => {
    const moved = await recordMoves(page, MOVES)
    await openState(page, s, 'light')
    await layoutStill(page)
    const found = new Map<string, { fault: Fault; at: string[] }>()
    const keep = (faults: Fault[], at: string) => {
      for (const fault of faults) {
        const key = `${fault.rule}: ${fault.element} ${fault.says}`
        const seen = found.get(key) ?? { fault, at: [] }
        found.set(key, { ...seen, at: [...seen.at, `${at} by ${fault.px}px`] })
      }
    }
    keep(await moved(), 'opening at 1440x900')
    for (const size of WINDOWS) {
      await page.setViewportSize(size)
      await pointerAway(page)
      await layoutStill(page)
      keep(await layoutFaults(page), `${size.width}x${size.height}`)
    }

    const known = KNOWN.filter(k => k.states.includes(s.name))
    const covers = (k: (typeof KNOWN)[number], f: Fault) => k.rule === f.rule && f.element.includes(k.element)
    const problems = [
      ...[...found].filter(([, { fault }]) => !known.some(k => covers(k, fault))).map(([key, { at }]) => `${key} (${at.join(', ')})`),
      ...known.filter(k => ![...found.values()].some(({ fault }) => covers(k, fault))).map(k => `KNOWN has "${k.rule}: ${k.element}" for this state, and it's gone: take the state off that line`),
    ]
    expect.soft(problems, `${s.name}:\n${problems.join('\n')}`).toEqual([])

    const popups = page.locator(POPUPS).filter({ visible: true })
    for (let open = await popups.count(); open > 0; open = await popups.count()) {
      await page.keyboard.press('Escape')
      await expect.poll(() => popups.count(), { message: 'Escape closes the pop-up' }).toBeLessThan(open)
      await expect.poll(() => page.evaluate(() => document.activeElement?.localName ?? 'body'), { message: 'after Escape the focus is on something real, not on the page' }).not.toBe('body')
    }
  })
}
