// Round 3: a diagram's own CSS (a `classDef`, `style` or `linkStyle` line) is drawn by Mermaid inside the frame, so an
// address in it (`background-image:url(/x)`) made the browser try to load it there. The frame's policy stops that load,
// but the figure is meant to be drawn clean, so the frame takes the address out before Mermaid sees the line. Only
// those lines change: they hold nothing but CSS, so a label that mentions `url(` elsewhere is drawn as written.
// (A spelling this misses is still stopped by the frame's policy, and tidySvg drops any address from the figure.)

/** A line that gives Mermaid CSS: a `classDef`, `style` or `linkStyle` statement, alone or after a `;`. */
const STYLE_LINE = /(?:^|;)\s*(?:classDef|style|linkStyle)\b/
/** A character reference, which Mermaid decodes in a style before the browser reads it. */
const REFERENCE = /&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}));?/g
/** The CSS functions that load an address. */
const LOADER = /\b(?:url|image-set|image|src|cross-fade|element)\(/gi

const decode = (line: string) => line.replace(REFERENCE, (m, dec: string | undefined, hex: string | undefined) => {
  const cp = dec !== undefined ? Number(dec) : parseInt(hex!, 16)
  return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : m
})

/**
 * `source` with every address-loading function in its style lines made inert (`url(` becomes `inert-url(`, which the
 * browser drops as an unknown value): character references decoded and backslashes dropped first, so an escaped
 * spelling reads as what it spells. Every other line comes back as it was.
 */
export function quietStyleAddresses(source: string): string {
  return source.split('\n').map(line => {
    if (!STYLE_LINE.test(line)) return line
    const plain = decode(line).replace(/\\/g, '')
    const quiet = plain.replace(LOADER, fn => `inert-${fn}`)
    return quiet === plain ? line : quiet
  }).join('\n')
}
