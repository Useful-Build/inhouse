// The model judge: one clean `claude -p` session looks at the products' photos and at the picture made from them, and says
// what changed. It isn't told which side is the original or what the label should say, and each pair is judged in both orders.
// It runs on the signed-in seat, never on an API key.
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { Verdict } from './score.ts'

export const JUDGE = { model: 'claude-opus-5-6', effort: 'high' } as const
/** What a session of the design judge came to at list price (2026-12-29: $6.17 for 48), with the same model and effort. */
export const JUDGE_USD = 0.13
const SESSION_MS = 600_000

/** `first`: the side the photos are shown on. */
export type Judge = (photos: readonly string[], picture: string, first: 'photos' | 'picture') => Promise<{ verdict: Verdict; usd: number }>

const AnswerSchema = z.enum(['same', 'changed', 'hidden'])
const VerdictSchema = z.strictObject({ words: AnswerSchema, logo: AnswerSchema, colours: AnswerSchema, shape: AnswerSchema, why: z.string() })

export const promptOf = (sides: Readonly<Record<'A' | 'B', readonly string[]>>, products: number): string => `Folders A and B hold pictures of ${products === 1 ? 'one packaged product' : `the same ${products} packaged products, one to a picture on one side and all together on the other`}. Open every picture with Read before you answer:
A/: ${sides.A.join(', ')}
B/: ${sides.B.join(', ')}

Would a shopper holding the ${products === 1 ? 'product' : 'products'} from A say B shows the very same ${products === 1 ? 'one' : 'ones'}? Compare only the ${products === 1 ? 'product' : 'products'}. The background, light, shadows, camera angle and size in the frame are meant to differ and never count.

Answer each point with "same", "changed", or "hidden" (it can't be seen well enough on one side to tell)${products === 1 ? '' : '. One product that changed makes the point "changed"'}:
- words: every word on the label is spelled the same, in the same place, with none added, lost or turned into marks that only look like letters.
- logo: the same mark, with the same parts in the same arrangement.
- colours: each part and the label have the same colours, allowing for the light.
- shape: the same parts and proportions: body, lid or closure, and the label's outline, allowing for the angle.

Reply with only a JSON object, no other text:
{"words": "...", "logo": "...", "colours": "...", "shape": "...", "why": "<one sentence naming each difference>"}`

export function verdictOf(text: string): Verdict {
  const json = /\{[\s\S]*\}/.exec(text)
  if (!json) throw new Error('the judge answered no JSON')
  return VerdictSchema.parse(JSON.parse(json[0]))
}

function session(prompt: string, cwd: string): Promise<{ text: string; usd: number }> {
  const home = process.env.HOME ?? ''
  const { ANTHROPIC_API_KEY: _key, ANTHROPIC_AUTH_TOKEN: _token, ...env } = process.env
  const args = [
    '-p', prompt, '--model', JUDGE.model, '--effort', JUDGE.effort, '--output-format', 'json', '--no-session-persistence',
    '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands',
    '--settings', JSON.stringify({ claudeMdExcludes: [`${home}/.claude/CLAUDE.md`, '**/CLAUDE.md'] }),
    '--tools', 'Read', '--allowedTools', 'Read', '--permission-mode', 'dontAsk', '--max-budget-usd', '1',
  ]
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: SESSION_MS, killSignal: 'SIGKILL' })
    let out = ''
    child.stdout.on('data', d => { out += d })
    child.stderr.resume()
    child.on('error', reject)
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`the judge's session exited ${code}`))
      try {
        const answer = z.object({ result: z.string(), is_error: z.boolean(), total_cost_usd: z.number() }).parse(JSON.parse(out))
        if (answer.is_error) return reject(new Error("the judge's session answered an error"))
        resolve({ text: answer.result, usd: answer.total_cost_usd })
      } catch (e) {
        reject(e)
      }
    })
  })
}

export const claudeJudge: Judge = async (photos, picture, first) => {
  const dir = mkdtempSync(join(tmpdir(), 'label-judge-'))
  try {
    const [photoSide, pictureSide] = first === 'photos' ? ['A', 'B'] as const : ['B', 'A'] as const
    mkdirSync(join(dir, 'A'))
    mkdirSync(join(dir, 'B'))
    const place = (side: 'A' | 'B', paths: readonly string[]): string[] => paths.map((path, i) => {
      const name = `picture-${i + 1}.${basename(path).split('.').at(-1)}`
      copyFileSync(path, join(dir, side, name))
      return name
    })
    const sides = { [photoSide]: place(photoSide, photos), [pictureSide]: place(pictureSide, [picture]) } as Record<'A' | 'B', string[]>
    const { text, usd } = await session(promptOf(sides, photos.length), dir)
    return { verdict: verdictOf(text), usd }
  } finally {
    rmSync(dir, { recursive: true })
  }
}
