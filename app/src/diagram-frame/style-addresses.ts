// Round 3: a diagram's own CSS (a `classDef`, `style` or `linkStyle` line) is drawn by Mermaid inside the frame, so an
// address in it (`background-image:url(/x)`) made the browser try to load it there. The frame's policy stops that load,
// but the figure is meant to be drawn clean, so the frame takes the address out before Mermaid sees the line. Only
// those lines change: they hold nothing but CSS, so a label that mentions `url(` elsewhere is drawn as written.
// (A spelling this misses is still stopped by the frame's policy, and tidySvg drops any address from the figure.)

/** A line that gives Mermaid CSS: a `classDef`, `style` or `linkStyle` statement, alone or after a `;`. */
const STYLE_LINE = /(?:^|;)\s*(?:classDef|style|linkStyle)\b/
/** A character reference, which Mermaid decodes in a style before the browser reads it. */
const REFERENCE = /&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}));?/g
/** A Mermaid directive (`%%{...}%%`), which Mermaid takes out of the source wherever it stands. */
const DIRECTIVE = /%%\{[\s\S]*?\}%%/g
/** A CSS comment (one left open runs to the end of the line), which the CSS Mermaid writes drops. */
const COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g
/** A CSS escape: a hex code point (and the one space that may end it), or any other character as itself. */
const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([\s\S]))/g
/**
 * The CSS functions that load an address, each letter allowed a `;` or a space after it (round 3, Sonnet: `url;(`,
 * `ur;l(`, `URL (` were left as they were, and Mermaid's handling of a style can join them up).
 */
const GAP = '[\\s;]*'
const LOADER = new RegExp(`\\b(?:${['url', 'image-set', 'image', 'src', 'cross-fade', 'element'].map(name => [...name].join(GAP)).join('|')})${GAP}\\(`, 'gi')

const codePoint = (cp: number, otherwise: string) => (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : otherwise)

/** `line` as the browser reads it once Mermaid has written it: references decoded, directives and comments out, escapes read. */
const plainCss = (line: string) => line
  .replace(REFERENCE, (m, dec: string | undefined, hex: string | undefined) => codePoint(dec !== undefined ? Number(dec) : parseInt(hex!, 16), m))
  .replace(DIRECTIVE, '')
  .replace(COMMENT, '')
  .replace(CSS_ESCAPE, (_m, hex: string | undefined, ch: string | undefined) => (hex !== undefined ? codePoint(parseInt(hex, 16), '�') : ch!))

/**
 * `source` with every address-loading function in its style lines made inert (`url(` becomes `inert-url(`, which the
 * browser drops as an unknown value). A style line that names one is written as the browser would read it (character
 * references and CSS escapes decoded, Mermaid directives and CSS comments out) with each such function quieted. Every
 * other line comes back as it was.
 */
export function quietStyleAddresses(source: string): string {
  return source.split('\n').map(line => {
    if (!STYLE_LINE.test(line)) return line
    const plain = plainCss(line)
    const quiet = plain.replace(LOADER, fn => `inert-${fn.replace(/[\s;]/g, '')}`)
    return quiet === plain ? line : quiet
  }).join('\n')
}
