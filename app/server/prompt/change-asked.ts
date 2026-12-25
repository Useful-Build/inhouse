// What the agent reads when a card's approver asked for a change instead of a yes: the same words in the answer a waiting
// turn gets (egress/actions.ts) and in the resume turn (actions.ts).

/**
 * The note is credited to the approver, never to the person whose chat it is: an Admin can answer a Member's card. It is
 * quoted as JSON, so nothing typed in it (a quote mark, a line break) can end the quote and read as Inhouse's own words.
 * `laterWait`: changes that joined the card after the approver saw it still wait on their own card, as they were.
 */
export const changeAskedWords = (note: string, laterWait: boolean): string =>
  `The approver asked for a change: ${JSON.stringify(note)}. Draft it again with that change: make the call again with the new details. If it needs an OK, it gets a new card. If you can't make that change, say why instead.` +
  (laterWait ? " Changes added after the approver looked weren't part of that answer: they still wait on another card, without this change. A new version of one of them waits on a card of its own beside it. Don't make those again; tell the person they're still waiting as they were." : '')
