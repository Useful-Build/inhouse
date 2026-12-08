/** JSON laid out two spaces deep, for the side panel's code view; a file that doesn't parse (or was cut) shows as it is. */
export function prettyJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
}
