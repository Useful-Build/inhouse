/** "claude-sonnet-5-6" → "Sonnet 5.6"; null for anything that isn't a model id of that shape. */
export const modelName = (apiId: string): string | null => {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(apiId)
  return m ? `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : null
}
