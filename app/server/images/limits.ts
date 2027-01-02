import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'

// The limits of image making that the tool's words name too. Apart from make.ts, which reaches the gateway: a list of the
// tools (the runner's tests read one) must load without it.

/** The most pictures a brand makes in one day, whichever models make them, until an Admin picks another limit. */
export const IMAGES_PER_DAY = NO_IMAGE_CHOICES.perDay
/** The references of one call together: as text in the request they take a third more, beside the pictures coming back, in a Worker's 128 MB. */
export const REFERENCES_MAX_BYTES = 12 * 1024 * 1024

/**
 * How long a picture stays owed (images/make.ts): made and paid for, and not in a chat. OpenRouter serves an answer's
 * address for about a day; past that a fetch finds nothing, and the sweep takes the row (files-io/orphan-sweep.ts).
 */
export const OWED_MS = 20 * 60 * 60_000
/**
 * How often an owed picture is fetched again before it is given up. More than once, as the store an address points to
 * can be out for a minute and the agent tries again at once; not without end, or a prompt whose picture never comes
 * could make no new one in its chat for as long as that picture stayed owed.
 */
export const OWED_TRIES = 3
