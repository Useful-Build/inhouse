import { NO_IMAGE_CHOICES } from '../../shared/image-models.ts'

// The limits of image making that the tool's words name too. Apart from make.ts, which reaches the gateway: a list of the
// tools (the runner's tests read one) must load without it.

/** The most pictures a brand makes in one day, whichever models make them, until an Admin sets fewer. */
export const IMAGES_PER_DAY = NO_IMAGE_CHOICES.perDay
/** The references of one call together: as text in the request they take a third more, beside the pictures coming back, in a Worker's 128 MB. */
export const REFERENCES_MAX_BYTES = 12 * 1024 * 1024
