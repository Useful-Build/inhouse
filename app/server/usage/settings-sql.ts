// The brand's spending settings as SQL expressions, so a ledger batch reads them in the same transaction as its write
// (p3-design section 9: the cap is read from `settings` inside the reserve batch). Values are stored as JSON
// (`settings.value_json`): `s:cap` is the money field's saved text (`"$320"`, `"$300.50"`, settings-table.ts
// `CAP_PATTERN` and `capOk`), `s:job_cap` uses the same format, and `s:alert` is one of `ALERT_AT`. A reset stores `null`.
import { DEFAULT_JOB_BUDGET_USD, MAX_JOB_BUDGET_USD, MIN_JOB_BUDGET_USD } from '../../shared/contract/settings-table.ts'
import { PROACTIVE_BUDGET_MICRO } from '../../shared/contract/proactive.ts'

const moneyMicroSql = (key: 's:cap' | 's:job_cap') => `(SELECT CASE
    WHEN w <> '' AND w NOT GLOB '*[^0-9]*' AND length(w) <= 6
      AND (c IS NULL OR (length(c) = 2 AND c NOT GLOB '*[^0-9]*'))
    THEN CAST(w AS INTEGER) * 1000000 + COALESCE(CAST(c AS INTEGER), 0) * 10000 END
  FROM (SELECT CASE WHEN instr(d, '.') > 0 THEN substr(d, 1, instr(d, '.') - 1) ELSE d END AS w,
               CASE WHEN instr(d, '.') > 0 THEN substr(d, instr(d, '.') + 1) ELSE NULL END AS c
        FROM (SELECT substr(v, 2) AS d
              FROM (SELECT json_extract(value_json, '$') AS v FROM settings
                    WHERE owner = 'brand' AND key = '${key}' AND json_valid(value_json))
              WHERE typeof(v) = 'text' AND substr(v, 1, 1) = '$')))`

/**
 * `s:cap` in micro-USD; 0 when the row is missing, reset or not a valid cap (above $0, at most $100,000, whole dollars
 * or two-digit cents, no grouping), so nothing can be reserved against it. settings-sql.test.ts compares it with
 * `capOk` on generated text.
 */
export const CAP_MICRO_SQL = `(SELECT CASE WHEN micro BETWEEN 1 AND 100000000000 THEN micro ELSE 0 END
  FROM (SELECT ${moneyMicroSql('s:cap')} AS micro))`

/**
 * `s:job_cap` in micro-USD, snapshotted by `openJob`: the default ($25) when the row is missing, reset, not valid money
 * text or below the start hold; a value above the code ceiling ($100) is clamped to it, even one stored directly.
 * settings-sql.test.ts compares it with `capOk(v, MAX_JOB_BUDGET_USD, MIN_JOB_BUDGET_USD)` on generated text.
 */
export const JOB_BUDGET_MICRO_SQL = `(SELECT CASE WHEN micro >= ${Math.round(MIN_JOB_BUDGET_USD * 1_000_000)}
    THEN MIN(micro, ${MAX_JOB_BUDGET_USD * 1_000_000}) ELSE ${DEFAULT_JOB_BUDGET_USD * 1_000_000} END
  FROM (SELECT ${moneyMicroSql('s:job_cap')} AS micro))`

/** What `s:alert` means when it isn't set: the Usage page's default level. */
export const DEFAULT_ALERT_PCT = 80

/** `s:alert` as a percent of the cap; the default when unset or not one of the Settings page's levels. */
export const ALERT_PCT_SQL = `COALESCE((SELECT CASE json_extract(value_json, '$')
    WHEN '50%' THEN 50 WHEN '70%' THEN 70 WHEN '80%' THEN 80 WHEN '90%' THEN 90 WHEN '100%' THEN 100 END
  FROM settings WHERE owner = 'brand' AND key = 's:alert' AND json_valid(value_json)), ${DEFAULT_ALERT_PCT})`

/**
 * Text with no NUL in it. SQLite's `length` and `GLOB` stop at a NUL, so a value such as `m_admin` + NUL + anything passes
 * them (and the table's CHECKs); `instr` doesn't stop there.
 */
const textNoNulSql = (col: string) => `(typeof(${col}) = 'text' AND instr(${col}, char(0)) = 0)`
/** A member id as `MEMBER_ID_PATTERN` has it (`m_` and 1 to 64 of letters, digits, `_` and `-`), as SQL over a column. */
const memberIdSql = (col: string) =>
  `(${textNoNulSql(col)} AND length(${col}) BETWEEN 3 AND 66 AND substr(${col}, 1, 2) = 'm_' AND substr(${col}, 3) NOT GLOB '*[^A-Za-z0-9_-]*')`
const intBetween = (col: string, lo: number, hi: number) => `(typeof(${col}) = 'integer' AND ${col} BETWEEN ${lo} AND ${hi})`

/**
 * The gate row as M5-S's `parseGate` (server/proactive/gate.ts, #836 at 23cbbb3b) takes it, field by field: anything that
 * parse calls corrupt (a budget under $10 or not a whole number, a member id of the wrong shape or with a NUL in it, a
 * quiet-hours or brief time that isn't NUL-free text (the table's CHECKs hold its shape), an epoch or revision out of
 * range, a value of the wrong type) fails here too, so the ledger never reads a row as on that the gate reads as off. A
 * budget over the maximum isn't corrupt there (`capOf` clamps it), so it's clamped here too.
 */
const GATE_ROW_OK_SQL = `(${intBetween('enabled', 0, 1)} AND ${intBetween('epoch', 0, 999_999_999)}
    AND (budget_micro IS NULL OR ${intBetween('budget_micro', PROACTIVE_BUDGET_MICRO.min, Number.MAX_SAFE_INTEGER)})
    AND (budget_set_by IS NULL OR ${memberIdSql('budget_set_by')}) AND ${intBetween('rev', 1, 999_999_999)}
    AND ${memberIdSql('updated_by')} AND ${intBetween('updated_at_ms', 0, Number.MAX_SAFE_INTEGER)}
    AND ${textNoNulSql('quiet_from')} AND ${textNoNulSql('quiet_to')} AND ${textNoNulSql('brief_at')})`

/**
 * Stage 1 M5-L (N58): the proactive pool's cap in micro-USD, as the ledger reads it inside the stamped batch: the brand's
 * `proactive_gate.budget_micro` while the row is whole by `parseGate`'s rules, `enabled = 1` with a budget an Admin set
 * (`budget_set_by`), and the build switch (`buildOn`, `proactiveBuildOn`) is on, at most `PROACTIVE_BUDGET_MICRO.max` (as
 * M5-S's `capOf`); **else 0**, so nothing can be reserved or extended on the pool while any of them fails. A missing row is 0.
 * `buildOn` false compiles to the literal 0: the gate row isn't even read.
 */
export const poolCapMicroSql = (buildOn: boolean): string => buildOn
  ? `COALESCE((SELECT CASE WHEN ${GATE_ROW_OK_SQL} AND enabled = 1 AND budget_micro > 0 AND budget_set_by IS NOT NULL
        THEN MIN(budget_micro, ${PROACTIVE_BUDGET_MICRO.max}) ELSE 0 END
      FROM proactive_gate WHERE id = 1), 0)`
  : '0'
