# Which checks would have stopped our past bugs (2026-12-27)

## Question

Wasim asked for CI checks that would have prevented 90% of our past breakages, simple ones first (types, lint). Which checks really stop the old bugs, and how far can they get us?

## What ran

No paid API runs: agents on the subscription, the laptop and normal CI.

1. **The list.** 620 of the 1,599 merged PRs up to #2954 fix something: every one titled "fix" and 37 others. 17 were left out, nearly all whole rounds whose fixes are in the list on their own. That leaves 603.
2. **Types and lint, replayed.** Every built-in oxlint rule, 30 rules that read types and three stricter compiler flags, on each PR's files before and after its fix. A rule stops a bug when it complains before the fix and not after.
3. **The first nine PRs' rules, replayed** the same way (#2917, #2921, #2923, #2926, #2929 to #2933 as first opened).
4. **Reading each fix.** Claude Opus 5.6 read all 603 diffs with one brief (`scripts/brief.md`) and named the cheapest general check that would have failed on the old code without knowing the bug.
5. **Putting old bugs back.** For each check we kept, the old fault was put into today's code and the check was run. It counts only if it goes red with the fault and green without it.
6. **The same again on `main`**, once all nine checks were merged.

## Numbers

**What each kind of check could stop, at the very most** (step 4: a judgement, not a test):

| Cheapest check that would do it | Of 603 fixes | Of the 460 product bugs |
|---|---|---|
| Types or lint | 21 (3%) | 7 (2%) |
| A test that lists every X and holds each to a rule | 177 (29%) | 156 (34%) |
| A test that tries random orders and inputs | 170 (28%) | 160 (35%) |
| A sweep of pages in a browser | 40 (7%) | 37 (8%) |
| A test in the real runtime | 37 (6%) | 24 (5%) |
| Only a test written for that very bug, or nothing | 158 (26%) | 76 (17%) |

So every general check anyone could name adds up to 83% of product bugs. Weighed by how sure the reader was of each, it's about half.

**What the first nine PRs' rules stopped** (step 3): 8 of 28 rules went off on a bug they were written for, 9 bugs of the 49 they named.

**What the nine PRs we recommend stop** (step 5, `replays.tsv`; step 6 corrected it from 62 bugs to 58):

| PR | Check | Past bugs stopped |
|---|---|---|
| #2921 | Eleven known traps | 20 |
| #2972 | A reload shows the same chat | 11 |
| #2975 | Answers in any order | 8 (2 in part) |
| #2977 | Every page, any answer and any missing answer | 7 |
| #2968 | Every page fits its window | 4 (1 in part) |
| #2933 | Files that must agree | 4 |
| #2926 | A new column says who it names | 2 |
| #2917 | Lint that understands types | 3 (1 in part) |
| #2931 | An old tab can read a newer server | none replayed: 12 past releases changed an answer that open tabs refuse |

58 different bugs, because #2683 is stopped twice. 50 of them are in the list of 603, about 1 in 12, and 39 are product bugs. 99 replays were tried: 62 stopped the bug (three of them a bug already counted), 17 missed it, and 20 couldn't be replayed or fall outside the check.

Building them also found live bugs on `main`: eight in chats (fixed in #2972), nine in how lists settle after a change (#2975) and nine in what pages say while they load (#2977). The rest is filed as #2981, #2982 and #2989.

## Measured again on `main` (step 6)

Every old bug that fits today's code was put back once more, on `main` at `0c1d4dfdf` with this section's PR on top (`measured-again.tsv`). With nothing put back, every check is green.

| PR | Put back | Went red |
|---|---|---|
| #2921 | the old files of 22 PRs | 22 |
| #2972 | 11 | 11 |
| #2975 | 8 bugs, as 10 faults | 8 faults in all 3 runs; #929 goes red in about 3 CI runs of 10, half of #2802 in 1 of 12 |
| #2977 | 7 | 7 |
| #2968 | 5 | 4: not #2881 |
| #2933 | the repo before 4 fixes | 4 |
| #2926 | 2 | 2 |
| #2917 | 5 | 3: not #1588 and #1162, as before |

What it changed:

- **58 bugs, not 62.** Three were counted twice: #1344 is the report that #1453 fixed, and #1654 and #1724 only carried #1641 and #1719. The fourth, #2881, isn't stopped at all: only a connected tool's longer button was too wide, and no demo page shows one. It has its own browser test.
- **The any-order test (#2975) could go red by itself**, in about 1 CI run of 50: 2 of 90,000 stories failed with nothing put back. Harsh stories, longer and with half the requests failing, make the rare ones common: 44 of 9,000 failed. Some of that was the client and some the test:
  - Two real faults in the client. After a failed read, a memory line somebody had just forgotten could come back until its forget was saved. And a setting the server refused to change could go back to an older value than the server had.
  - Three mistakes in the test. A change that waits behind another one didn't count as on its way. A chat whose start had failed was blamed for staying on screen, which it does on purpose. And a read the client drops, because a save crossed it, counted as having told it something.

  All five are fixed. Since then 0 of 480,000 stories fail, and 2 of 99,000 harsh ones: a CI run should almost never meet those two, and #3017 has them. The reload test (#2972) had no such failure in 8,000 tasks.
- **Its corrections needed checking too.** The first one made the test weaker: it still stopped every old bug, but [the review](https://github.com/Useful-Build/inhouse/pull/3012#issuecomment-8126993263) planted ten faults of its own and three got through. An eleventh got past the second. The last one was held against the test as merged, story by story: with each of the ten old bugs and the eleven planted faults, every story that failed there fails here too, and for the planted ones more do (`any-order-counts.tsv`).

**What the checks cost:**

- `npm run lint` on the laptop: 1.9 s before, 6.5 s after (medians of 6 runs each, in turn, 1.7 to 2.1 s and 5.9 to 7.5 s, on a busy machine). Reading types is what takes the time: oxlint alone went from 0.7 s to about 6 s.
- A full CI run: 6 to 8 minutes more test time, spread over 16 jobs (two runs read). A run didn't get longer: ten queue runs before took 543 to 1,223 s and six after took 522 to 789 s. Waiting for machines decides that, not these tests.
- The first load: 357.5 KB to 357.9 KB, under its limit of 358.1.

Every number behind these is in `costs.tsv`.

## Conclusion

- **90% isn't reachable.** One product bug in six needs a test written for that very bug.
- **Types and lint are the wrong place to look here.** The code is already strict. They could have stopped 1 fix in 30.
- **The tests that pay try what nobody thought of:** random orders, every page, every missing answer.
- **A test that draws at random needs a long count before it goes in.** 100 green stories say nothing about a failure in 1 of 45,000.
- **A change to such a test needs planted faults as well.** The old bugs alone said that nothing was lost.

## Limits

- The checks were built with these bugs in view. How many new bugs they stop isn't known. To find out: a month after they merge (around 2027-01-27), count the fixes since then and how many had one of these checks go red first.
- Step 4 is one model's reading, once. `sure` says how much it trusted each answer.
- Agents replayed their own checks. The reviewers ran some of them again, not all.

## Files

In `2026-12-27-guardrails-vs-past-bugs/`:

- `fixes.jsonl`: the 603 fixes, a line each: kind, class, cheapest check, how sure. The exact failing inputs are left out, and so is the cause wherever it touches security or privacy (159 lines), because this repo is public.
- `replays.tsv`: the 99 replays, with step 6's corrections in the notes.
- `measured-again.tsv`, `any-order-counts.tsv` (a list it doesn't name had no failure), `costs.tsv`: step 6.
- `old-bugs/`: the old faults as patches, by PR. Three of them (#1453, #2397 and #1878) touch security or privacy: all three are fixed, in this repo's public history.
- `planted/`: eleven made-up faults, to test the any-order test itself.
- `first-rules.txt`: how each of the first nine PRs' rules did.
- `scripts/`: what steps 2 to 4 and 6 ran. Give the first eight a scratch folder; `extract.mjs` fills it from git.

```
node scripts/extract.mjs <repo> <fixes.tsv: number, merge commit, base> <scratch>/corpus   # and every merged PR into <scratch>/all
node scripts/trees.mjs <scratch>                                    # before and after files, for oxlint
node scripts/ox-score.mjs <scratch>                                 # built-in rules
node scripts/replay-types.mjs <repo> <scratch> <slot> <from> <to>   # rules that read types, stricter flags
node scripts/types-score.mjs <scratch>
node scripts/first-rules.mjs <scratch> all <0 to 3> 4               # the first nine PRs' rules, copied to <scratch>/first-rules
node scripts/first-rules-summary.mjs <scratch>
node scripts/traps-history.mjs <app folder> <part/parts> <scratch>  # the known traps, over every PR
python3 scripts/put-back.py <results.json> <tree> [<tree> ...]      # step 6: each old bug put back, its check run
zsh scripts/repo-states.sh <repo> <tree> <folder with vitest>       # step 6: #2933 over the repo as it was
python3 scripts/count-any-order.py <tree> <stories> <first seed> [harsh] [against=<tree>] [<patch> ...]   # step 6: how often the any-order test fails
PROP_SEED=<1 to 4> VITE_PROP_RUNS=2000 npx vitest run --project server server/do/brand-agent/reload.property.test.ts   # step 6: the same for the reload test
```
