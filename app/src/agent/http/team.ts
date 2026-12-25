// The team over HTTP (route 3).
import type { MemberRecord } from '../types'
import type { Transport } from './transport'

/**
 * Route 3, every page: the counts, the names of who did what and the roles on the Members page all take this list as the
 * whole team (removed people included), so a page of it is never shown as the team.
 */
export async function readTeam(http: Transport): Promise<MemberRecord[]> {
  const team: MemberRecord[] = []
  let cursor: string | null = null
  do {
    const page: { items: MemberRecord[]; nextCursor: string | null } = await http.call({ method: 'GET', path: cursor === null ? '/api/members' : `/api/members?cursor=${encodeURIComponent(cursor)}`, schema: 'members' })
    team.push(...page.items)
    cursor = page.nextCursor
  } while (cursor !== null)
  return team
}
