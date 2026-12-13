// What a task's row in the sidebar or See all shows besides its title.

/** One lap of the edge light, in ms: `--animate-edge-light` in index.css runs for the same time. */
export const EDGE_LAP_MS = 4400

/**
 * Where a working row's edge light is in its lap when it first paints, as a negative `animation-delay`. Taken from the
 * task id, so a row keeps its place across redraws and two working rows rarely move in step.
 */
export function edgeLightDelay(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0
  return `${-(h % EDGE_LAP_MS)}ms`
}
