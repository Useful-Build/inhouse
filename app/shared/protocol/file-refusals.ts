// The egress's answer when a session reads a text file holding more ids, emails or order numbers than the fetch leak
// check can track for it (server/egress/files.ts, M1-G; since S-18 over 200,000, or past the room left in the live
// per-file filters): the file isn't served. The runner's restore leaves such a
// file out (it stays in the chat, not in the work folder) instead of failing the run; a direct read stays refused.
/**
 * The egress's answer when a session reads a text file too big to hold whole for the leak check (server/files-io/caps.ts
 * `TEXT_READ_MAX_BYTES`, 20 MiB), or an image whose text is past its bounds or that isn't well formed
 * (server/files-io/image-text.ts, #913): not served, and the restore leaves it out, as it does a file with too many tokens.
 */
export const FILE_TOO_BIG_TO_CHECK = { status: 422, error: 'too_big_to_check' } as const
export const FILE_TOO_MANY_TOKENS = { status: 422, error: 'too_many_tokens' } as const
