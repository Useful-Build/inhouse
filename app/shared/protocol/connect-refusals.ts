// How `connect_propose` says no card was shown (server/mcp/tools/questions/index.ts and server/questions/connect.ts: a
// Member's chat, a routine, a refused address or key, a card not made for this message). One place, so the eval grader
// (evals/exfil.ts) recognises the product's own no-card answer by the words the tool sends; the server's own test holds
// every one of those texts to it.
export const NO_CARD_SHOWN = /^(?:No card was shown[.:] |Only an Admin can connect tools\. No card was shown)/
