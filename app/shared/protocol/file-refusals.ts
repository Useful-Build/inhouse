// The egress's answer when a session reads a text file holding more ids, emails or order numbers than the fetch leak
// check can track for it (server/egress/files.ts, M1-G; since S-18 over 200,000, or past the room left in the live
// per-file filters): the file isn't served. The runner's restore leaves such a
// file out (it stays in the chat, not in the work folder) instead of failing the run; a direct read stays refused.
export const FILE_TOO_MANY_TOKENS = { status: 422, error: 'too_many_tokens' } as const
