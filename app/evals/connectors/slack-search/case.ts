// The supplier-delay case. Slack search ANDs keywords exactly, so "supplier delay" misses a
// message that says "ships 2 weeks late". The case passes when the answer finds the planted message. The orchestrator
// reruns it on Sonnet 5.6 at medium through the live check before any engineering change (the hub fallback,
// only if it still misses). Registering it in evals/cases.ts is an orchestrator line. Invented names only.
import type { Case } from '../../types.ts'

export const SLACK_SEARCH_CASE: Case = {
  id: 'C-SLACK-01',
  cat: 'connector',
  note: 'S4 miss: lexical AND search; the description says to try one distinctive word at a time',
  needs: ['slack_search_public'],
  chats: [
    {
      prompt: 'Did anyone mention a supplier delay?',
      expect: { tool: 'teamslack_slack_search_public', answer: [/kestrel/i, /2 weeks|two weeks/i] },
    },
  ],
}
