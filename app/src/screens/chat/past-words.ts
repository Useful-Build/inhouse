// A finished step's words: what it did, from what it was doing ("Looking at your Shopify" is "Looked at your Shopify").
// The steps' words are fixed (the server picks them from the tool's name), and each starts with one of these verbs; a tool's
// own words ("Shopify · orders") start with none of them and stay. Loaded with the lists, outside Today's first load.
const PAST: Readonly<Record<string, string>> = {
  Asking: 'Asked', Bringing: 'Brought', Changing: 'Changed', Checking: 'Checked', Choosing: 'Chose', Closing: 'Closed', Deleting: 'Deleted', Editing: 'Edited',
  Finding: 'Found', Following: 'Followed', Forgetting: 'Forgot', Getting: 'Got', Looking: 'Looked', Making: 'Made',
  Opening: 'Opened', Picking: 'Picked', Planning: 'Planned', Preparing: 'Prepared', Proposing: 'Proposed', Reading: 'Read',
  Remembering: 'Remembered', Running: 'Ran', Saving: 'Saved', Searching: 'Searched', Setting: 'Set', Starting: 'Started',
  Suggesting: 'Suggested', Taking: 'Took', Thinking: 'Thought', Updating: 'Updated', Using: 'Used', Working: 'Worked',
  Writing: 'Wrote',
}

export const pastWords = (words: string): string => words.replace(/^[A-Z][a-z]+(?= |$)/, verb => (Object.hasOwn(PAST, verb) ? PAST[verb]! : verb))
