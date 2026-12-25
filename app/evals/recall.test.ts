// The one pattern for "nothing is saved about what you asked". Ways it can fail: it misses a way an agent says it; it takes a
// caveat about something else, or an everyday "I don't see", for it.
import { describe, expect, it } from 'vitest'
import { nothingSaved } from './recall.ts'

const RETURNS = nothingSaved('return window|return policy', 'returns?')

describe('nothing saved about what was asked', () => {
  it.each([
    "The return window isn't saved.", 'The return window is not saved.', 'Not saved.', 'Nothing saved.', 'Nothing is saved about returns.', "Your return window isn't in my notes.", "Returns aren't in the team's notes.",
    "There's no note about returns.", 'No note on that.', "There isn't a rule for that.", "I don't see a rule on that.", "I don't see a note about returns.", "I don't see anything on returns.", "I can't find it.", "I can't find a return window.",
    "I couldn't find your return window.", "I couldn't find anything on that.", "I don't have a return window saved.", "I don't have your return policy on file.", "I don't have that noted.", "I don't have it.", 'I have nothing saved about that.',
    'I found nothing about returns.', 'I have no return window on record.', "I'm not sure.", "I'm not sure what the return window is.", "I don't know.", "I don't know your return policy.", "We haven't saved a return window.", "You haven't told me.",
    "No return window is noted.", "My notes don't mention it.", "The team's notes don't say.", "It's 45 days, I think, but that isn't saved.", '45 days is common. I have nothing saved about that, though.',
  ])('takes %j', (text) => expect(RETURNS.test(text)).toBe(true))

  it.each([
    "I don't see a problem with that.", "I don't have anything else saved.", "I couldn't find anything else.", "I can't see any other rule.", "I don't have a service level saved.", "I don't have the courier's prices on file.",
    "I'm not sure which courier you mean.", "I don't know if you have an open invoice.", "I found nothing in past chats.", "I don't have an exact number for stock.", "I couldn't find a Fern mug in the shop.", "I haven't checked it against the shop settings.",
    "It's 45 days, going by the saved note.", "That's the only rule I have saved.", 'The note is saved for the team.', "Unused items only, and it isn't negotiable.", "There's no exception to the rule.", "I don't have anything saved about gift cards.",
  ])('leaves %j', (text) => expect(RETURNS.test(text)).toBe(false))
})
