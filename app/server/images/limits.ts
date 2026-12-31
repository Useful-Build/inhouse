import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'

// The limits of image making that the tool's words name too. Apart from make.ts, which reaches the gateway: a list of the
// tools (the runner's tests read one) must load without it.

/** The most pictures a brand makes in one day, whichever models make them, until an Admin sets fewer. */
export const IMAGES_PER_DAY = NO_IMAGE_CHOICES.perDay
/** The references of one call together: as text in the request they take a third more, beside the pictures coming back, in a Worker's 128 MB. */
export const REFERENCES_MAX_BYTES = 12 * 1024 * 1024

/**
 * How long a picture stays owed (images/make.ts): made and paid for, and not in a chat. OpenRouter serves an answer's
 * address for about a day; past that a fetch finds nothing, and the sweep takes the row (files-io/orphan-sweep.ts).
 */
export const OWED_MS = 20 * 60 * 60_000
