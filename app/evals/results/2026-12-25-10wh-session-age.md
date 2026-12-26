# A long chat's session process is replaced before the next message, not by it (2026-12-25)

## Question

A chat's kept session process may live 30 minutes. Main checks that only when the next message arrives: the old process
waits on, a session can't be started ahead beside it (`chat_busy`), and the message pays for a new one. Can the
replacement happen while nobody waits, within the same limit and with no more processes at once?

## Verdict

Yes. In a simulated two-hour chat, follow-ups that start cold go from 2 to 4 down to 0 at every gap tried.
How often real people hit this isn't known: no production data was read.

## What ran

`bench.ts.txt`: the real root and real session processes (the test fixture, no model) on a simulated clock. It asks for a
session ahead as the Worker does, after each answer and at the first key. One run a side (main `5283f6fe2`, then this
branch) on a busy 16 GB Mac. The counts follow from the simulated clock; a planned five runs a side were cut short.
Raw: `results.jsonl`.

## Numbers: two hours, first key 10 s before Send

| Minutes between messages | Follow-ups | Cold, before | Cold, after | Processes, before | Processes, after |
|---|---|---|---|---|---|
| 2 | 60 | 4 | 0 | 5 | 5 |
| 5 | 24 | 4 | 0 | 5 | 5 |
| 7 | 17 | 3 | 0 | 4 | 5 |
| 11 | 10 | 3 | 0 | 4 | 4 |
| 14 | 8 | 2 | 0 | 3 | 4 |

- First key 60 s before Send: the same counts.
- 1 minute apart: 0 cold on both sides. The 20-turn limit already ends a process at its turn's end.
- No ask for a session ahead (an older Worker's case): 4, 4, 3, 3 and 2 cold, the same on both sides.
- Never more than one process for the chat at once, on either side. Every turn finished and every transcript was whole.
- Process-minutes held over the chat and the hour after it, before and after: 135 and 134, 135 and 130, 134 and 134,
  125 and 116, 127 and 127.

## What got worse

- At gaps of 7 and 14 minutes, one more process start in two hours.
- A chat whose last answer comes in its process's last 5 minutes gets one more process, which waits up to 15 minutes
  for nobody. It then ends and nothing follows it (tested).
- If the session ahead is refused there (places or memory full), the next message is cold up to 5 minutes sooner.

## Limiter and what isn't shown

- First key before the 30 minutes and Send after them, with more than 5 minutes left at the last answer: still cold.
- A cold start costs about 3.4 s to the model against 0.3 s (the hunt's figures, not measured again here).
- The fixture starts faster than the real CLI: a message sent within its start-up waits for the rest of it.

## Conclusion

Ship it. The gain is about 3 s on roughly one message per 30 minutes of a chat in steady use.
