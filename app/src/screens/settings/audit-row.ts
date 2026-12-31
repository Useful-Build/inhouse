// A Change history row's words. Most lines read "<person> <what they did>"; a line about the agent, an action or a
// connected tool brings its own subject, so it stands as a sentence and the person it concerns reads with the detail.
import type { AuditLine } from '../../agent/types'

const OWN_SUBJECT = /^(the agent|an? )/

export function auditWords({ who, what, detail }: Pick<AuditLine, 'who' | 'what' | 'detail'>): { title: string; desc: string } {
  if (!OWN_SUBJECT.test(what)) return { title: `${who} ${what}`, desc: detail }
  return { title: what.charAt(0).toUpperCase() + what.slice(1), desc: [detail, who].filter(Boolean).join(' · ') }
}
