// How much of a file the side panel shows: past these it says what it left out and points to Download.

/** The most rows a sheet shows, its header included. */
export const SHEET_ROWS_SHOWN = 501
/** The most columns a sheet shows. */
export const SHEET_COLUMNS_SHOWN = 50
/** The most of a CSV file the panel reads (2 MiB): a larger one shows its first rows. */
export const SHEET_BYTES_READ = 2 * 1024 * 1024
/** The most of a code, JSON or text file the panel reads (2 MiB). */
export const TEXT_BYTES_READ = 2 * 1024 * 1024
/** The most lines a code, JSON or text file shows (each is a row, highlighted). */
export const TEXT_LINES_SHOWN = 5000
/** The most of a Markdown file the panel reads (256 KiB): the renderer builds the whole page at once. */
export const MARKDOWN_BYTES_READ = 256 * 1024
/** The largest PDF the panel opens (32 MiB): past it, the panel points to Download without fetching it. */
export const PDF_BYTES_READ = 32 * 1024 * 1024
/** The most pages a PDF shows. */
export const PDF_PAGES_SHOWN = 50
