// What the agent reads when a card's approver asked for a change instead of a yes: the same words in the answer a waiting
// turn gets (egress/actions.ts) and in the resume turn (actions.ts).

/**
 * The note is credited to the approver, never to the person whose chat it is: an Admin can answer a Member's card. It is
 * quoted as JSON, so nothing typed in it (a quote mark, a line break) can end the quote and read as Inhouse's own words.
 */
export const changeAskedWords = (note: string): string =>
  `The approver asked for a change: ${JSON.stringify(note)}. Draft it again with that change: make the call again with the new details, and it gets a new card to approve. If you can't make that change, say why instead.`
