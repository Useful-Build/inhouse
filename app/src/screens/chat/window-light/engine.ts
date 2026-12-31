// Draws every window-light tile on the page (WindowLight.tsx) with one WebGL context, since a browser allows only a few:
// each frame it draws a tile, then copies it onto that tile's own canvas. It runs only while there are tiles, draws only the
// ones on screen, and lets the context go with the last of them.
import { BRANCH_SIZE, drawBranch } from './branch'
import { FRAGMENT, VERTEX } from './shader'

/** From the picture's first light to all of it. */
export const ARRIVE_MS = 2900
/** The breeze is slow, so a waiting tile needs half a screen's frames and fewer pixels; an arriving one gets them all. */
const WAIT_FRAME_MS = 30
const WAIT_SHARPNESS = 1.4
const SHARPEST = 2

interface Tile {
  canvas: HTMLCanvasElement
  to: CanvasRenderingContext2D
  n: number
  width: number
  height: number
  /** Its place in the grid, in tiles. */
  at: [number, number]
  seen: boolean
  drawn: number
  picture?: { texture: WebGLTexture; since: number }
}
export interface LightTile {
  /** The picture is there: the light opens onto it. True once it begins to, as making the picture ready takes a slow machine a
   *  while; false where it can't (a tile folded away, or the browser took the graphics away). */
  arrive: (picture: HTMLImageElement) => Promise<boolean>
  stop: () => void
}

type Engine = NonNullable<ReturnType<typeof start>>
let engine: Engine | null = null

/** Puts window light on `canvas`, marked `data-drawn` once it shows. Null where the browser has no graphics chip to draw it with. */
export function lightTile(canvas: HTMLCanvasElement, n: number): LightTile | null {
  engine ??= start()
  return engine?.add(canvas, n) ?? null
}

function start() {
  if (typeof WebGL2RenderingContext === 'undefined') return null
  const screen = document.createElement('canvas')
  // Without a graphics chip the browser would draw this on the processor and slow the whole page: the still picture is better.
  const gl = screen.getContext('webgl2', { alpha: false, antialias: false, depth: false, failIfMajorPerformanceCaveat: true })
  if (!gl) return null

  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error('The window light has no program:', gl.getProgramInfoLog(program))
    return null
  }
  gl.useProgram(program)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const [R, O, T, P, D, S] = ['R', 'O', 'T', 'P', 'D', 'S'].map(uniform)
  gl.uniform1i(uniform('I'), 0)
  gl.uniform1i(uniform('L'), 1)

  const texture = (unit: number, small: number, put: () => void) => {
    const made = gl.createTexture()
    gl.activeTexture(unit); gl.bindTexture(gl.TEXTURE_2D, made)
    put()
    for (const [what, how] of [[gl.TEXTURE_MIN_FILTER, small], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, what, how)
    return made
  }
  texture(gl.TEXTURE1, gl.LINEAR_MIPMAP_LINEAR, () => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, BRANCH_SIZE, BRANCH_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, drawBranch())
    gl.generateMipmap(gl.TEXTURE_2D)
  })

  const tiles = new Map<Element, Tile>()
  const began = performance.now()
  const sharpness = (most: number) => Math.min(most, Math.max(1, window.devicePixelRatio))

  function draw(tile: Tile, now: number) {
    const since = tile.picture ? (now - tile.picture.since) / ARRIVE_MS : 0
    const sharp = sharpness(tile.picture ? SHARPEST : WAIT_SHARPNESS)
    const w = Math.round(tile.width * sharp), h = Math.round(tile.height * sharp)
    if (screen.width < w) screen.width = w
    if (screen.height < h) screen.height = h
    if (tile.canvas.width !== w || tile.canvas.height !== h) { tile.canvas.width = w; tile.canvas.height = h }
    gl!.viewport(0, 0, w, h)
    gl!.uniform2f(R!, w, h)
    gl!.uniform2f(O!, ...tile.at)
    // Seconds since the light came on, never since the page did: a page open for days would leave the shader too few digits.
    gl!.uniform1f(T!, (now - began) / 1000 + 4)
    gl!.uniform1f(P!, Math.min(1, Math.max(0, since)))
    gl!.uniform1f(D!, document.documentElement.classList.contains('dark') ? 1 : 0)
    gl!.uniform1f(S!, tile.n)
    gl!.activeTexture(gl!.TEXTURE0)
    gl!.bindTexture(gl!.TEXTURE_2D, tile.picture?.texture ?? null)
    gl!.drawArrays(gl!.TRIANGLES, 0, 3)
    tile.to.drawImage(screen, 0, screen.height - h, w, h, 0, 0, w, h)
    tile.canvas.dataset.drawn = ''
    tile.drawn = now
  }
  let frame = requestAnimationFrame(function next() {
    frame = requestAnimationFrame(next)
    const now = performance.now()
    for (const tile of tiles.values()) {
      if (tile.seen && tile.width > 0 && tile.height > 0 && (tile.picture || now - tile.drawn >= WAIT_FRAME_MS)) draw(tile, now)
    }
  })

  const sizes = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const tile = tiles.get(target)
      if (!tile) continue
      tile.width = tile.canvas.clientWidth; tile.height = tile.canvas.clientHeight
      const place = tile.canvas.closest('li')!, side = Math.min(tile.width, tile.height) || 1
      tile.at = [place.offsetLeft / side, place.offsetTop / side]
    }
  })
  const onScreen = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) { const tile = tiles.get(target); if (tile) tile.seen = isIntersecting }
  }, { rootMargin: '80px' })

  /** The tile goes back to its still light, which `picture-grid.css` fades off a picture that has come. The last one ends the engine. */
  const drop = (tile: Tile) => {
    if (!tiles.delete(tile.canvas)) return
    sizes.unobserve(tile.canvas); onScreen.unobserve(tile.canvas)
    if (tile.picture) gl.deleteTexture(tile.picture.texture)
    delete tile.canvas.dataset.drawn
    if (tiles.size > 0) return
    cancelAnimationFrame(frame)
    engine = null
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  screen.addEventListener('webglcontextlost', () => { for (const tile of tiles.values()) drop(tile) })

  return {
    add(canvas: HTMLCanvasElement, n: number): LightTile | null {
      const to = canvas.getContext('2d', { alpha: false })
      if (!to) return null
      const tile: Tile = { canvas, to, n, width: 0, height: 0, at: [0, 0], seen: false, drawn: -Infinity }
      tiles.set(canvas, tile)
      sizes.observe(canvas); onScreen.observe(canvas)
      const light = async (picture: HTMLImageElement) => {
        if (tiles.get(canvas) !== tile) return false
        const w = Math.round(tile.width * sharpness(SHARPEST)), h = Math.round(tile.height * sharpness(SHARPEST))
        if (!w || !h) return false
        // The part of the picture its tile will show (`object-fit: cover`), at the tile's own size, so nothing moves when
        // the canvas goes and the picture itself is there.
        const fit = Math.max(w / picture.naturalWidth, h / picture.naturalHeight), cw = w / fit, ch = h / fit
        const part = await createImageBitmap(picture, (picture.naturalWidth - cw) / 2, (picture.naturalHeight - ch) / 2, cw, ch, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })
        if (tiles.get(canvas) !== tile) return false
        // A cut-out lies on its tile's own ground, as it will once the canvas goes: see-through reads as black here.
        const flat = document.createElement('canvas')
        flat.width = w; flat.height = h
        const on = flat.getContext('2d', { alpha: false })
        if (!on) throw new Error('No 2D canvas to lay the picture on.')
        on.fillStyle = getComputedStyle(canvas.closest('li')!).backgroundColor
        on.fillRect(0, 0, w, h)
        on.drawImage(part, 0, 0)
        part.close()
        tile.picture = { texture: texture(gl.TEXTURE0, gl.LINEAR, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, flat)), since: performance.now() }
        return true
      }
      return {
        arrive: picture => light(picture).catch((e: unknown) => { console.warn('The light could not open onto a picture:', e); drop(tile); return false }),
        stop: () => drop(tile),
      }
    },
  }
}
