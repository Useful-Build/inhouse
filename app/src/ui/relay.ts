/**
 * The Relay mark's shapes on its 32-unit artboard (brand/relay/marks/inline.svg), the one source for every place the app
 * draws it: the head is a circle of radius 4 at 6, 6.
 */
export const RELAY = {
  head: 'M2 6a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z',
  arm: 'M2 30V22Q2 16 9 13L27 3V12.5L14 19.7Q11 21 11 25V30Z',
  foot: 'M16 30V23L25 18V30Z',
} as const
