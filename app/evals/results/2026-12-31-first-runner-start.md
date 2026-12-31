# The first runner start after a deploy (2026-12-31)

## The question

Issue #2148: on the sandbox, the first start after a deploy took 7.9 to 9.1 s, of which 6.1 to 7.0 s had no name in the
turn's timing record. Where does that time go, which part is ours, and what does it cost on house?

## What ran

All on 2026-12-31, on main at `8991a5033` plus this branch. Model calls are the sandbox's scripted model, so every
number is Inhouse's own overhead. No model spend. About 4 hours of GitHub runner time.

| What | How | Raw lines |
|---|---|---|
| The speed bench, once | `sandbox-test-deploy -f full=true -f only="real/speed-bench.spec.ts"`, with the record's new `placements` | `2026-12-31-first-runner-start/before-speed-bench-run-52903212547.jsonl` |
| First starts, 4 deploys | `-f only="real/first-start.spec.ts"` at `c707fa1d2`: five turns, each after every container was stopped | `before-first-start-run-5290*.jsonl` |
| The same with the re-warm and connection groups, 2 deploys before the fix (`8fa12aa40`) and 2 after (`930686c49`) | the same spec | `before-first-start-run-5291*.jsonl`, `after-first-start-run-*.jsonl` |
| house, read only | Workers Logs and Traces for the five releases of 12-29 and 12-30; Langfuse `turn` spans for 6 days (756 turns), numbers and fixed codes only | not kept: they are production traces |
| History | the five slow first starts already in this folder (`2026-12-10-speed-after-sandbox-run1.jsonl`, `2026-12-17-speed-regressions/`) and run 50128445584 | as named |

Cloudflare's Containers docs were read the same day (rollouts, `monitor()`, cold starts).

## The numbers

### 1. The unnamed 6 s: most likely a placement that ran twice, and no measured turn has hit it since

| | Old slow first starts (12-10 to 12-17, n=6) | First start after a deploy today (n=5) | Every cold start today (n=40 + 5 in the bench) |
|---|---|---|---|
| `start_ms` | 7,886 to 9,111 | median 1,789, range 1,235 to 23,086 | median 1,307, range 901 to 23,086 |
| `unaccounted_ms` | 6,088 to 6,979 | -15 to 119 | -15 to 285 |
| placements | not recorded | 1, admitted by the first runner asked | the same, 45 of 45 |

This part is inferred, not observed: the old records hold no placements. What is known is that the old record kept
only the last placement's time, and that each of the six old gaps is 5,000 ms plus 1,088 to 1,979 ms. The reading that
fits both is the placement queue's 5 s retry after a first placement in which every runner it asked failed to start
(a turn is queued as `no_runner` only once none is left to ask), then a second placement that worked and was the only
one counted. The record now adds every placement into `place_ms`, names the wait as `place_queue_ms` and lists each
placement with the runners it asked, so the next one is seen, not inferred.

No measured turn has hit it since 2026-12-18: 0 of 9 deploys measured from 12-25 on (this folder's 8 and run
51862509626), 0 of 45 cold starts today, and on house no turn in 7 days had an unnamed start gap over 1.5 s. I could not
tie its end to one commit: the runner and pool changed in several merges between 12-18 and 12-25.

Container starts do still fail right after a sandbox deploy. This PR's own sandbox logs (read by a reviewer) show both
runners' first generations exiting before they came up, about every 6 s for close to a minute, while warm-up retried.
No measured turn paid for them, because the specs send only after warm-up has passed. A send in that window with no
drain on could still be queued, and would now show as `place_queue_ms`.

### 2. What a cold start costs now

Sandbox, per turn, median (range):

| Group | n | Start (claim to live) | CLI and tool servers up, from the process's spawn |
|---|---|---|---|
| No connections, container stopped | 40 | 1.31 s (0.90 to 23.1) | 1.43 s (0.97 to 2.38) |
| 14 connections, container stopped | 20 | 1.50 s (0.97 to 2.91) | 2.6 s (1.15 to 5.67) |
| 14 connections, container running, new chat | 20 | 0.31 s (0.26 to 0.37) | 1.0 s (0.69 to 1.57) |

One first start after a deploy took 23.1 s. All of it is named: the container's own boot marks say 128 ms for the
certificate step and then 21.4 s until our Node code ran, against 0.2 to 0.6 s on the other 39 of that group. That is the platform
reading a just-pushed image on a host that doesn't have it yet. It is Cloudflare's.

house, 6 days: 6 turns started a container. `start_ms` was 1,271 to 2,448 ms, all in `place_ms`, and the first word came
4.1 to 6.9 s after the runner took the run.

### 3. What a release does to the warm runner (house)

Each of the five releases: warm-up started both runners (0.65 to 1.9 s, one 7.3 s), and 16 to 100 s later both exited
with a platform stop that carries no exit code (`container_exited` with `how: "Error"`: the rejection the fix acts on;
a clean `exit 0` would not qualify). The kept-warm runner came back 46 s to 3.5 minutes later, on its
5-minute alarm or on a send, which then paid a container start. Cloudflare's docs say why: a deploy returns when the
image rollout starts, and each instance is replaced after it on its own schedule.

### 4. The fix, before and after

The spec's `rewarm` group: a turn, an app open, then the test control stops `runner-0`'s container and nothing is
sent. Time until that runner starts a container again:

| | n | Median | Range |
|---|---|---|---|
| Before (`8fa12aa40`) | 6 over 2 deploys | 293.9 s | 292.7 to 295.1 s |
| After (`930686c49`) | 6 over 2 deploys | 10.0 s | 9.5 to 10.6 s |

Cold starts themselves did not move, as expected: start 1.32 s median before (n=30), 1.24 s after (n=10).

## The seven checks

- **Limiter.** Before: the 5-minute keep-warm alarm. After: the 10 s the fix waits, by design.
- **Tuned.** 10 s is a choice, not a measured best. It leaves room for a container the platform stops twice in a row.
- **Limits.** The fix moves the alarm at most 3 times in 10 minutes, counted in the Runner's storage. The after runs stop the container with the test control, not a real rollout, so the check on the next house release still matters. The spec's three stops fit inside that on purpose; a fourth would wait for the 5-minute alarm.
- **Errors.** Every turn ended `done`, every run passed. The bench run ended red on its own S1 budget for first words, not on a failed turn.
- **Reproduces.** 6 of 6 before and 6 of 6 after, on four separate deployments.
- **Matters.** On house the gap is the minutes after each release, when the smoke and the first people back arrive.
- **Happened.** The time is the runner's own container generation rising, read from its storage, not a log line.

The before numbers are close to 295 s and not spread over 0 to 300 because the turn before each stop re-arms the alarm
through app open. On house the wait depends on where the alarm stands, which is the 46 s to 3.5 minutes seen there.

## Conclusion

- The 6 to 7 s was ours, as far as the old numbers can say: a first placement whose runners failed to start, retried after the queue's 5 s, and a record that hid it. That is inferred from the arithmetic. No measured turn has hit it since 2026-12-18, and the record can't hide it again.
- A cold start today is 1.2 to 2.1 s to start, plus 1 to 2.4 s for the session process. That is in line with the 1 to 3 s Cloudflare gives for a container cold start.
- Cloudflare's: the start of a container itself (0.9 to 2 s), the rare slow first start on a host without the new image (21 s, 1 of 45), and the rollout stopping warmed runners.
- Ours, fixed here: the kept-warm runner now comes back about 10 s after an outside stop its object was watching, not up to 5 minutes later. A stop the object missed (it was evicted meanwhile; twice in 5 days on house) still waits for the alarm.

## What changed because of it

- `TurnTimingSchema` gained `start.place_queue_ms` and `placements`; `place_ms` is now every placement's sum.
- The Runner pulls its keep-warm alarm forward after an outside stop.
- `e2e/real/first-start.spec.ts` is the baseline for the `durable_object` scheduling policy move (#3342): run it before and after, and compare the `cold` and `rewarm` groups.
- Left open as issues: #3345 (the session process's own start, 1 to 6 s when none is ready) and #3346 (the release's warm-up runs before the rollout ends).
