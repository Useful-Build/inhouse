// The olive branch whose shadow falls through the windows (shader.ts), drawn once for them: it comes in over the top corner
// and hangs across the light. The near branch goes in red; a farther one, only ever seen soft, in green.
export const BRANCH_SIZE = 1024
/** What the drawing covers: 1.8 tiles each way, about the tile's middle. */
const SPAN = 1.8

/** A stem as a cubic curve (in tiles, from the middle), its thickness, where its leaves begin, and how often one is missing. */
type Stem = [curve: [number, number, number, number, number, number, number, number], thick: number, first: number, bare: number]
const NEAR: Stem[] = [
  [[.80, -.72, .42, -.40, .14, -.16, -.40, -.05], 7, .10, .10],
  [[.36, -.33, .30, -.10, .27, .08, .17, .30], 5, .16, .12],
  [[-.02, -.14, -.12, .02, -.16, .10, -.27, .24], 4, .22, .14],
]
const FAR: Stem[] = [
  [[.88, -.10, .50, .00, .20, .16, -.26, .40], 8, .06, .10],
  [[.34, -.88, .06, -.62, -.12, -.46, -.42, -.30], 7, .10, .10],
]

export function drawBranch(): Uint8Array {
  const n = BRANCH_SIZE
  // The same branch every time: a fixed run of numbers in place of chance.
  let seed = 11
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const layer = (stems: Stem[], size: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = n
    const x = canvas.getContext('2d', { willReadFrequently: true })
    if (!x) throw new Error('No 2D canvas to draw the branch on.')
    x.fillStyle = x.strokeStyle = 'white'
    x.lineCap = 'round'
    const leaf = (px: number, py: number, turn: number, l: number, w: number) => {
      x.save(); x.translate(px, py); x.rotate(turn)
      x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(l * .05, 0, l * .10, 0)
      x.bezierCurveTo(l * .30, -w, l * .72, -w * .80, l, l * .02)
      x.bezierCurveTo(l * .74, w * .72, l * .32, w * .86, l * .10, 0); x.fill()
      x.lineWidth = 2; x.beginPath(); x.moveTo(0, 0); x.lineTo(l * .14, 0); x.stroke()
      x.restore()
    }
    for (const [curve, thick, first, bare] of stems) {
      const [ax, ay, bx, by, cx, cy, dx, dy] = curve.map(v => (v / SPAN + .5) * n) as Stem[0]
      const along = (a: number, b: number, c: number, d: number, t: number) => { const s = 1 - t; return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d }
      const at = (t: number): [number, number] => [along(ax, bx, cx, dx, t), along(ay, by, cy, dy, t)]
      let length = 0
      let [px, py] = at(0)
      for (let i = 1; i <= 60; i++) {
        const [nx, ny] = at(i / 60)
        length += Math.hypot(nx - px, ny - py)
        x.lineWidth = thick * (1 - .78 * i / 60); x.beginPath(); x.moveTo(px, py); x.lineTo(nx, ny); x.stroke();
        [px, py] = [nx, ny]
      }
      const pairs = Math.round(length / (size * .47))
      for (let i = 0; i <= pairs; i++) {
        const t = first + (1 - first) * i / pairs
        const [x0, y0] = at(Math.max(0, t - .01)), [x1, y1] = at(Math.min(1, t + .01)), [lx, ly] = at(t)
        const way = Math.atan2(y1 - y0, x1 - x0)
        if (i === pairs) { leaf(lx, ly, way + .06, size * .92, size * .115); continue }
        for (const side of [-1, 1]) {
          if (chance() < bare) continue
          const l = size * (.72 + .40 * Math.sin(Math.PI * Math.min(1, .18 + t * .80))) * (.84 + chance() * .30)
          const turn = way + side * (.62 + chance() * .30 - .18 * t)
          // Each hangs a little with its weight, and some are seen edge on.
          leaf(lx, ly, turn + .10 * Math.cos(turn), l, l * (chance() < .22 ? .055 : .105 + chance() * .035))
        }
      }
    }
    return x.getImageData(0, 0, n, n).data
  }
  const near = layer(NEAR, 92), far = layer(FAR, 118)
  const both = new Uint8Array(n * n * 4)
  for (let i = 0; i < both.length; i += 4) { both[i] = near[i + 3]!; both[i + 1] = far[i + 3]!; both[i + 3] = 255 }
  return both
}
