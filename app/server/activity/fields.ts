// What a template's fields may hold: counts, fixed codes, routine ids (read as the routine's current name) and Today
// card ids (read as the card's kind in fixed words), never a name or a member id, so a stored line or notice can't
// carry a person's name and a person deletion needs no UPDATE of the tables.
// Shared by the Activity and notice writers.

export type FieldType = 'number' | 'code' | 'routine' | 'item'
export type FieldSpec = Readonly<Record<string, FieldType>>
export type FieldValues = Readonly<Record<string, string | number>>

/** A fixed code: lowercase letters, digits and `_ . : | -`, 1 to 64 characters. Free text, a name and spaces don't match. */
const CODE = /^[a-z0-9][a-z0-9_.:|-]{0,63}$/
/** A routine's id (`rt_` and its random part, or a pack routine's fixed id): the reader looks its name up. */
const ROUTINE = /^(rt_[A-Za-z0-9_-]{1,61}|routine-[a-z0-9-]{1,56})$/
/** A Today card's id (`p_` and its hash part, or a status card's `p_check_...` without a row): the reader looks its kind up. */
const ITEM = /^p_[A-Za-z0-9_-]{1,61}$/

export class TemplateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TemplateError'
  }
}

/** Throws when `fields` isn't exactly the template's declared fields, each of its declared type. */
export function checkFields(templateId: string, spec: FieldSpec, fields: FieldValues): void {
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(spec, key)) throw new TemplateError(`template ${templateId} doesn't declare field ${key}`)
  }
  for (const [key, type] of Object.entries(spec)) {
    const v = fields[key]
    if (v === undefined) throw new TemplateError(`template ${templateId} needs field ${key}`)
    if (type === 'number') {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new TemplateError(`field ${key} of ${templateId} must be a count`)
    } else if (type === 'routine') {
      if (typeof v !== 'string' || !ROUTINE.test(v)) throw new TemplateError(`field ${key} of ${templateId} must be a routine's id`)
    } else if (type === 'item') {
      if (typeof v !== 'string' || !ITEM.test(v)) throw new TemplateError(`field ${key} of ${templateId} must be a Today item's id`)
    } else if (typeof v !== 'string' || !CODE.test(v) || v.startsWith('m_')) {
      throw new TemplateError(`field ${key} of ${templateId} must be a fixed code, never a name or a member id`)
    }
  }
}

/** The `{slot}` names a text uses (`{items}`, or `{items:thing}`, the count with its noun: "1 thing", "2 things"). */
export const slotsOf = (text: string): string[] => [...text.matchAll(/\{([a-z]+)(?::[a-z]+)?\}/g)].map(m => m[1])
