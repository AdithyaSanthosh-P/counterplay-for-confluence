/**
 * Expression evaluation (contract section 1, "Expressions").
 * Arithmetic is on mathematical integers; a value outside the safe-integer range is a range error.
 */
import type { Expr, Value } from '../contract'

export class EvalRangeError extends Error {}

export interface EvalEnv {
  vals: Record<string, Value>
  params: Record<string, number>
  now: number
  fields?: Record<string, Value>
}

function safe(n: number): number {
  if (!Number.isSafeInteger(n)) throw new EvalRangeError(`integer ${n} outside the safe range`)
  return n
}

type Compiled = (env: EvalEnv) => Value

/** Expressions compiled to closures once per expression object; the model's expressions are never mutated. */
const compiled = new WeakMap<Expr, Compiled>()

export function evalExpr(e: Expr, env: EvalEnv): Value {
  let f = compiled.get(e)
  if (!f) {
    f = compile(e)
    compiled.set(e, f)
  }
  return f(env)
}

/** The same semantics as a direct tree walk: same checks, same left-to-right short-circuit order, same errors. */
function compile(e: Expr): Compiled {
  if ('lit' in e) {
    const v = e.lit
    return () => v
  }
  if ('var' in e) {
    const id = e.var
    return (env) => {
      if (!Object.hasOwn(env.vals, id)) throw new Error(`unknown var ${id}`)
      return env.vals[id]!
    }
  }
  if ('param' in e) {
    const id = e.param
    return (env) => {
      if (!Object.hasOwn(env.params, id)) throw new Error(`unknown param ${id}`)
      return env.params[id]!
    }
  }
  if ('field' in e) {
    const id = e.field
    return (env) => {
      if (!env.fields || !Object.hasOwn(env.fields, id)) throw new Error(`unknown field ${id}`)
      return env.fields[id]!
    }
  }
  if ('now' in e) return (env) => env.now
  const a = Array.isArray(e.args) ? (e.args as Expr[]).map(compile) : []
  const [x, y, z] = a as [Compiled, Compiled, Compiled]
  switch (e.op) {
    case 'not':
      return (env) => !x(env)
    case 'and':
      return (env) => {
        for (const f of a) if (!f(env)) return false
        return true
      }
    case 'or':
      return (env) => {
        for (const f of a) if (f(env)) return true
        return false
      }
    case 'eq':
      return (env) => x(env) === y(env)
    case 'ne':
      return (env) => x(env) !== y(env)
    case 'lt':
      return (env) => (x(env) as number) < (y(env) as number)
    case 'le':
      return (env) => (x(env) as number) <= (y(env) as number)
    case 'gt':
      return (env) => (x(env) as number) > (y(env) as number)
    case 'ge':
      return (env) => (x(env) as number) >= (y(env) as number)
    case 'add':
      return (env) => safe((x(env) as number) + (y(env) as number))
    case 'sub':
      return (env) => safe((x(env) as number) - (y(env) as number))
    case 'min':
      return (env) => Math.min(x(env) as number, y(env) as number)
    case 'max':
      return (env) => Math.max(x(env) as number, y(env) as number)
    case 'ite':
      return (env) => (x(env) ? y(env) : z(env))
  }
  return () => undefined as unknown as Value
}
