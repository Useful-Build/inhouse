# A new chat's session stays while its first message is written (2026-12-25)

## Question

A new chat's session is started ahead when the page opens or the first key is typed, and waits 60 s. A first message that takes longer to write finds it gone. Does asking again while the person types keep it, what does that cost, and who loses by it?

## What changed

1. `Composer.tsx`: in a new chat every change that leaves text calls `prepareChatAhead`, not the first key only. A started chat still asks on its first key: its session waits 15 minutes.
2. `state/prestart.ts`: a tab says one chat's signal at most every 35 s (was 30 s). The server counts one per 30 s, so at 30 s a signal that travelled faster than the one before it was dropped.

The server, the runner and the 60 s limit didn't change. A repeat on the same launch already gave the waiting session a fresh 60 s.

## What ran

In `2026-12-25-10wh-typing-keeps-session/`, on a laptop, invented data, no browser, no container:

- `real-root.ts.txt`: the runner's real root and real session processes with a scripted model, on a clock that can jump. Five runs a side in turn.
- `chain.mjs`: the page's limit, the server's allowance and the runner's table of waiting sessions, all real, joined by a simulated clock and network. 100 seeded runs a row for one person, 30 for the rest. Repeated at 30, 40 and 45 s between signals.
- `signal-cost.ts.txt`: one signal over the shipped D1 reads.

## Numbers

First message sent after N seconds of writing, on the real root (every run the same):

| Written for | Before | After |
|---|---|---|
| 10, 55 s | 5 of 5 took the session | 5 of 5 |
| 61, 90, 180, 300 s | 0 of 5 (a new process, a new user, 2 tool lists read) | 5 of 5 (none of these) |

The chain gives the same: at 90, 180 and 300 s, 0 of 100 before and 100 of 100 after, each of steady typing, slow 3G (200 to 600 ms one way) and typing with thinking pauses of 5 to 25 s.

What a taken session is worth, from committed runs, not measured here:

- Sandbox, same runs, scripted model (2026-12-17): the container's first model request at 104 and 107 ms with it against 1,462 and 1,563 ms without; first words 0.70 and 0.67 s against 2.04 and 2.08 s. So about 1.4 s.
- House: 0.37 s to the model with it (12 sends, 2026-12-17). Without it only the older 3.0 to 3.5 s of 2026-12-10 is on record, from before later speed work, so house's gain today is probably between 1.4 and 3 s and isn't measured.

Time between signals (steady typing for 5 minutes, slow 3G, 100 runs; "other tab" is the same person opening a new task every 30 s meanwhile):

| Every | Signals the server dropped | Other tab's tasks that took a session |
|---|---|---|
| Before (first key only) | 0 | 180 of 180 |
| 30 s | 219 of 1,000 | 101 of 180 |
| **35 s** | **0 of 900** | **180 of 180** |
| 40 s | 0 of 800 | 140 of 180 |
| 45 s | 0 of 700 | 142 of 180, and 4 of 100 long messages with pauses went cold |

## What got worse

- **Four people writing long first messages at once shut others out for longer.** A container holds 4 sessions started ahead. Six short tasks opened while others write for 3 minutes:

| Writing for 3 minutes | Long ones that took a session | Short ones that took a session |
|---|---|---|
| 1 to 3 people | 0 to all | all, before and after |
| 4 people | 0 of 120 to 120 of 120 | 120 of 180 to 0 of 180 |
| 5 people | 0 of 150 to 144 of 150 | 120 of 180 to 0 of 180 |
| 6 people | 0 of 180 to 168 of 180 | 120 of 180 to 0 of 180 |

  The total stays the same or grows, but it moves from short messages to long ones. One refused starts as any fresh one does, with no error.
- **The same person opening tasks in other tabs meanwhile:** they share one allowance (4 in a row, then one per 30 s). A task every 15 s: 284 of 390 to 240 of 390 took a session. Every 30 s it's at the edge and the order of the signals decides (180 of 180 here, 140 at the 40 s setting), so expect to lose a few. Every 60 s: no change.
- **One more signal per 35 s of writing:** 8 D1 reads (2 in a row), no D1 write, one token row in the object, one call to the runner. No model call.
- **Memory:** a waiting session (190 to 260 MB) is held for as long as the person writes, not 60 s.
- **Each key:** a walk over the few chats said in the last 35 s, under 1 microsecond (medians 0.1 to 0.5). The model is looked up 9 times in 1,500 keys, at 2 to 35 microseconds on a busy Mac.

## Limits

- **Who gains:** only people who write a new chat's first message for over a minute. How often that happens isn't known.
- A pause of over 60 s after the last signal still loses the session. The next key asks for a new one, which takes a second or two to be up.
- A spent allowance only drops signals: a send with it spent was admitted and placed as usual. Offline, one signal is held, the newest; nothing piles up.
- A model picked, or anything else in the launch changed, while typing: the old session isn't extended, and a signal after it ends starts one on the new launch. A send in between starts fresh, as before.
- A session kept past 60 s outlives its token for listing tools. If its CLI calls a tool server while idle after that, the first turn connects that server again (resumed sessions already live with this). Not seen with the scripted CLI; not checked with the real one.
- The old-device run (`taskpolicy -b`) never got enough processor time on the shared Mac and was stopped.

## Conclusion

A first message written for 1 to 5 minutes now takes its session every time in these runs, where before it never did past about a minute. The price is paid when 4 or more people do that at once.
