/**
 * Helpers for the seed designs (T-103): expressions, cards that quote their sentences, and the page as ADF.
 * Every model here is hand-written against project/engine-contract.md.
 */
import type { Card, Expr, Model, SourceRef, Value } from '../src/contract'
import type { AdfNode } from '../src/shared/anchor'

export const lit = (v: Value): Expr => ({ lit: v })
export const v = (id: string): Expr => ({ var: id })
export const p = (id: string): Expr => ({ param: id })
export const f = (name: string): Expr => ({ field: name })
export const now: Expr = { now: true }
export const not = (a: Expr): Expr => ({ op: 'not', args: [a] })
export const and = (...args: Expr[]): Expr => ({ op: 'and', args })
export const or = (...args: Expr[]): Expr => ({ op: 'or', args })
export const eq = (a: Expr, b: Expr): Expr => ({ op: 'eq', args: [a, b] })
export const ne = (a: Expr, b: Expr): Expr => ({ op: 'ne', args: [a, b] })
export const lt = (a: Expr, b: Expr): Expr => ({ op: 'lt', args: [a, b] })
export const le = (a: Expr, b: Expr): Expr => ({ op: 'le', args: [a, b] })
export const ge = (a: Expr, b: Expr): Expr => ({ op: 'ge', args: [a, b] })
export const add = (a: Expr, b: Expr): Expr => ({ op: 'add', args: [a, b] })
export const max = (a: Expr, b: Expr): Expr => ({ op: 'max', args: [a, b] })

/** Source references to sentences of the page; each occurs once there, so occurrence 0. */
export const from = (...quotes: string[]): SourceRef[] => quotes.map((quote) => ({ quote, occurrence: 0, pageVersion: 1 }))

/** A confirmed card quoting one or more sentences of its page. */
export const card = (id: string, label: string, ...quotes: string[]): Card => ({ id, label, status: 'confirmed', source: from(...quotes) })

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export function byId<T extends { id: string }>(xs: T[], id: string): T {
  const x = xs.find((e) => e.id === id)
  if (!x) throw new Error(`seed design: no element ${id}`)
  return x
}

/** A page: a title, then sections of paragraphs, each paragraph a list of sentences. */
export interface PageSpec {
  title: string
  sections: { heading?: string; paragraphs: string[][] }[]
}

export function adfPage(spec: PageSpec): AdfNode {
  const text = (t: string): AdfNode => ({ type: 'text', text: t })
  const content: AdfNode[] = [{ type: 'heading', attrs: { level: 1 }, content: [text(spec.title)] }]
  for (const s of spec.sections) {
    if (s.heading) content.push({ type: 'heading', attrs: { level: 2 }, content: [text(s.heading)] })
    for (const para of s.paragraphs) content.push({ type: 'paragraph', content: [text(para.join(' '))] })
  }
  return { type: 'doc', version: 1, content } as AdfNode
}

/** One seed design: its page, the design as written (fails), and the design with the page's proposed fix. */
export interface SeedDesign {
  id: string
  page: PageSpec
  failing: Model
  fixed: Model
  /** Further designs on the same page, each validated and quoted like the fixed one. */
  variants?: Model[]
}
