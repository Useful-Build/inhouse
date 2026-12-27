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

**What the nine PRs we recommend stop** (step 5, `replays.tsv`):

| PR | Check | Past bugs stopped |
|---|---|---|
| #2921 | Eleven known traps | 22 |
| #2972 | A reload shows the same chat | 11 |
| #2975 | Answers in any order | 8 (2 in part) |
| #2977 | Every page, any answer and any missing answer | 7 |
| #2968 | Every page fits its window | 5 (1 in part) |
| #2933 | Files that must agree | 4 |
| #2926 | A new column says who it names | 3 |
| #2917 | Lint that understands types | 3 (1 in part) |
| #2931 | An old tab can read a newer server | none replayed: 12 past releases changed an answer that open tabs refuse |

62 different bugs, because #2683 is stopped twice. 51 of them are in the list of 603, about 1 in 12, and 40 are product bugs. 99 replays were tried: 63 stopped the bug, 16 missed it, and 20 couldn't be replayed or fall outside the check.

Building them also found live bugs on `main`: eight in chats (fixed in #2972), nine in how lists settle after a change (#2975) and nine in what pages say while they load (#2977). The rest is filed as #2981, #2982 and #2989.

## Conclusion

- **90% isn't reachable.** One product bug in six needs a test written for that very bug.
- **Types and lint are the wrong place to look here.** The code is already strict. They could have stopped 1 fix in 30.
- **The tests that pay try what nobody thought of:** random orders, every page, every missing answer.

## Limits

- The checks were built with these bugs in view. How many new bugs they stop isn't known. To find out: a month after they merge, count the fixes since then and how many had one of these checks go red first.
- Step 4 is one model's reading, once. `sure` says how much it trusted each answer.
- Agents replayed their own checks. The reviewers ran some of them again, not all.

## Files

In `2026-12-27-guardrails-vs-past-bugs/`:

- `fixes.jsonl`: the 603 fixes, a line each: kind, class, cheapest check, how sure. The exact failing inputs are left out, and so is the cause wherever it touches security or privacy (159 lines), because this repo is public.
- `replays.tsv`: the 99 replays.
- `first-rules.txt`: how each of the first nine PRs' rules did.
- `scripts/`: what steps 2 to 4 ran. Give each a scratch folder; `extract.mjs` fills it from git.

```
node scripts/extract.mjs <repo> <fixes.tsv: number, merge commit, base> <scratch>/corpus   # and every merged PR into <scratch>/all
node scripts/trees.mjs <scratch>                                    # before and after files, for oxlint
node scripts/ox-score.mjs <scratch>                                 # built-in rules
node scripts/replay-types.mjs <repo> <scratch> <slot> <from> <to>   # rules that read types, stricter flags
node scripts/types-score.mjs <scratch>
node scripts/first-rules.mjs <scratch> all <0 to 3> 4               # the first nine PRs' rules, copied to <scratch>/first-rules
node scripts/first-rules-summary.mjs <scratch>
node scripts/traps-history.mjs <app folder> <part/parts> <scratch>  # the known traps, over every PR
```
