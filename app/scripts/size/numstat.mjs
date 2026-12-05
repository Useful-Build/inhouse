// Reads `git diff --numstat -z` output. Pure. With -M, a pure rename or move is `0 0` lines, and a rename with edits
// counts only the edited lines, so a moved file never adds to a PR's size.
//   git diff --numstat -z -M <base>...<head>
// Entries: `<added>\t<deleted>\t<path>\0`, and for a rename `<added>\t<deleted>\t\0<old path>\0<new path>\0`.
// A binary file shows `-` for both counts; it comes back with binary: true and zero lines.

const ENTRY = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/

export function parseNumstat(text) {
  const tokens = text.split('\0')
  const files = []
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i]
    if (token === '') break
    const m = ENTRY.exec(token)
    if (!m) throw new Error(`numstat: can't read ${JSON.stringify(token.slice(0, 80))}`)
    const [, added, deleted, path] = m
    const binary = added === '-' || deleted === '-'
    const lines = { added: binary ? 0 : Number(added), deleted: binary ? 0 : Number(deleted), binary }
    if (path === '') {
      const [oldPath, newPath] = [tokens[i + 1], tokens[i + 2]]
      if (!oldPath || !newPath) throw new Error('numstat: a rename entry is missing a path')
      files.push({ ...lines, path: newPath, oldPath })
      i += 3
    } else {
      files.push({ ...lines, path })
      i += 1
    }
  }
  return files
}
