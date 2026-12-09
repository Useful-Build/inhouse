// What a file card's preview shows of a file's text. The viewer shows the file as it is; a card is read at a glance.

/** A Markdown note's headings as plain words ("# Friday email" reads "Friday email"); any other file's text as it is. */
export const cardText = (type: string, text: string): string => (type === 'MD' ? text.replace(/^#{1,6}[ \t]+/gm, '') : text)
