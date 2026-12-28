// A skill's document as its page draws it. People write these, so they're scanned step by step: one pattern over the
// whole text could take forever on the wrong one.

/** A document under its card's own title: the title it opens with (its #, or any heading that says `title` again) goes. A comment before it, such as a licence line, stays. */
export function underTitle(body: string, title?: string): string {
  let at = 0
  const comment = /\s*<!--/y
  while (comment.test(body)) {
    const end = body.indexOf('-->', comment.lastIndex)
    if (end === -1) break
    at = end + 3
    comment.lastIndex = at
  }
  const heading = /\s*(#{1,6})[ \t]+(\S[^\n]*)/y
  heading.lastIndex = at
  const first = heading.exec(body)
  return first !== null && (first[1] === '#' || first[2]!.trimEnd() === title) ? body.slice(0, at) + body.slice(heading.lastIndex) : body
}
