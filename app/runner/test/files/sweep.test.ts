// Each turn's sweep of `inputs/` and `outputs/` (files the chat no longer holds go). Ways it could fail, written
// first: a folder that is gone, or swapped for a symlink, between the walk and the removal (a process the last turn
// left running) fails the whole restore and so the turn; or any other failure there is swallowed instead of failing it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OUTPUTS_MAX_WALK, createFiles } from '../../src/files/files.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'

// Runs right before a folder below a top is opened the second time (the walk opened it first; the sweep opens it to
// remove a file), so a test can change the folder between the walk and the removal.
const beforeOpen = vi.hoisted(() => ({ fn: null as ((segments: string[]) => void) | null, opened: new Map<string, number>() }))
vi.mock('../../src/files/safe-dir.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/files/safe-dir.ts')>()
  return {
    ...real,
    openBelow: async (...args: Parameters<typeof real.openBelow>) => {
      const key = args[1].join('/')
      const n = (beforeOpen.opened.get(key) ?? 0) + 1
      beforeOpen.opened.set(key, n)
      if (n === 2) beforeOpen.fn?.(args[1])
      return real.openBelow(...args)
    },
  }
})

let cwd: string
let elsewhere: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'runner-sweep-'))
  elsewhere = mkdtempSync(join(tmpdir(), 'runner-sweep-elsewhere-'))
})
afterEach(() => {
  beforeOpen.fn = null
  beforeOpen.opened.clear()
  rmSync(cwd, { recursive: true, force: true })
  rmSync(elsewhere, { recursive: true, force: true })
})

function sweep() {
  const logs: Record<string, unknown>[] = []
  const f = createFiles({ fetch: fakeEgress().fetch, proxyUrl: PROXY_URL, cwd, caps: { maxFileBytes: 1000, maxFilesPerTurn: 10, maxRestoreBytes: 1000, allowedTypes: ['text/plain'] }, log: (e) => logs.push(e) })
  // The chat holds no files: everything under inputs/ and outputs/ is unheld.
  return { run: () => f.restore(), logs }
}

const put = (rel: string) => {
  mkdirSync(join(cwd, rel, '..'), { recursive: true })
  writeFileSync(join(cwd, rel), 'x')
}

describe('the kept turn\'s sweep', () => {
  it('skips a folder gone or swapped for a symlink since the walk, and still removes the rest', async () => {
    put('outputs/top.txt')
    put('outputs/gone/a.txt')
    put('outputs/swapped/b.txt')
    put('inputs/c.txt')
    writeFileSync(join(elsewhere, 'b.txt'), 'theirs')
    beforeOpen.fn = ([first]) => {
      if (first === 'gone') rmSync(join(cwd, 'outputs', 'gone'), { recursive: true })
      if (first === 'swapped') {
        renameSync(join(cwd, 'outputs', 'swapped'), join(cwd, 'outputs', 'moved'))
        symlinkSync(elsewhere, join(cwd, 'outputs', 'swapped'))
      }
    }
    const { run, logs } = sweep()
    await run()
    expect(logs.filter((l) => l.type === 'files_sweep_skipped')).toEqual(expect.arrayContaining([{ type: 'files_sweep_skipped', code: 'ENOENT', syscall: expect.any(String) }, { type: 'files_sweep_skipped', code: 'not_followed' }]))
    expect(logs.filter((l) => l.type === 'files_sweep_skipped')).toHaveLength(2)
    expect(logs).toContainEqual({ type: 'files_swept', removed: 2 })
    expect([existsSync(join(cwd, 'outputs', 'top.txt')), existsSync(join(cwd, 'inputs', 'c.txt'))]).toEqual([false, false])
    // Nothing through the symlink was touched.
    expect(existsSync(join(elsewhere, 'b.txt'))).toBe(true)
  })

  it('removes the folders it empties, and leaves one that still holds something', async () => {
    put('outputs/Acme layoffs/notes/a.txt')
    mkdirSync(join(cwd, 'inputs', 'empty', 'deeper'), { recursive: true })
    mkdirSync(join(cwd, 'outputs', 'linked'))
    symlinkSync(elsewhere, join(cwd, 'outputs', 'linked', 'l'))
    const { run } = sweep()
    await run()
    expect(readdirSync(join(cwd, 'outputs'))).toEqual(['linked'])
    expect(readdirSync(join(cwd, 'inputs'))).toEqual([])
  })

  it('past the walk limit it walks again, so no unheld file or folder name is left', async () => {
    put('outputs/deleted-name/a.txt')
    for (let i = 0; i < OUTPUTS_MAX_WALK; i++) writeFileSync(join(cwd, 'outputs', `f${i}`), '')
    const { run, logs } = sweep()
    await run()
    expect(readdirSync(join(cwd, 'outputs'))).toEqual([])
    expect(logs.filter((l) => l.type === 'files_sweep_truncated')).toEqual([])
    // Ten thousand real files, written and removed.
  }, 30_000)

  it('any other failure there still fails the restore', async () => {
    put('outputs/locked/a.txt')
    beforeOpen.fn = ([first]) => {
      if (first === 'locked') throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }
    await expect(sweep().run()).rejects.toThrow('permission denied')
  })
})
