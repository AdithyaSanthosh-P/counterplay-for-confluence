/**
 * Kill test 2 (T-203): helpers for the blind translations. Each card quotes the sentence of
 * test/blind/designs/<id>.md it was read from; a quote that does not occur on the page throws.
 */
import { readFileSync } from 'node:fs'
import type { Card, Expr, Model, SourceRef, Type } from '../../../../src/contract'
import { collapseWhitespace, resolveQuote } from '../../../../src/shared/anchor'

export { add, and, eq, f, ge, le, lit, lt, max, ne, not, now, or, p, v } from '../../../../models/kit'
export const sub = (a: Expr, b: Expr): Expr => ({ op: 'sub', args: [a, b] })
export const gt = (a: Expr, b: Expr): Expr => ({ op: 'gt', args: [a, b] })
export const ite = (c: Expr, a: Expr, b: Expr): Expr => ({ op: 'ite', args: [c, a, b] })

export const bool = (): Type => ({ kind: 'bool' })
export const int = (min: number, max: number): Type => ({ kind: 'int', min, max })
export const enm = (...values: string[]): Type => ({ kind: 'enum', values })

export function designPage(id: string) {
  const text = collapseWhitespace(readFileSync(new URL(`../../designs/${id}.md`, import.meta.url), 'utf8'))
  const ref = (quote: string): SourceRef => {
    if (!resolveQuote(text, { quote, occurrence: 0 })) throw new Error(`${id}: quote not on the page: ${quote}`)
    return { quote, occurrence: 0, pageVersion: 1 }
  }
  const card = (id: string, label: string, ...quotes: string[]): Card => ({ id, label, status: 'confirmed', source: quotes.map(ref) })
  return { card, ref }
}

export type Translation = Model
