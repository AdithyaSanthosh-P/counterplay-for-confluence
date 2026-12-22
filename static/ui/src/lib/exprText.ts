import type { Expr } from '@contract'
import type { Labeler } from './labels'

const BINARY: Record<string, string> = { eq: 'is', ne: 'is not', lt: 'is less than', le: 'is at most', gt: 'is more than', ge: 'is at least', add: 'plus', sub: 'minus' }

/** An expression in plain words, using the labels of the cards it mentions. */
export function exprText(e: Expr, L: Labeler): string {
  if (!e || typeof e !== 'object') return '(missing)'
  if ('lit' in e) return typeof e.lit === 'boolean' ? (e.lit ? 'always' : 'never') : String(e.lit)
  if ('var' in e) return L.label(e.var)
  if ('param' in e) return L.label(e.param)
  if ('field' in e) return `the ${e.field} in the message`
  if ('now' in e) return 'the clock'
  const a = (e.args ?? []).map((x) => exprText(x, L))
  switch (e.op) {
    case 'not':
      return `not (${a[0]})`
    case 'and':
    case 'or':
      return a.map((x) => (a.length > 1 && /\b(and|or)\b/.test(x) ? `(${x})` : x)).join(` ${e.op} `)
    case 'min':
      return `the smaller of ${a[0]} and ${a[1]}`
    case 'max':
      return `the larger of ${a[0]} and ${a[1]}`
    case 'ite':
      return `if ${a[0]} then ${a[1]} else ${a[2]}`
    default:
      return `${a[0]} ${BINARY[e.op]} ${a[1]}`
  }
}
