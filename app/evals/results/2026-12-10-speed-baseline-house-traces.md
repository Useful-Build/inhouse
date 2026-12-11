# Speed baseline from house traces, 2026-12-10: a turn takes 16.2 s at p50, and about 7.8 s of a one-call turn is our own overhead

Status: **done. Free, read-only. This is the server half of the Speed baseline.** The full baseline (browser side, per
phase, per tool call) is package P1 of the [Speed plan](../../../docs/history/2026-12-10-speed/plan.md).

## Question

Before any Speed work starts: how long does a turn on house take today, how much of that is the model, and how much is
ours? What can be said with the traces we already have, and what can't?

## What ran

- Who and when: the Speed plan's author (Claude Fable 5.2), 2026-12-10.
- Where: the house Langfuse project (the tracing milestone's export, one trace per turn).
- What: aggregate metric queries only (counts, percentiles and sums of latency and time to first token, grouped by
  model, by observation type and by trace). No prompt, answer, tool argument or name was read or stored.
- Data window: every turn recorded on 2026-12-09 (the first full day of export). 68 turns, 226 model calls, 194 tool
  calls.
- App version: house as released before 2026-12-09. Agent SDK 0.3.328, Claude Code 2.1.328.
- No script: the queries were typed against the metrics API by hand. The exact numbers returned are all in this file.
- Cost: $0. No model call and no run on any deployment.

## Numbers

| What | p50 | p95 | n |
|---|---|---|---|
| A whole turn (admitted to ended) | 16.2 s | 124.8 s | 68 turns |
| Sonnet 5.5 model call: time to first token | 1.07 s | 4.03 s | 58 calls |
| Sonnet 5.5 model call: whole call | 2.62 s | 9.36 s | 58 calls |
| Haiku 5.5 model call: time to first token | 0.78 s | 1.49 s | 168 calls |
| Haiku 5.5 model call: whole call | 1.38 s | 3.13 s | 168 calls |
| Wait for a person on an approval card | 27.5 s | | approval spans |

- A turn made about 3.3 model calls and 2.9 tool calls on average.
- Sonnet calls wrote 329 output tokens at p50.
- No Opus or Fable turn was in the window.
- Every tool span had a length of 0 ms (issue #1154), so tool time can't be read from these traces.

**Our own overhead.** For the 15 turns with exactly one model call, turn length minus the model call's length:

| | Value |
|---|---|
| Median | 7.8 s |
| Range | 4.2 s to 16.4 s |
| Examples (turn, model call) | 8,053 ms and 812 ms; 6,084 ms and 908 ms; 5,860 ms and 1,085 ms |

That overhead holds the start chain, the session process start, Claude Code's own start, tool server connections, the
checks before the model call, and the end of the turn (file save, the title wait, the last event batch).

## Vetting (the seven questions)

1. **The limiter.** Not named yet. These traces can't split the 7.8 s. The first runner spike ran a whole warm turn in
   2.9 to 3.4 s on a bare runner (`docs/decisions/p0-s1-runner.md`), so most of the overhead was added around the SDK.
   The timing record (P0) is what names it.
2. **Tuned?** This is production as it runs. Nothing was configured for the measurement.
3. **Limits.** A one-call turn can't be faster than its model call. The numbers respect that.
4. **Errors.** Not separated. Failed and stopped turns are in the 68. The long p95 includes turns that waited on a person
   (approval spans, p50 27.5 s), so the p95 is not all ours.
5. **Repeatable?** One day and one brand. The one-call sample is 15 turns. Treat every number as a first reading, not
   a budget.
6. **Does it matter?** A turn's length is what a person waits for the full answer. But it starts when the turn is
   admitted, not at the click, and it can't see when the first words appeared. Those are the numbers people feel most,
   and they are not here.
7. **Did it happen?** Yes for the model calls: each has a recorded first token and an end. The turn count was not
   checked against another source.

## Conclusion

- The model is not the slow part of a simple turn. On a one-call turn the model took about 1 s and we added about 8 s.
- The floor for first words is the model's own start: about 1.1 s on Sonnet 5.5 and 0.8 s on Haiku 5.5 at p50.
- Tool time and browser-side time are invisible today.

## What changed because of it

- The Speed plan sets its first-words target at 2 s against a floor of about 1.3 s, and its one-call turn target at 4 s.
- The plan puts the timing record (P0) and the browser bench (P1) before every other package.
- Session start cost is treated as unknown until P0 measures it, so the two hardest packages (a kept session and
  starting ahead) have a gate on that number.
