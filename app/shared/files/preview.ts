// A saved deck's PDF preview (slides in the side panel): the runner converts a `.pptx` output with LibreOffice and sends
// the PDF with `PUT /files/<the deck's path>` and this header naming the deck's SHA-256. The PDF is kept beside the deck's
// own row (migration 0906), never as a file of its own.

/** The one type a preview is made of. */
export const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
/** The one type a preview is. */
export const PREVIEW_TYPE = 'application/pdf'
/**
 * The largest preview kept (32 MiB): the side panel opens a PDF only up to this (src/screens/chat/panel/limits.ts
 * `PDF_BYTES_READ`), so a larger one is never made (the runner) or kept (the Worker).
 */
export const PREVIEW_MAX_BYTES = 32 * 1024 * 1024
/** On a files-route PUT: the bytes are the preview of this run's deck at that path with this SHA-256 (hex). */
export const PREVIEW_OF_HEADER = 'x-inhouse-preview-of'
