// What each captured call would write to and read from the prompt cache, today and with the list moved by the shipped
// server/egress/tool-list.ts. From app/: node evals/results/2026-12-25-10wh-tool-list/count.mjs <OUT>/chats.json <OUT>
// In characters, exact. The cache as its docs say it works: a call reads the longest beginning an earlier call marked, looked
// for at most 20 blocks back from each of its own markers, and writes the rest up to its last marker.
import fs from 'node:fs'
import { moveToolList } from '../../../server/egress/tool-list.ts'

const [file, out] = process.argv.slice(2)
// The capture's own folder isn't the container's: /work and /users there.
const calls = JSON.parse(fs.readFileSync(file, 'utf8').replaceAll(`/private${out}/w`, '').replaceAll(`${out}/w`, '')).filter(c => c.body?.tools?.length)
const bare = x => JSON.stringify(x, (k, v) => (k === 'cache_control' ? undefined : v))
const blocks = b => [
  ...b.tools.filter(t => !t.defer_loading).map(t => ({ text: bare(t) })),
  // The CLI's billing line differs per chat, and house shares what follows it across chats, so it isn't counted.
  ...b.system.slice(1).map(s => ({ text: s.text, marked: !!s.cache_control })),
  ...b.messages.flatMap(m => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(c => ({ text: m.role + (c.type === 'text' ? c.text : bare(c)), marked: !!c.cache_control }))),
]
function run(form) {
  const cached = new Set()
  return calls.map(({ label, body }) => {
    const s = blocks(form(body))
    const head = []
    let text = ''
    for (const b of s) head.push((text += `\u0000${b.text}`))
    const marks = s.flatMap((b, i) => (b.marked ? [i] : []))
    const size = i => s.slice(0, i + 1).reduce((n, b) => n + b.text.length, 0)
    const hit = Math.max(-1, ...marks.flatMap(m => head.slice(Math.max(0, m - 20), m + 1).flatMap((h, k) => (cached.has(h) ? [Math.max(0, m - 20) + k] : []))))
    for (const m of marks) cached.add(head[m])
    const read = hit < 0 ? 0 : size(hit)
    return { call: label, markers: marks.length, read, written: size(marks.at(-1)) - read }
  })
}
const today = run(b => b)
const moved = run(b => {
  const r = moveToolList(b)
  if (!r.moved) throw new Error(`kept: ${r.why}`)
  return r.body
})
const list = moveToolList(calls[0].body).body.system.at(-1).text
console.log(JSON.stringify({ names: list.split('\n').length - 1, listChars: list.length, calls: today.map((t, i) => ({ call: t.call, today: { ...t, call: undefined }, moved: { ...moved[i], call: undefined } })) }, null, 1))
