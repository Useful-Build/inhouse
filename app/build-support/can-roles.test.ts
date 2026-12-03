// U-12: the client offers a chat, the bell, Upload and requests to exactly the roles the server's rows allow. All four
// follow the role (shared/contract/keys.ts `BRAND_PERSON_ROLES`, read by src/state/can.ts); the rows for a turn, a new
// chat, the bell and a chat's job must allow exactly those. Read from the matrix file's text (build-support doesn't
// load the Worker's code).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { BRAND_PERSON_ROLES } from '../shared/contract/keys.ts'

const matrix = readFileSync(fileURLToPath(new URL('../server/access-matrix.ts', import.meta.url)), 'utf8')

it('rows 23, 29, 60, 63, 81 and 100 allow exactly the roles the client offers a chat, the bell, Upload and requests to', () => {
  for (const [method, pattern] of [['POST', '/api/chats/:id/turns'], ['GET', '/api/notifications'], ['POST', '/api/chats'], ['GET', '/api/chats/:id/job'], ['POST', '/api/library/uploads'], ['POST', '/api/team-requests']] as const) {
    const line = matrix.split('\n').find(l => l.includes(`method: '${method}', pattern: '${pattern}',`))
    expect(line, `${method} ${pattern}`).toBeDefined()
    const allow = /allow: \[([^\]]*)\]/.exec(line!)?.[1]?.split(',').map(s => s.trim().replace(/'/g, '')).filter(Boolean)
    expect([...(allow ?? [])].sort(), `${method} ${pattern}`).toEqual([...BRAND_PERSON_ROLES].sort())
  }
})
