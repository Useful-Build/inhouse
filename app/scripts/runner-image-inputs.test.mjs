// What reaches the runner image: the Dockerfile forms the reader knows, the ones it refuses, and the decision on a
// change. The probe bundle's imports need the runner's own install, so CI's runner job exercises that part on every run.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { covering, decide, dockerfileInputs, matcher } from './runner-image-inputs.mjs'

const dockerfile = readFileSync(fileURLToPath(new URL('../runner/Dockerfile', import.meta.url)), 'utf8')

describe('the Dockerfile reader', () => {
  test('the real Dockerfile: every context path it copies, no stage copy, no URL', () => {
    expect(dockerfileInputs(dockerfile)).toEqual([
      'runner/package.json', 'runner/package-lock.json', 'runner/src', 'shared/protocol', 'shared/files',
      'shared/chat-title.ts', 'runner/image/python/requirements.txt', 'runner/image/libreoffice/fetch.mjs', 'runner/image/libreoffice/inhouse.xcd',
      'runner/image/plugin', 'runner/image/lib', 'runner/image/bin/claude', 'runner/image/bin/entrypoint.sh',
    ])
  })

  test('flags, continuations, comments inside one, the JSON form and lower case', () => {
    const text = [
      'FROM x AS build',
      'COPY --chown=1:1 --chmod=0644 a/one.ts \\',
      '# a comment Docker drops',
      '     b/two ./dest/',
      'copy ["c/three.json", "/d/"]',
      'ADD --checksum=sha256:00 https://example.test/x.tgz /tmp/x.tgz',
      'ADD --link ./e/four /e',
      'COPY --from=build /out /out',
      'RUN --mount=type=bind,source=f/five,target=/f --mount=type=cache,target=/c make',
      'RUN --mount=type=bind,from=build,source=/x,target=/y true',
      'RUN echo --mount=type=bind,source=not/a/mount',
    ].join('\n')
    expect(dockerfileInputs(text)).toEqual(['a/one.ts', 'b/two', 'c/three.json', 'e/four', 'f/five'])
  })

  test('a bind mount with no source mounts the whole context', () => {
    expect(dockerfileInputs('RUN --mount=target=/ctx ls /ctx')).toEqual(['.'])
  })

  test.each([
    ['a heredoc', 'COPY <<EOF /x\nhi\nEOF'],
    ['a variable', 'COPY $SRC /x'],
    ['a quoted path', 'COPY "a b" /x'],
    ['a [...] class', 'COPY a[0-9].ts /x'],
    ['a path outside the context', 'COPY ../secret /x'],
    ['an escape directive', '# escape=`\nFROM x'],
    ['no destination', 'COPY onlyone'],
  ])('refuses %s', (_, text) => {
    expect(() => dockerfileInputs(text)).toThrow()
  })

  test('any list of sources reads back the same in the shell and the JSON form', () => {
    const seg = fc.stringMatching(/^[a-z0-9_][a-z0-9_-]{0,7}(\.[a-z]{1,3})?$/)
    const src = fc.array(seg, { minLength: 1, maxLength: 4 }).map(s => s.join('/'))
    fc.assert(fc.property(fc.uniqueArray(src, { minLength: 1, maxLength: 5 }), sources => {
      expect(dockerfileInputs(`COPY ${sources.join(' ')} /dest/`)).toEqual(sources)
      expect(dockerfileInputs(`COPY ${JSON.stringify([...sources, '/dest/'])}`)).toEqual(sources)
    }))
  })
})

describe('the decision', () => {
  const inputs = ['app/runner', 'app/shared/protocol', 'app/shared/chat-title.ts', 'app/test/scripted-model/index.ts']

  test('a file the Dockerfile copies alone is a change to the image', () => {
    expect(decide(['app/src/screens/Today.tsx', 'app/shared/chat-title.ts'], inputs))
      .toEqual({ changed: true, why: 'app/shared/chat-title.ts is an image input (app/shared/chat-title.ts)' })
  })

  test('anything in the runner package, or under a copied folder, is a change', () => {
    for (const f of ['app/runner/test/run/keep.test.ts', 'app/runner/Dockerfile', 'app/shared/protocol/wire.ts']) {
      expect(decide([f], inputs).changed).toBe(true)
    }
  })

  test('a neighbour that only shares a prefix is not', () => {
    expect(decide(['app/runner-notes.md', 'app/shared/protocolx/a.ts', 'app/shared/chat-title.ts.bak'], inputs).changed).toBe(false)
  })

  test('no changed files runs it', () => {
    expect(decide([], inputs).changed).toBe(true)
  })

  test('globs match within a segment, as Docker\'s do', () => {
    const reach = matcher(['app/runner/*.json'])
    expect(reach('app/runner/package.json')).toBe('app/runner/*.json')
    expect(reach('app/runner/src/x.json')).toBeUndefined()
  })

  test('covering drops what a wider input holds', () => {
    expect(covering(['app/runner', 'app/runner/src', 'app/shared/files', 'app/shared/files/sniff.ts', 'app/test/a.ts']))
      .toEqual(['app/runner', 'app/shared/files', 'app/test/a.ts'])
  })
})
