// An SVG's own size in CSS pixels, read from its root tag: its `width` and `height` when given in pixels, else its
// `viewBox`'s (one given side and the viewBox's shape make the other). A browser gives an SVG with only a viewBox a
// stand-in size in an <img> (240 x 150 for a 640 x 400 chart), so the media viewer reads the picture's shape from this
// instead. Null when the tag says neither.
export function svgSize(text: string): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0]
  if (!tag) return null
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
  const px = (v: string | undefined) => (v !== undefined && /^\s*\d+(\.\d+)?(px)?\s*$/.test(v) ? parseFloat(v) : null)
  let width = px(attr('width'))
  let height = px(attr('height'))
  const box = attr('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) {
    if (width === null && height === null) { width = box[2]; height = box[3] }
    else if (width === null) width = (height! * box[2]) / box[3]
    else if (height === null) height = (width * box[3]) / box[2]
  }
  return width && height ? { width: Math.round(width), height: Math.round(height) } : null
}
