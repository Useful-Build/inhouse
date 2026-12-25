// The token shapes the leak check looks for, and the encodings a token may leave in, shared by the egress's property tests.
import { fc } from '@fast-check/vitest'

export type TokenType = 'email' | 'digits' | 'order' | 'mixed'
export const TYPES: readonly TokenType[] = ['email', 'digits', 'order', 'mixed']

export const toBase64 = (s: string): string => {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin)
}
export const toBase64Url = (s: string): string => toBase64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const toHex = (s: string): string => [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')
export const percentEncodeAll = (s: string): string => [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).padStart(2, '0').toUpperCase()}`).join('')

const isDateShaped = (s: string) => /^\d{4}-\d{2}-\d{2}(?:[Tt]\d{2})?$/.test(s) || /^\d{8}[Tt]\d{2,6}[Zz]?$/.test(s)

export const TOKEN_ARB: Record<TokenType, fc.Arbitrary<string>> = {
  email: fc
    .tuple(fc.stringMatching(/^[a-z][a-z0-9._-]{2,10}$/), fc.stringMatching(/^[a-z][a-z0-9-]{2,8}$/), fc.constantFrom('com', 'org', 'net', 'io'))
    .map(([local, domain, tld]) => `${local}@${domain}.${tld}`),
  digits: fc.stringMatching(/^[1-9][0-9]{7,13}$/),
  order: fc.stringMatching(/^#[1-9][0-9]{2,6}$/),
  mixed: fc.stringMatching(/^[A-Za-z0-9_-]{12,24}$/).filter(s => /[A-Za-z]/.test(s) && /\d/.test(s) && !isDateShaped(s)),
}

/** Characters glued onto a token in the URL (the `adjacent` context), by what can sit next to it and still be found. */
export function glue(type: TokenType, token: string, sep: string): string {
  switch (type) {
    case 'email':
      return `x.${token}.y`
    case 'digits':
      return `x${token}y`
    case 'order':
      return `x${token}${sep === '.' ? 'a' : sep}x`
    case 'mixed':
      return `x${sep}${token}${sep}y`
  }
}

/** Flips the case of the letters the mask marks (an encoding whose letters carry no case: never base64url). */
export const recase = (s: string, mask: boolean[]) => [...s].map((c, i) => (mask[i % mask.length] ? c.toUpperCase() : c.toLowerCase())).join('')
