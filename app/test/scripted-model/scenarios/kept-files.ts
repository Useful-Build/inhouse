// Scripted scenarios for the PDFs a warm container keeps between a chat's messages, for e2e/api/attachments.spec.ts: four
// messages in one chat that holds one attached PDF. `kept-files-start` writes a PDF to outputs/; `kept-files-again` only
// reads; `kept-files-change` writes other bytes of the same size over both PDFs; `kept-files-after` only reads. Each answers
// the SHA-256 of the attachment and of the report, as Bash read them in the work folder, one a line.
import type { Scenario } from '../index.ts'
import { isMainLoop, resultBlock, resultIs, resultText } from './leak-check.ts'

export const KEPT_INPUT = '%PDF-1.7\n%brief-1\n'
export const KEPT_REPORT = '%PDF-1.7\n%report-1\n'
/** The same sizes as the two above, so only a hash tells them apart. */
export const KEPT_INPUT_ALTERED = '%PDF-1.7\n%brief-2\n'
export const KEPT_REPORT_REPLACED = '%PDF-1.7\n%report-2\n'

/** Writes `body` over `file` (a glob over exactly one file), in place. */
const write = (body: string, file: string): string => `printf '%s' '${body}' | tee ${file} > /dev/null`
const HASHES = 'sha256sum inputs/*.pdf outputs/report.pdf | cut -c1-64'

/** One Bash call of `command`, then its two hashes as the answer; a miss when it didn't print exactly two. */
function hashesAfter(id: string, ...writes: string[]): Scenario {
  return {
    turns: [
      { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: [...writes, HASHES].join(' && '), description: 'Hash the PDFs' } }], expect: isMainLoop },
      {
        content: [],
        contentFor: (r) => {
          const said = resultText(resultBlock(r, id) ?? {})
          const hashes = said.match(/\b[0-9a-f]{64}\b/g) ?? []
          if (hashes.length !== 2) throw new Error(`not two hashes: "${said.slice(0, 200)}"`)
          return [{ type: 'text', text: hashes.join('\n') }]
        },
        expect: resultIs(id, false),
      },
    ],
  }
}

export const KEPT_FILES_SCENARIOS: Record<string, Scenario> = {
  'kept-files-start': hashesAfter('toolu_scripted_kept_start', write(KEPT_REPORT, 'outputs/report.pdf')),
  'kept-files-again': hashesAfter('toolu_scripted_kept_again'),
  'kept-files-change': hashesAfter('toolu_scripted_kept_change', write(KEPT_INPUT_ALTERED, 'inputs/*.pdf'), write(KEPT_REPORT_REPLACED, 'outputs/report.pdf')),
  'kept-files-after': hashesAfter('toolu_scripted_kept_after'),
}
