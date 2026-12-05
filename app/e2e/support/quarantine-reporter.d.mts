// Types for quarantine-reporter.mjs (build-support/quarantine.test.ts drives it). Playwright loads the .mjs itself.
/** The parts of Playwright's TestCase the reporter reads. */
export interface ReportedTest {
  id: string
  title: string
  location: { file: string }
  outcome(): string
  parent: { type: string; title: string; parent?: ReportedTest['parent']; project(): { name: string } | undefined }
}
export default class QuarantineReporter {
  constructor(options?: { file?: string; today?: string })
  printsToStdio(): boolean
  onError(): void
  onTestEnd(test: ReportedTest): void
  onEnd(result: { status: string }): { status: 'passed' } | undefined
}
