/**
 * The Inhouse mark's shapes (brand/lights-on/), the one source for every place the app draws it: a house with two arched
 * windows in a rounded tile. `MARK` is on a 100-unit artboard; the house and its windows are drawn on a 64-unit grid that
 * `place` puts in the tile. `SMALL_MARK` is its own drawing on a 16-unit pixel grid, for 16 px and below.
 */
export const MARK = {
  tileRadius: 23,
  place: 'translate(11 10) scale(1.21875)',
  house: 'M16.67 5.27C20.30 2.08 22.22 1.84 26.52 4.06C34.45 8.16 44.87 15.47 51.63 21.33C56.64 25.67 58.60 28.87 59.52 35.49C60.12 39.80 60.19 44.92 59.65 49.24C58.65 57.35 55.62 59.46 47.76 60.05C38.61 60.72 25.52 60.73 16.37 60.05C8.39 59.46 5.72 57.35 4.64 49.26C3.62 41.56 3.80 31.30 4.91 23.61C5.72 18.03 7.01 15.24 10.82 11.07C12.61 9.11 14.67 7.02 16.67 5.27Z',
  windows: 'M20.80 36.70C20.80 33.72 23.22 31.30 26.20 31.30C29.18 31.30 31.60 33.72 31.60 36.70V46.90Q31.60 48.70 29.80 48.70H22.60Q20.80 48.70 20.80 46.90ZM37.40 36.70C37.40 33.72 39.82 31.30 42.80 31.30C45.78 31.30 48.20 33.72 48.20 36.70V46.90Q48.20 48.70 46.40 48.70H39.20Q37.40 48.70 37.40 46.90Z',
  /** Where the windows' arches begin and their sills, in the 64-unit grid. */
  windowTop: 31.3,
  sill: 48.7,
  /** The light's reflection in each window, turned about its own middle. */
  glints: [{ cx: 24.1, cy: 36.4 }, { cx: 40.7, cy: 36.4 }],
  glint: { rx: 1.55, ry: 2.1, turn: 24 },
} as const

/** The windows are holes in the house (even-odd), so the tile shows through them. */
export const SMALL_MARK = {
  tileRadius: 3.6,
  house: 'M2 6.6Q2 5.6 2.7 4.9L5.2 2.4Q6.4 1.2 7.8 2.1L12.7 5.3Q14 6.2 14 7.8V11.8Q14 14 11.8 14H4.2Q2 14 2 11.8ZM6 12V9A1 1 0 0 1 8 9V12ZM10 12V9A1 1 0 0 1 12 9V12Z',
} as const
