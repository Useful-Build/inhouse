# Speed milestone: before and after on the house (2026-12-10)

**Verdict.** Faster for follow-ups and long answers, about 2 times to first words. A new chat and a tool read are only
slightly faster (1.1 to 1.2 times): on a deployment with real connections the prompt build and the tool servers'
connect dominate, and this milestone didn't shorten either.

## The question

How much sooner does a person on the house see an answer after the Speed release (`main` at `f9016703`), measured in
the page with the same script as before it?

## What ran

- The house, signed in through the owner's browser, model "Fast", viewport 1440 by 900, one tab.
- Before: 13:10 to 13:56 UTC. After: 19:56 to 20:17 UTC, about 10 minutes after the release went live.
- Same script, order and waits both times: six new chats, six follow-ups in one chat, two follow-ups after 6.5
  minutes idle, four tool reads (three latest Shopify orders), three 300-word answers, then reload, open a chat,
  switch chat and Settings. Clock: `performance.now()` in the page, from the Send click to the first and last growth
  of the answer's text (DOM commit).
- One change to the script for the after-run: the answer's text also counts the live words element, which did not
  exist before the release. The definitions (first growth, last growth) are unchanged.
- Raw: `2026-12-10-speed-house-before.json`, `2026-12-10-speed-house-after.json` (answer text removed).
- Cost: 21 short real-model turns per side on the house's own spending cap, a few cents.

## Numbers

Medians, worst run in brackets.

| What a person does | Before | After | Times faster | Runs |
|---|---|---|---|---|
| Follow-up, first words | 8.3 s (10.3 s) | 3.9 s (4.2 s) | 2.1 | 6 / 6 |
| Follow-up after 6.5 min idle, first words | 11.8 s (11.8 s) | 6.0 s (6.2 s) | 2.0 | 2 / 2 |
| 300-word answer, first words | 14.2 s (14.9 s) | 6.6 s (8.5 s) | 2.1 | 3 / 3 |
| 300-word answer, last word | 15.3 s (15.9 s) | 13.9 s (15.0 s) | 1.1 | 3 / 3 |
| New chat, first words | 7.6 s (8.7 s) | 7.0 s (8.0 s) | 1.1 | 6 / 6 |
| Tool read, answer | 10.9 s (19.4 s) | 9.2 s (9.9 s) | 1.2 | 4 / 4 |
| Open a chat | 1.17 s (1.71 s) | 0.74 s (1.31 s) | 1.6 | 5 / 5 |
| Settings | 0.30 s (0.54 s) | 0.21 s (0.35 s) | 1.4 | 3 / 3 |
| Reload to ready | 1.18 s (1.19 s) | 1.00 s (1.05 s) | 1.2 | 3 / 3 |
| Switch chat | 0.82 s (1.07 s) | 0.74 s (0.94 s) | 1.1 | 5 / 5 |

- Follow-ups no longer slow down as a chat grows: 7.5 s rising to 10.3 s over six messages before, 3.8 to 4.2 s after.
- A 300-word answer arrived as about 20 updates inside 1 s at the very end before; after, about 100 updates spread
  over 6 to 7 s from its first words.

## Where a new chat's 7 s goes (the house's timing records, six turns)

| Phase | Time |
|---|---|
| Send click to the server taking the send | about 1.05 s |
| Turn start in the Worker (`start_ms`), of which the prompt build (`prompt_ms`) | 1.7 to 1.9 s, of which 1.55 to 1.6 s |
| Container to the first model request, with a spare taken | 2.6 to 2.7 s, of which 2.35 s is the tool servers' connect |
| Container to the first model request, fresh | 3.0 to 3.5 s |
| The model's first token | 0.9 to 1.2 s |

On the sandbox, which has no real connections, the prompt build is 0.3 to 0.5 s and the connect is short, so the
bench did not show these two costs. The start-ahead spare is taken on the house (spawn at 1 ms), but its first turn
still connects each tool server.

## The seven questions

1. **Limiter.** Follow-up: the prompt build and the send's own round trips. New chat: the prompt build and the
   tool servers' connect. Long answer's last word: the model's writing speed.
2. **Tuned alike.** Same script, model, viewport, account and chats. Different time of day.
3. **Limits.** A kept session skips user, spawn, CLI start and connect (about 3 s in the fresh marks) and the
   follow-up gained about 4.4 s; the rest matches the lighter turn end and the admit check.
4. **Errors.** None on either side: no error text, no timeout, no approval card, every answer read back.
5. **Repeats.** 2 to 6 runs per row, one session per side. The follow-up and long-answer gains are far outside the
   spread. The new-chat gain (0.6 s) is inside it: treat as no measurable difference.
6. **Does it matter.** These are the waits a person sees, measured in the page.
7. **Did it happen.** The after-run's turns show the kept session and spare marks in the timing records, and the
   long answers' text grew in about 100 steps.

## Sandbox confirmation of the start-ahead spare

A third sandbox run on the final fleet head (`2026-12-10-speed-after-sandbox-run3.jsonl`, 12 of 12 passed): 6 of 8
spaced new chats took a spare; first words 2.15 s with a spare against 2.86 s fresh in the same run.

## What changed because of it

The next speed work is aimed at what the house shows, not the sandbox: the hub's one-at-a-time account walk inside the
prompt build, reusing the prompt the start-ahead already built, the tool servers' connect on a spare's first turn,
and a status line that says what the wait is. The bench needs a sandbox with real-shaped connections to see these.
