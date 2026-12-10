// The failure message of a count guard: a test that pins how much work a hot path does (calls, reads, steps in a row,
// writes) with counting fakes and no clock. A guard that fails has found a change that added work to the path (or took
// some away); the message names the path and says what to do, so the person reading the failure doesn't have to dig.
// Use it as the second argument of `expect(actual, countGuard(...))`.

/**
 * `path`: the hot path in plain words ("before a model call"). `what`: what is counted ("BrandAgent calls"). `file`: where
 * the pinned number is written (the test file's path under `app/`).
 */
export function countGuard(path: string, what: string, file: string): string {
  return (
    `Count guard: ${what} ${path} is not the pinned number. If this change adds work to that path, take it out or move it to ` +
    `the background; if it is on purpose, update the count in ${file} and say why in the PR.`
  )
}
