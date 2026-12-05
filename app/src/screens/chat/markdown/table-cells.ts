// Which table cells keep one line (S-51): a value, not a sentence.
/** A cell that reads as one value (S-51): digits with a currency, sign, unit, separators or a short date, and no words. */
export const numberLike = (text: string): boolean => {
  const t = text.trim()
  return t !== '' && t.length <= 24 && /\d/.test(t) && /^[\d\s.,:%+\-–/$€£¥()#xX×]*(?:[A-Za-z]{1,3})?$/.test(t)
}
