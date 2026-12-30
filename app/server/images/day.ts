// The day the images' limit counts: one for every brand, not the brand's own zone.
import { instantOf, intlZone } from '../routines/slots.ts'

const DAY_ZONE = 'Europe/Berlin'

/** Midnight of this day in Berlin. */
export function dayFrom(nowMs: number): number {
  const zone = intlZone(DAY_ZONE)
  return instantOf(zone, zone(nowMs).date, '00:00')
}
