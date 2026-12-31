// The shape of a pack's data and of one write operation's browser-safe data. Core owns these
// types; a pack's `pack.ts` declares its data `as const satisfies PackData`. Types only: this file imports nothing, so
// the browser, the product Worker and the hub can all bundle the data built on it. Server-only text (the prompt's words,
// the ceiling page's line) is never here: it is a field on the operation's server entry.

/** Which ceiling values mean something for an operation (shared/audit-text.ts `ceilingWords`, the ceiling page's `applies`). */
export interface OperationLimits {
  /** A grant can cover it (no effect flag): it has a daily count. */
  readonly perDay: boolean
  /** Its calls can become a batch. */
  readonly batch: boolean
  /** Its units are the shop's minor currency units. */
  readonly money: boolean
}

/** One write operation's data, the same in every bundle. */
export interface OperationData {
  /** The saved operation key (N76), `<connector id>.<...>` for a pack's operation. */
  readonly key: string
  /**
   * Its place in `WRITE_OPERATIONS`, which the settings list and code mode's proposal tools follow. Unique across core
   * and every installed pack: the builder sorts by it and throws on a duplicate.
   */
  readonly order: number
  /** What it does, as a person reads it (the audit log, the permissions list, the ceiling page). */
  readonly title: string
  /** The tool it writes to, as the permissions list and the audit log name it ("Shopify"). */
  readonly toolLabel: string
  readonly limits: OperationLimits
  /** The server entry's own `customerNotTold`, for the words the activity log says without it. */
  readonly customerNotTold?: true
}

/** One read the agent has in a pack's connector, as the Tools page lists it. Reads are always on: no switch, no limit. */
export interface ReadData {
  /** The hub tool's name (`orders_search`); the hub's own tests check each one exists there. */
  readonly key: string
  /** What it does, as a person reads it ("Find orders"). */
  readonly title: string
  /** One plain line more. */
  readonly text: string
  /** The pack's connector it reads from (`shopify`): a task's step names it and wears its logo. */
  readonly connector: string
  /** A task's step while it runs, without the tool's name ("Reading orders"); finished, its first word is said in the past. */
  readonly step: string
  /**
   * Its answer names a customer (a name, an email). The one kind of read an Admin can block, for the whole brand
   * (`CUSTOMER_DETAILS_SETTING`, shared/contract/settings-table.ts); the hub's own tests check the hub marks the same tools.
   */
  readonly customerDetails?: true
}

/** An installed pack's data: its id (its folder's name), the connector ids its keys start with, its reads and its operations. */
export interface PackData {
  readonly id: string
  readonly connectors: readonly string[]
  readonly reads: readonly ReadData[]
  readonly operations: readonly OperationData[]
}
