# Finished answers when a chat redraws (2026-12-25)

## Question

A step, a part or a change of the turn's state redraws the whole chat thread (14 times in one demo answer). Each time, every finished answer on screen was parsed from markdown again. How much goes away if a finished answer's text is left alone, and does the page stay the same?

## What changed

1. `markdown/renderer.tsx`: `linkSafety` and `disableAutolinkProtocols` are constants. Streamdown's memo compares both by identity, so with new ones on each draw it never skipped anything.
2. `Parts.tsx`: the text part is a `memo` with React's own comparison. The thread passes the same props as before; no comparator was written.

## What ran

`measure.mjs` in `2026-12-25-10wh-finished-answers/`: the real `Chats` screen on the demo client, in jsdom, React's development build. Main (`83c7f2171`) and the branch in turn (ABAB), five runs a side, plus one run with the constants alone. `old-*.jsonl` are five a side at 25 turns under `taskpolicy -b` (efficiency cores, a stand-in for an old device). Each turn is a question and an answer of about 900 characters with a list and a table. "Redraw" is one change to the thread that changes no answer.

Up to seven other jobs shared the Mac, so times swing 2 to 5 times between runs. The counts are exact and the same in every run. CPU time is the process's own, so it swings less than React's clock.

## Numbers

Counts, main to branch:

| Turns | Parses per redraw | Text parts drawn per redraw | Parses per whole answer | Parses per keystroke |
|---|---|---|---|---|
| 10 | 10 to 0 | 10 to 0 | 170 to 38 | 0 to 0 |
| 25 | 25 to 0 | 25 to 0 | 350 to 53 | 0 to 0 |
| 50 | 50 to 0 | 50 to 0 | 650 to 78 | 0 to 0 |
| 100 | 100 to 0 | 100 to 0 | 1,250 to 128 | 0 to 0 |
| 150, by scrolling back | 150 to 0 | 150 to 0 | not run | not run |

The whole-answer figures are of a new chat's first send, which names the chat and mounts its thread once more: one parse of each finished answer, on both sides. In a chat already named the branch parses none (the regression test counts from there: 225 on main, 0 here). The thread still redraws 14 times and draws every row each time.

Time, median (range) in ms:

| Turns | React per redraw | CPU per redraw | CPU per whole answer | Worst 50 ms window, React |
|---|---|---|---|---|
| 10 | 47 (19-74) to 12 (6-20) | 52 to 20 | 749 to 516 | 182 to 78 |
| 25 | 65 (38-143) to 19 (14-38) | 91 to 34 | 1,632 to 774 | 633 to 248 |
| 50 | 151 (79-258) to 53 (28-73) | 177 to 77 | 2,494 to 1,556 | 932 to 448 |
| 100 | 301 (161-529) to 157 (57-238) | 322 to 177 | 4,707 to 2,933 | 1,522 to 1,140 |
| 25, `taskpolicy -b` | starved, not usable | 399 (286-502) to 141 (97-214) | 5,440 to 2,904 | starved, not usable |

- **Constants alone**, 25 turns: parses 0 per redraw and 53 per answer, React about 35 ms per redraw (one run). The `memo` takes the rest.
- **Loading earlier pages:** each page of 25 turns parses only its own 25 answers. Main parsed every answer loaded so far (150 at the last page).
- **Dropped connection:** the link goes at the first words and is back a second later with 3 events replayed at once, over 25 turns: 327 parses to 48.
- **Same page:** the log's HTML hashes the same in all ten runs a scenario, and for the answers so does every state it passed through, in order (ids that are random per tab are masked).

## What got worse

Nothing measured. Opening a chat parses each answer once, as before. One question and one answer: 62 parses to 29, no slower. React now keeps the last props of each text part, which are strings the thread holds anyway.

## Limits

- jsdom has no layout or paint and this is React's development build, so the milliseconds are a guide to the ratio, not what a person's browser shows. Not checked in a browser.
- Past 100 rows (50 turns) a browser keeps far rows as stubs; jsdom has no `IntersectionObserver`, so all are drawn here. The real gain stops growing somewhere past 50 turns.
- Slow network doesn't apply: no request changes.
- What still costs time in a redraw is each row's shell: its steps line, its buttons and their tooltips.

## Conclusion

Finished answers are no longer parsed when the thread redraws. A redraw takes about 2 to 4 times less React time and about 2 to 2.7 times less CPU, and a whole answer over 25 turns about half the CPU.

Not done: rows that skip a redraw altogether (a prototype with frozen rows took 1.8 ms at 25 turns). A row reads the message list, the turn's view, the menu, the ratings and a dozen callbacks from the thread's own scope, so it needs the row moved into its own component with per-row values: a larger change to `Chats.tsx` with real ways to show something stale.
