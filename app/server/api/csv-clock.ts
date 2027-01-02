// The change history export's times. The page formats its own through src/lib/format.ts; a file needs the year and seconds.

/** Times as the export writes them in `timeZone`, "2026-12-04 05:15:09": a spreadsheet reads it as a date and sorts it. */
export function csvClock(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return ms => {
    // From the parts, never the whole string, which differs by ICU.
    const p = Object.fromEntries(format.formatToParts(ms).map(x => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`
  }
}
