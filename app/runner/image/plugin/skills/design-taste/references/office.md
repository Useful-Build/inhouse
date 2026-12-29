# Word and Excel

Use the word or spreadsheet skill for how to write the file. This is how to style it.

## Word

- **Set styles, not single lines.** Change Normal, Heading 1, Heading 2 and the table style once; then the person can edit without breaking it.
- Body 11 pt Calibri (or Cambria for a letter), line spacing 1.15, 8 pt after a paragraph. Headings in the same family at 14 and 20 pt, semibold or bold, in ink or the main colour. Not Word's default blue.
- Margins 2.5 cm. If a line runs past about 90 characters, widen the margins before you shrink the type.
- More space above a heading (18 pt) than below it (6 pt). No empty paragraphs for spacing.
- Tables: no vertical lines, a thin rule under the header row, hairlines between rows, numbers on the right, the header row repeated on each page.
- A header or footer with the document's name and page number from three pages up. No cover page for something under five.
- One accent at most, on the title or the table's header rule. A letter or contract needs none.

## Excel

- **The first sheet answers the question.** Raw data goes on its own sheet after it.
- Hide gridlines on the summary sheet and keep them on data sheets. Freeze the header row. Set column widths to fit.
- Header row: bold, a thin rule below, maybe one pale fill from the palette. No dark bar, no banding plus borders.
- Number formats do most of the work: `#,##0` for counts, `€#,##0` for money (cents only when they matter), `0.0%` for rates, real dates. The unit goes in the header, not in every cell.
- Numbers right, text left, headers aligned with their column.
- Colour only for meaning: blue text for cells a person may change (say so once), a pale red fill for rows that need action. Never a different colour per column.
- One font, 11 pt, in the whole workbook. No merged cells in anything someone will sort.
- One chart beside the summary if it shows what the table can't. Its title states the finding.

## Both

- Open with what the reader needs, not with a title block, logo and date taking a third of the page.
- Leave out the "Prepared by" box, the version table and the thank-you page unless they asked.
- Then run `slop_check.py` on the file.
