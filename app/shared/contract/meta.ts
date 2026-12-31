// Who the brand, the agent and the signed-in person are.
import { z } from 'zod'

export const AgentMetaSchema = z.object({
  /** `logoUrl`: the brand's own logo, or null (a letter stands in for it). */
  brand: z.object({ name: z.string(), logoUrl: z.string().nullable(), staff: z.number(), sells: z.string(), emailDomain: z.string() }),
  currentUser: z.object({ id: z.string(), name: z.string(), initials: z.string(), email: z.string(), title: z.string(), role: z.string() }),
})
export type AgentMeta = z.infer<typeof AgentMetaSchema>
