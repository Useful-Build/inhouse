# 0031. Desktop web first, phone frozen

- Status: accepted, 2026-12-05 (Wasim: "finalize that and you can implement", "Yes, I agree. Go for it.")
- Freezes: [0003](0003-phone-answer-actions.md), [0004](0004-phone-team-settings-read-only.md) and the phone half of [0016](0016-ship-recording-and-exact-sha-approval.md)
- Plan: none (a Lane 4 change to the test setup and the rules)

## Context

Desktop web is the product. Phone support cost a lot for what it gave: a second layout, ~170 `phone` branches inside
shared components, 22 `*-phone.spec.ts` specs, 124 of the 248 visual baselines, and `real-phone`, `ship-phone` and a
motion loop that re-ran desktop's work at 390px. Every UI change was designed, built, tested and reviewed twice.
No customer has asked for a phone.

## Decision

1. **Desktop web first.** Design, mockups, tests and reviews target 1440px, and narrow desktop windows down to about
   1024px must not clip.
2. **The phone layout stays, untouched.** No `phone` branch is removed or refactored. It is kept working only to the
   level of one smoke spec, `e2e/phone-smoke.spec.ts` (the `phone-smoke` project, 390x844, no screenshots, runs in
   every full browser CI run, the `e2e` jobs): the app opens on Today with no sideways scroll, the sidebar drawer opens and closes, and New chat
   opens.
3. **No new phone work.** No new phone screens, mockups, tests, baselines or reviews. A change that touches shared
   code keeps the phone branches compiling and the smoke green, and nothing more.
4. **Why the layout isn't removed.** `phone` is set by `(max-width: 760px)`, so a narrow desktop window gets the
   phone layout. Removing it would break those windows.
5. **What stops running by default.** The `phone`, `visual-phone`, `real-phone` and `ship-phone` projects stay
   registered, so a command that names one still works, but unless `PHONE=1` they match no test
   (`app/playwright.config.ts`); the motion check's phone loop is the same. The specs and the phone baselines stay in
   the repo, so the freeze is cheap to undo. On demand: `targeted.yml` sets `PHONE=1` (choose `phone`, `visual-phone`
   or `real-phone`); `baselines.yml`, `motion.yml` and `ship.yml` each take a default-off `phone` input
   (`-f phone=true`). By default `baselines.yml` uploads only desktop PNGs.
6. **Desktop specs that also check 390 are left alone** (about 20: menus, no-persona, library-polish,
   conversation-polish, photo, toasts and others). They run in the `desktop` project and are stripped of their 390px
   checks as they are next touched.

## How to unfreeze

1. `ci.yml`: set `PHONE: "1"` on the `e2e` jobs' Playwright step and on the `test-build` job's Playwright step, and add
   `--project=real-phone` back to the test-build command. Do the same `--project=real-phone` in
   `sandbox-test-deploy.yml`, with `PHONE: "1"` in its env.
2. `ship.yml`: pass `--project=ship-phone` again and set `PHONE: "1"` in the record steps (or dispatch with
   `-f phone=true`).
3. `package.json`: put `--project=visual-phone` back in the `test:visual*` scripts, and set `PHONE=1` for them.
4. Run `baselines` with `-f phone=true` and review the phone PNGs: they have drifted while frozen.
5. Restore the 390px rules in `DESIGN.md` §1 and `VERIFY.md`, and drop the "Frozen" lines from 0003, 0004 and 0016.
6. Fix what the frozen months broke, starting with the failures the phone projects report.

## Consequences

- Required CI runs about 40 percent fewer browser tests and drops the 390px re-run of every `real` spec. That is an
  estimate until the next runs.
- A phone-only regression beyond the smoke's three checks can ship unnoticed. That is the accepted trade.
