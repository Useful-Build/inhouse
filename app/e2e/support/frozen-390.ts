// Phone support is FROZEN (docs/decisions/0031-desktop-first-phone-frozen.md). A 390 px block inside a desktop-project
// spec registers only when PHONE=1, the same switch that gives the frozen phone projects their tests (playwright.config.ts),
// so a default run, CI included, never collects it and `PHONE=1 npx playwright test --list` still does. It is not
// `test.skip`: a skipped block would still sit in the inventory as a skip (scripts/test-inventory.mjs). Use it as
// `if (phoneOn) test(...)`, or filter a size list with `phoneOn || width >= 600`. The file isn't named for the phone: the
// phone project's `/phone/` test match would take a path with that word in it for a spec.
export const phoneOn = process.env.PHONE === '1'
