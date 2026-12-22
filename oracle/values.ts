import { createHash } from 'node:crypto'
import type { Card, Expr, Model, State, Type, Value, Var } from '../src/contract'

// Rendering the entries directly also sorts integer-like field names lexically.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const obj = value as Record<string, unknown>
  return '{' + Object.keys(obj).sort().filter(k => obj[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}'
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

const groups = ['params', 'actors', 'vars', 'messages', 'timers', 'transitions', 'decisions', 'requirements'] as const

export function cards(model: Model): Card[] {
  return groups.flatMap((name): Card[] => Array.isArray(model?.[name]) ? model[name] : [])
}

export function hashModel(model: Model): string {
  // A message field can itself be called "label", "source", etc.
  const body = { ...model } as Record<string, unknown>
  for (const name of groups) {
    if (Array.isArray(body[name])) {
      body[name] = body[name].map(card => {
        const { label, note, status, source, ...rest } = card ?? {}
        return rest
      })
    }
  }
  return digest(body)
}

export function readable(v: Var, actor: string): boolean {
  return (v.scope !== 'shared' && v.scope === actor) || v.readers.includes(actor)
}

export function inRange(type: Type, value: Value): boolean {
  switch (type.kind) {
    case 'bool': return typeof value === 'boolean'
    case 'int': return typeof value === 'number' && Number.isSafeInteger(value) && value >= type.min && value <= type.max
    case 'enum': return typeof value === 'string' && type.values.includes(value)
  }
}

export function integer(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RangeError('Arithmetic exceeded the safe integer range')
  return n
}

export function evaluate(expr: Expr, model: Model, state?: State, fields?: Record<string, Value>): Value {
  if ('lit' in expr) return expr.lit
  if ('var' in expr) return state!.vals[expr.var]!
  if ('field' in expr) return fields![expr.field]!
  if ('now' in expr) return state!.now
  if ('param' in expr) return model.params.find(p => p.id === expr.param)!.value

  const read = (e: Expr) => evaluate(e, model, state, fields)
  switch (expr.op) {
    case 'not': return !read(expr.args[0])
    case 'and': return expr.args.every(read)
    case 'or': return expr.args.some(read)
    case 'ite': return read(expr.args[0]) ? read(expr.args[1]) : read(expr.args[2])
    case 'eq': return read(expr.args[0]) === read(expr.args[1])
    case 'ne': return read(expr.args[0]) !== read(expr.args[1])
  }
  const a = read(expr.args[0]) as number
  const b = read(expr.args[1]) as number
  switch (expr.op) {
    case 'lt': return a < b
    case 'le': return a <= b
    case 'gt': return a > b
    case 'ge': return a >= b
    case 'add': return integer(a + b)
    case 'sub': return integer(a - b)
    case 'min': return Math.min(a, b)
    case 'max': return Math.max(a, b)
  }
}
