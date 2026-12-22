import Button from '@atlaskit/button/new'
import type { Expr, Model } from '@contract'
import { exprText } from '../lib/exprText'
import { makeLabeler } from '../lib/labels'

type Op = Extract<Expr, { op: string }>['op']

const OPS: { op: Op; text: string; arity: number }[] = [
  { op: 'and', text: 'all of', arity: -1 },
  { op: 'or', text: 'any of', arity: -1 },
  { op: 'not', text: 'not', arity: 1 },
  { op: 'eq', text: 'is equal to', arity: 2 },
  { op: 'ne', text: 'is not equal to', arity: 2 },
  { op: 'lt', text: 'is less than', arity: 2 },
  { op: 'le', text: 'is at most', arity: 2 },
  { op: 'gt', text: 'is more than', arity: 2 },
  { op: 'ge', text: 'is at least', arity: 2 },
  { op: 'add', text: 'plus', arity: 2 },
  { op: 'sub', text: 'minus', arity: 2 },
  { op: 'min', text: 'the smaller of', arity: 2 },
  { op: 'max', text: 'the larger of', arity: 2 },
  { op: 'ite', text: 'if … then … else …', arity: 3 },
]

const VALUE_KINDS = [
  { id: 'number', text: 'a number' },
  { id: 'flag', text: 'true or false' },
  { id: 'name', text: 'a named value' },
  { id: 'var', text: 'a piece of state' },
  { id: 'param', text: 'a constant' },
  { id: 'field', text: 'a field of the message' },
  { id: 'now', text: 'the clock' },
]

function kindOf(e: Expr): string {
  if ('lit' in e) return typeof e.lit === 'number' ? 'number' : typeof e.lit === 'boolean' ? 'flag' : 'name'
  if ('var' in e) return 'var'
  if ('param' in e) return 'param'
  if ('field' in e) return 'field'
  if ('now' in e) return 'now'
  return `op:${e.op}`
}

function fresh(kind: string, model: Model): Expr {
  if (kind === 'number') return { lit: 0 }
  if (kind === 'flag') return { lit: true }
  if (kind === 'name') return { lit: '' }
  if (kind === 'var') return { var: model.vars[0]?.id ?? '' }
  if (kind === 'param') return { param: model.params[0]?.id ?? '' }
  if (kind === 'field') return { field: '' }
  if (kind === 'now') return { now: true }
  const op = kind.slice(3) as Op
  const spec = OPS.find((o) => o.op === op)!
  const args = Array.from({ length: spec.arity < 0 ? 2 : spec.arity }, () => ({ lit: spec.op === 'and' || spec.op === 'or' || spec.op === 'not' ? true : 0 }) as Expr)
  return { op, args } as Expr
}

interface Props {
  value: Expr
  onChange: (e: Expr) => void
  model: Model
  /** Accessible name of this expression, and the prefix of every control inside it. */
  label: string
  /** Only constants and numbers: used for message delays. */
  top?: boolean
}

/** Builds an expression from choices, so no one writes JSON. The sentence under it says what it means. */
export function ExprBuilder({ value, onChange, model, label, top = true }: Props) {
  const kind = kindOf(value)
  const L = makeLabeler(model)
  const spec = kind.startsWith('op:') ? OPS.find((o) => o.op === kind.slice(3)) : undefined

  const args = 'args' in value ? (value.args as Expr[]) : []
  const setArg = (i: number, e: Expr) => onChange({ ...(value as object), args: args.map((a, j) => (j === i ? e : a)) } as Expr)

  return (
    <div className={top ? 'cp-expr cp-expr-top' : 'cp-expr'}>
      <select aria-label={`${label}: kind`} value={kind} onChange={(e) => onChange(fresh(e.target.value, model))}>
        <optgroup label="A value">
          {VALUE_KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.text}
            </option>
          ))}
        </optgroup>
        <optgroup label="A comparison or calculation">
          {OPS.map((o) => (
            <option key={o.op} value={`op:${o.op}`}>
              {o.text}
            </option>
          ))}
        </optgroup>
      </select>
      {'lit' in value && typeof value.lit === 'number' && (
        <input type="number" aria-label={`${label}: number`} value={value.lit} onChange={(e) => onChange({ lit: Number(e.target.value) })} />
      )}
      {'lit' in value && typeof value.lit === 'boolean' && (
        <select aria-label={`${label}: true or false`} value={String(value.lit)} onChange={(e) => onChange({ lit: e.target.value === 'true' })}>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      )}
      {'lit' in value && typeof value.lit === 'string' && <input type="text" aria-label={`${label}: name`} value={value.lit} onChange={(e) => onChange({ lit: e.target.value })} />}
      {'var' in value && (
        <select aria-label={`${label}: state`} value={value.var} onChange={(e) => onChange({ var: e.target.value })}>
          {!model.vars.some((v) => v.id === value.var) && <option value={value.var}>{value.var || 'choose…'}</option>}
          {model.vars.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      )}
      {'param' in value && (
        <select aria-label={`${label}: constant`} value={value.param} onChange={(e) => onChange({ param: e.target.value })}>
          {!model.params.some((p) => p.id === value.param) && <option value={value.param}>{value.param || 'choose…'}</option>}
          {model.params.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      )}
      {'field' in value && <input type="text" aria-label={`${label}: field name`} value={value.field} onChange={(e) => onChange({ field: e.target.value })} />}

      {spec && (
        <div className="cp-expr-args">
          {args.map((a, i) => (
            <div key={i} className="cp-expr-arg">
              <ExprBuilder value={a} onChange={(e) => setArg(i, e)} model={model} label={`${label}, part ${i + 1}`} top={false} />
              {spec.arity < 0 && args.length > 1 && (
                <Button appearance="subtle" spacing="compact" aria-label={`Remove ${label}, part ${i + 1}`} onClick={() => onChange({ op: spec.op, args: args.filter((_, j) => j !== i) } as Expr)}>
                  Remove
                </Button>
              )}
            </div>
          ))}
          {spec.arity < 0 && (
            <Button spacing="compact" aria-label={`Add a part to ${label}`} onClick={() => onChange({ op: spec.op, args: [...args, { lit: true }] } as Expr)}>
              Add a part
            </Button>
          )}
        </div>
      )}
      {top && <p className="cp-subtle cp-expr-text">{exprText(value, L)}</p>}
    </div>
  )
}
