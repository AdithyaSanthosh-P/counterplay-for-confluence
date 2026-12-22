/**
 * validate(model): contract section 2. Any error means no verdict other than UNKNOWN / INVALID_MODEL.
 */
import { MODEL_SCHEMA, type Diagnostic, type Expr, type Model, type Type, type Value } from '../contract'
import { evalExpr } from './expr'

const ID_RE = /^[a-z][A-Za-z0-9_]*$/

type T = { k: 'bool' } | { k: 'int' } | { k: 'enum'; values: string[] } | { k: 'str'; values: string[] }

interface ExprCtx {
  /** Where the expression sits, for messages. */
  where: string
  cards: string[]
  /** When set, every var read must be readable by this actor. */
  reader?: string
  /** Fields of the message being received, when `field` is allowed. */
  fields?: { name: string; type: Type }[]
  allowVars: boolean
  allowNow: boolean
}

export function validate(model: Model): Diagnostic[] {
  const out: Diagnostic[] = []
  const err = (code: string, cards: string[], message: string) => out.push({ severity: 'error', code, cards, message })
  const warn = (code: string, cards: string[], message: string) => out.push({ severity: 'warning', code, cards, message })

  const arr = <X>(x: X[] | undefined): X[] => (Array.isArray(x) ? x : [])
  const params = arr(model.params)
  const actors = arr(model.actors)
  const vars = arr(model.vars)
  const messages = arr(model.messages)
  const timers = arr(model.timers)
  const transitions = arr(model.transitions)
  const decisions = arr(model.decisions)
  const requirements = arr(model.requirements)
  const faults = model.faults ?? { budget: 0, lose: [], duplicate: [], crash: [], pause: [] }

  const isSafe = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n)

  // --- shape: lists the rest of the engine relies on -----------------------------------------
  const lists = ['params', 'actors', 'vars', 'messages', 'timers', 'transitions', 'decisions', 'requirements'] as const
  for (const l of lists) if (!Array.isArray((model as unknown as Record<string, unknown>)[l])) err('MISSING_LIST', [], `The model has no "${l}" list.`)
  const fm = model.faults as unknown
  if (!fm || typeof fm !== 'object') err('FAULTS_MISSING', [], 'The model has no fault model.')
  else for (const l of ['lose', 'duplicate', 'crash', 'pause'] as const) if (!Array.isArray((fm as Record<string, unknown>)[l])) err('FAULTS_MISSING', [], `The fault model has no "${l}" list.`)
  if (Array.isArray(model.requirements) && model.requirements.length === 0) err('NO_REQUIREMENTS', [], 'The model states no requirement, so there is nothing to check.')
  if (out.length) return out

  if (model.schema !== MODEL_SCHEMA) err('SCHEMA', [], `Schema "${String(model.schema)}" is not "${MODEL_SCHEMA}".`)

  // --- ids -------------------------------------------------------------------------------
  const seen = new Set<string>()
  const allCards = [...params, ...actors, ...vars, ...messages, ...timers, ...transitions, ...decisions, ...requirements]
  for (const c of allCards) {
    if (typeof c.id !== 'string' || !ID_RE.test(c.id)) err('MALFORMED_ID', [String(c.id)], `Id "${String(c.id)}" is not of the form ^[a-z][A-Za-z0-9_]*$.`)
    else if (seen.has(c.id)) err('DUPLICATE_ID', [c.id], `Id "${c.id}" is used more than once.`)
    seen.add(c.id)
    if (c.status !== 'draft' && c.status !== 'confirmed') err('BAD_STATUS', [String(c.id)], `Card "${String(c.id)}" has status "${String(c.status)}"; it must be "draft" or "confirmed".`)
  }

  // --- sizes -----------------------------------------------------------------------------
  const size = (name: string, n: number, max: number) => {
    if (n > max) err('SIZE_LIMIT', [], `More than ${max} ${name} (${n}).`)
  }
  size('actors', actors.length, 4)
  size('vars', vars.length, 24)
  size('message types', messages.length, 8)
  size('timers', timers.length, 6)
  size('transitions', transitions.length, 40)
  size('decisions', decisions.length, 4)
  size('requirements', requirements.length, 8)
  if (!isSafe(model.horizon) || model.horizon < 1 || model.horizon > 12) err('HORIZON_RANGE', [], `Horizon ${String(model.horizon)} is outside 1..12.`)

  const actorIds = new Set(actors.map((a) => a.id))
  const varById = new Map(vars.map((v) => [v.id, v]))
  const msgById = new Map(messages.map((m) => [m.id, m]))
  const timerById = new Map(timers.map((t) => [t.id, t]))
  const transById = new Map(transitions.map((t) => [t.id, t]))
  const paramById = new Map(params.map((p) => [p.id, p]))

  const readable = (actor: string, v: string): boolean => {
    const d = varById.get(v)
    return !!d && (d.scope === actor || arr(d.readers).includes(actor))
  }
  const writable = (actor: string, v: string): boolean => {
    const d = varById.get(v)
    return !!d && (d.scope === actor || arr(d.writers).includes(actor))
  }

  // --- types -----------------------------------------------------------------------------
  const checkType = (t: Type, cards: string[], where: string): boolean => {
    if (!t || typeof t !== 'object') {
      err('TYPE_ERROR', cards, `${where}: missing type.`)
      return false
    }
    if (t.kind === 'bool') return true
    if (t.kind === 'int') {
      if (!isSafe(t.min) || !isSafe(t.max)) {
        err('NOT_SAFE_INTEGER', cards, `${where}: int bounds must be safe integers.`)
        return false
      }
      if (t.min > t.max) {
        err('INT_RANGE', cards, `${where}: min ${t.min} is greater than max ${t.max}.`)
        return false
      }
      if (t.max - t.min > 16) {
        err('INT_RANGE', cards, `${where}: range ${t.min}..${t.max} spans more than 16.`)
        return false
      }
      return true
    }
    if (t.kind === 'enum') {
      const vs = arr(t.values)
      if (vs.length < 2 || vs.length > 8) {
        err('ENUM_SIZE', cards, `${where}: an enum needs 2..8 members.`)
        return false
      }
      if (new Set(vs).size !== vs.length) {
        err('ENUM_REPEAT', cards, `${where}: an enum member is repeated.`)
        return false
      }
      if (vs.some((x) => typeof x !== 'string')) {
        err('TYPE_ERROR', cards, `${where}: enum members must be strings.`)
        return false
      }
      return true
    }
    err('TYPE_ERROR', cards, `${where}: unknown type kind.`)
    return false
  }
  const toT = (t: Type): T => (t.kind === 'enum' ? { k: 'enum', values: t.values } : { k: t.kind })
  const inType = (t: Type, v: Value): boolean => {
    if (t.kind === 'bool') return typeof v === 'boolean'
    if (t.kind === 'int') return isSafe(v) && v >= t.min && v <= t.max
    return typeof v === 'string' && t.values.includes(v)
  }

  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
  const compatible = (a: T, b: T): boolean => {
    if (a.k === 'bool' || a.k === 'int') return b.k === a.k
    if (b.k === 'bool' || b.k === 'int') return false
    if (a.k === 'enum' && b.k === 'enum') return sameSet(a.values, b.values)
    if (a.k === 'enum') return b.values.every((x) => a.values.includes(x))
    if (b.k === 'enum') return a.values.every((x) => b.values.includes(x))
    return true
  }
  const join = (a: T, b: T): T => {
    if (a.k === 'enum') return a
    if (b.k === 'enum') return b
    if (a.k === 'str' && b.k === 'str') return { k: 'str', values: [...new Set([...a.values, ...b.values])] }
    return a
  }
  const assignable = (target: Type, t: T): boolean => compatible(toT(target), t)

  /** Infers the type of `e`, reporting errors. Returns null when the expression is ill-typed. */
  const infer = (e: Expr, c: ExprCtx): T | null => {
    const bad = (msg: string): null => {
      err('TYPE_ERROR', c.cards, `${c.where}: ${msg}`)
      return null
    }
    if (!e || typeof e !== 'object') return bad('malformed expression.')
    if ('lit' in e) {
      const v = e.lit
      if (typeof v === 'boolean') return { k: 'bool' }
      if (typeof v === 'number') {
        if (!isSafe(v)) {
          err('NOT_SAFE_INTEGER', c.cards, `${c.where}: ${v} is not a safe integer.`)
          return null
        }
        return { k: 'int' }
      }
      if (typeof v === 'string') return { k: 'str', values: [v] }
      return bad('malformed literal.')
    }
    if ('var' in e) {
      if (!c.allowVars) return bad(`variable "${e.var}" may not be read here.`)
      const d = varById.get(e.var)
      if (!d) {
        err('UNKNOWN_REF', c.cards, `${c.where}: unknown variable "${e.var}".`)
        return null
      }
      if (c.reader !== undefined && !readable(c.reader, e.var)) {
        err('READ_ACCESS', [...c.cards, e.var], `${c.where}: actor "${c.reader}" may not read "${e.var}".`)
        return null
      }
      return d.type ? toT(d.type) : null
    }
    if ('param' in e) {
      if (!paramById.has(e.param)) {
        err('UNKNOWN_REF', c.cards, `${c.where}: unknown param "${e.param}".`)
        return null
      }
      return { k: 'int' }
    }
    if ('field' in e) {
      if (!c.fields) {
        err('FIELD_OUTSIDE_RECEIVE', c.cards, `${c.where}: "field" is allowed only in a receive transition.`)
        return null
      }
      const f = c.fields.find((x) => x.name === e.field)
      if (!f) {
        err('UNKNOWN_FIELD', c.cards, `${c.where}: the message has no field "${e.field}".`)
        return null
      }
      return f.type ? toT(f.type) : null
    }
    if ('now' in e) {
      if (!c.allowNow) return bad('the clock may not be read here.')
      return { k: 'int' }
    }
    const args = (e as { args?: Expr[] }).args
    if (!Array.isArray(args)) return bad('malformed expression.')
    const want = (n: number) => (args.length !== n ? bad(`"${e.op}" takes ${n} argument(s).`) : true)
    switch (e.op) {
      case 'not': {
        if (want(1) === null) return null
        const a = infer(args[0]!, c)
        if (a && a.k !== 'bool') return bad('"not" needs a bool.')
        return a ? { k: 'bool' } : null
      }
      case 'and':
      case 'or': {
        if (args.length < 1) return bad(`"${e.op}" needs at least one argument.`)
        let ok = true
        for (const x of args) {
          const t = infer(x, c)
          if (!t) ok = false
          else if (t.k !== 'bool') {
            bad(`"${e.op}" needs bools.`)
            ok = false
          }
        }
        return ok ? { k: 'bool' } : null
      }
      case 'eq':
      case 'ne': {
        if (want(2) === null) return null
        const a = infer(args[0]!, c)
        const b = infer(args[1]!, c)
        if (!a || !b) return null
        if (!compatible(a, b)) return bad(`"${e.op}" compares values of different types.`)
        return { k: 'bool' }
      }
      case 'lt':
      case 'le':
      case 'gt':
      case 'ge':
      case 'add':
      case 'sub':
      case 'min':
      case 'max': {
        if (want(2) === null) return null
        const a = infer(args[0]!, c)
        const b = infer(args[1]!, c)
        if (!a || !b) return null
        if (a.k !== 'int' || b.k !== 'int') return bad(`"${e.op}" needs ints.`)
        return ['lt', 'le', 'gt', 'ge'].includes(e.op) ? { k: 'bool' } : { k: 'int' }
      }
      case 'ite': {
        if (want(3) === null) return null
        const a = infer(args[0]!, c)
        const b = infer(args[1]!, c)
        const d = infer(args[2]!, c)
        if (!a || !b || !d) return null
        if (a.k !== 'bool') return bad('"ite" needs a bool condition.')
        if (!compatible(b, d)) return bad('"ite" branches have different types.')
        return join(b, d)
      }
      default:
        return bad(`unknown operator "${String((e as { op?: unknown }).op)}".`)
    }
  }
  const expectBool = (e: Expr, c: ExprCtx) => {
    const t = infer(e, c)
    if (t && t.k !== 'bool') err('TYPE_ERROR', c.cards, `${c.where}: must be a bool.`)
  }
  const expectInt = (e: Expr, c: ExprCtx): boolean => {
    const t = infer(e, c)
    if (t && t.k !== 'int') err('TYPE_ERROR', c.cards, `${c.where}: must be an int.`)
    return !!t && t.k === 'int'
  }

  // --- params ----------------------------------------------------------------------------
  const paramVals: Record<string, number> = {}
  for (const p of params) {
    if (!isSafe(p.value)) err('NOT_SAFE_INTEGER', [p.id], `Param "${p.id}" value is not a safe integer.`)
    else paramVals[p.id] = p.value
    if (p.domain !== undefined) {
      if (!Array.isArray(p.domain) || p.domain.length === 0) err('EMPTY_DOMAIN', [p.id], `Param "${p.id}" has an empty domain.`)
      else if (p.domain.some((d) => !isSafe(d))) err('NOT_SAFE_INTEGER', [p.id], `Param "${p.id}" domain holds a value that is not a safe integer.`)
    }
  }

  // --- vars ------------------------------------------------------------------------------
  for (const v of vars) {
    if (v.scope !== 'shared' && !actorIds.has(v.scope)) err('UNKNOWN_REF', [v.id], `Var "${v.id}" has unknown scope "${v.scope}".`)
    for (const r of [...arr(v.readers), ...arr(v.writers)]) if (!actorIds.has(r)) err('UNKNOWN_REF', [v.id], `Var "${v.id}" names unknown actor "${r}".`)
    if (checkType(v.type, [v.id], `Var "${v.id}"`) && !inType(v.type, v.init)) err('INIT_OUT_OF_RANGE', [v.id], `Var "${v.id}" init is outside its type.`)
    if (typeof v.durable !== 'boolean') err('TYPE_ERROR', [v.id], `Var "${v.id}" needs a boolean "durable".`)
  }

  // --- messages --------------------------------------------------------------------------
  for (const m of messages) {
    if (!actorIds.has(m.from)) err('UNKNOWN_REF', [m.id], `Message "${m.id}" is from unknown actor "${m.from}".`)
    if (!actorIds.has(m.to)) err('UNKNOWN_REF', [m.id], `Message "${m.id}" is to unknown actor "${m.to}".`)
    const names = new Set<string>()
    for (const f of arr(m.fields)) {
      if (names.has(f.name)) err('DUPLICATE_FIELD', [m.id], `Message "${m.id}" repeats field "${f.name}".`)
      names.add(f.name)
      checkType(f.type, [m.id], `Message "${m.id}" field "${f.name}"`)
    }
    const c: ExprCtx = { where: `Message "${m.id}" maxDelay`, cards: [m.id], allowVars: false, allowNow: false }
    if (expectInt(m.maxDelay, c)) {
      try {
        const d = evalExpr(m.maxDelay, { vals: {}, params: paramVals, now: 0 }) as number
        if (d < 0 || d > 4) err('MAX_DELAY_RANGE', [m.id], `Message "${m.id}" maxDelay ${d} is outside 0..4.`)
      } catch {
        err('MAX_DELAY_RANGE', [m.id], `Message "${m.id}" maxDelay cannot be evaluated.`)
      }
    }
  }

  // --- timers ----------------------------------------------------------------------------
  for (const t of timers) if (!actorIds.has(t.actor)) err('UNKNOWN_REF', [t.id], `Timer "${t.id}" belongs to unknown actor "${t.actor}".`)

  // --- transitions -----------------------------------------------------------------------
  for (const t of transitions) {
    const cards = [t.id]
    if (!actorIds.has(t.actor)) err('UNKNOWN_REF', cards, `Transition "${t.id}" belongs to unknown actor "${t.actor}".`)
    let fields: { name: string; type: Type }[] | undefined
    const trig = t.trigger
    if (!trig || typeof trig !== 'object') err('TYPE_ERROR', cards, `Transition "${t.id}" has no trigger.`)
    else if (trig.on === 'receive') {
      const m = msgById.get(trig.message)
      if (!m) err('UNKNOWN_REF', cards, `Transition "${t.id}" receives unknown message "${trig.message}".`)
      else {
        fields = arr(m.fields)
        if (m.to !== t.actor) err('RECEIVE_NOT_RECIPIENT', cards, `Transition "${t.id}" receives "${m.id}", which is addressed to "${m.to}".`)
      }
    } else if (trig.on === 'timeout') {
      const k = timerById.get(trig.timer)
      if (!k) err('UNKNOWN_REF', cards, `Transition "${t.id}" waits on unknown timer "${trig.timer}".`)
      else if (k.actor !== t.actor) err('TIMER_OWNER', cards, `Transition "${t.id}" waits on timer "${k.id}" of another actor.`)
    } else if (!['internal', 'env', 'restart'].includes(trig.on)) err('TYPE_ERROR', cards, `Transition "${t.id}" has an unknown trigger.`)

    const c: ExprCtx = { where: `Transition "${t.id}"`, cards, reader: t.actor, fields, allowVars: true, allowNow: true }
    expectBool(t.guard, { ...c, where: `Transition "${t.id}" guard` })
    const setVars = new Set<string>()
    for (const eff of arr(t.effects)) {
      if ('set' in eff) {
        const d = varById.get(eff.set)
        if (!d) {
          err('UNKNOWN_REF', cards, `Transition "${t.id}" sets unknown variable "${eff.set}".`)
          continue
        }
        if (setVars.has(eff.set)) err('DOUBLE_SET', [t.id, eff.set], `Transition "${t.id}" sets "${eff.set}" twice.`)
        setVars.add(eff.set)
        if (!writable(t.actor, eff.set)) err('WRITE_ACCESS', [t.id, eff.set], `Actor "${t.actor}" may not write "${eff.set}".`)
        const ty = infer(eff.to, { ...c, where: `Transition "${t.id}" set ${eff.set}` })
        if (ty && d.type && !assignable(d.type, ty)) err('TYPE_ERROR', [t.id, eff.set], `Transition "${t.id}" assigns a value of the wrong type to "${eff.set}".`)
      } else if ('send' in eff) {
        const m = msgById.get(eff.send)
        if (!m) {
          err('UNKNOWN_REF', cards, `Transition "${t.id}" sends unknown message "${eff.send}".`)
          continue
        }
        if (m.from !== t.actor) err('SEND_FROM', [t.id, m.id], `Transition "${t.id}" sends "${m.id}", which is from "${m.from}".`)
        const given = eff.fields ?? {}
        const declared = arr(m.fields)
        for (const f of declared) {
          const ex = Object.hasOwn(given, f.name) ? given[f.name] : undefined
          if (ex === undefined) {
            err('SEND_FIELDS', [t.id, m.id], `Transition "${t.id}" sends "${m.id}" without field "${f.name}".`)
            continue
          }
          const ty = infer(ex, { ...c, where: `Transition "${t.id}" send ${m.id}.${f.name}` })
          if (ty && f.type && !assignable(f.type, ty)) err('TYPE_ERROR', [t.id, m.id], `Transition "${t.id}" sends a value of the wrong type in "${m.id}.${f.name}".`)
        }
        for (const k of Object.keys(given)) if (!declared.some((f) => f.name === k)) err('SEND_FIELDS', [t.id, m.id], `Transition "${t.id}" sends "${m.id}" with extra field "${k}".`)
      } else if ('startTimer' in eff) {
        const k = timerById.get(eff.startTimer)
        if (!k) err('UNKNOWN_REF', cards, `Transition "${t.id}" starts unknown timer "${eff.startTimer}".`)
        else if (k.actor !== t.actor) err('TIMER_OWNER', [t.id, k.id], `Transition "${t.id}" starts timer "${k.id}" of another actor.`)
        expectInt(eff.after, { ...c, where: `Transition "${t.id}" startTimer ${eff.startTimer}` })
      } else if ('cancelTimer' in eff) {
        const k = timerById.get(eff.cancelTimer)
        if (!k) err('UNKNOWN_REF', cards, `Transition "${t.id}" cancels unknown timer "${eff.cancelTimer}".`)
        else if (k.actor !== t.actor) err('TIMER_OWNER', [t.id, k.id], `Transition "${t.id}" cancels timer "${k.id}" of another actor.`)
      } else err('TYPE_ERROR', cards, `Transition "${t.id}" has a malformed effect.`)
    }
  }

  // --- decisions -------------------------------------------------------------------------
  const inDecision = new Map<string, string>()
  for (const d of decisions) {
    const cards = [d.id]
    if (!actorIds.has(d.actor)) err('UNKNOWN_REF', cards, `Decision "${d.id}" belongs to unknown actor "${d.actor}".`)
    const opts = arr(d.options)
    if (opts.length < 2) err('DECISION_OPTIONS', cards, `Decision "${d.id}" needs at least 2 options.`)
    if (new Set(opts).size !== opts.length) err('DECISION_OPTIONS', cards, `Decision "${d.id}" lists an option twice.`)
    const ts = opts.map((o) => transById.get(o))
    opts.forEach((o, i) => {
      if (!ts[i]) err('UNKNOWN_REF', cards, `Decision "${d.id}" names unknown transition "${o}".`)
      const other = inDecision.get(o)
      if (other !== undefined && other !== d.id) err('DECISION_SHARED', [d.id, o], `Transition "${o}" is in two decisions.`)
      inDecision.set(o, d.id)
    })
    const known = ts.filter((t): t is NonNullable<typeof t> => !!t)
    const trigKey = (t: (typeof known)[number]) => JSON.stringify(t.trigger)
    if (known.some((t) => t.actor !== d.actor) || known.some((t) => trigKey(t) !== trigKey(known[0]!)))
      err('DECISION_MIXED', cards, `Decision "${d.id}" has options with different actors or triggers.`)
    if (d.policy) {
      const p = d.policy
      const choices = p.kind === 'rules' ? arr(p.rules).map((r) => r.choose) : p.kind === 'table' ? arr(p.entries).map((e) => e.choose) : null
      if (!choices) err('POLICY_OPTION', cards, `Decision "${d.id}" has a malformed policy.`)
      else for (const ch of choices) if (!opts.includes(ch)) err('POLICY_OPTION', cards, `Decision "${d.id}" policy chooses "${ch}", which is not an option.`)
      if (p.kind === 'rules') {
        const first = known[0]
        const fields = first && first.trigger.on === 'receive' ? arr(msgById.get(first.trigger.message)?.fields) : undefined
        for (const r of arr(p.rules)) expectBool(r.when, { where: `Decision "${d.id}" rule`, cards, reader: d.actor, fields, allowVars: true, allowNow: false })
      }
    }
  }

  // --- faults ----------------------------------------------------------------------------
  if (!isSafe(faults.budget) || faults.budget < 0 || faults.budget > 2) err('BUDGET_RANGE', [], `Fault budget ${String(faults.budget)} is outside 0..2.`)
  for (const m of [...arr(faults.lose), ...arr(faults.duplicate)]) if (!msgById.has(m)) err('UNKNOWN_REF', [], `Fault model names unknown message "${m}".`)
  for (const a of arr(faults.crash)) if (!actorIds.has(a)) err('UNKNOWN_REF', [], `Fault model names unknown actor "${a}".`)
  const paused = new Set<string>()
  for (const p of arr(faults.pause)) {
    if (paused.has(p.actor)) err('BAD_PAUSE', [], `Two pause entries for "${p.actor}".`)
    paused.add(p.actor)
    if (!actorIds.has(p.actor)) err('BAD_PAUSE', [], `Pause entry for unknown actor "${p.actor}".`)
    if (!isSafe(p.maxTicks) || p.maxTicks < 1 || p.maxTicks > 4) err('BAD_PAUSE', [], `Pause entry for "${p.actor}" has maxTicks outside 1..4.`)
  }

  // --- requirements ----------------------------------------------------------------------
  for (const r of requirements) {
    expectBool(r.predicate, { where: `Requirement "${r.id}"`, cards: [r.id], allowVars: true, allowNow: true })
    const by = (r as { by?: number }).by
    if (r.kind === 'safety') {
      if (by !== undefined) err('SAFETY_BY', [r.id], `Safety requirement "${r.id}" may not have "by".`)
    } else if (r.kind === 'completion') {
      if (by !== undefined) {
        if (!isSafe(by)) err('NOT_SAFE_INTEGER', [r.id], `Requirement "${r.id}" "by" is not a safe integer.`)
        else if (by > model.horizon) err('BY_AFTER_HORIZON', [r.id], `Requirement "${r.id}" "by" ${by} is after the horizon.`)
        else if (by < 0) err('BY_RANGE', [r.id], `Requirement "${r.id}" "by" ${by} is before clock 0.`)
      }
    } else {
      const id = (r as { id: string }).id
      err('TYPE_ERROR', [id], `Requirement "${id}" has an unknown kind.`)
    }
  }

  if (out.some((d) => d.severity === 'error')) return out

  // --- warnings (static) -------------------------------------------------------------------
  const sent = new Set<string>()
  const started = new Set<string>()
  const read = new Set<string>()
  const collect = (e: Expr | undefined) => {
    if (!e || typeof e !== 'object') return
    if ('var' in e) read.add(e.var)
    if ('args' in e) for (const a of e.args as Expr[]) collect(a)
  }
  for (const t of transitions) {
    collect(t.guard)
    for (const eff of t.effects) {
      if ('send' in eff) {
        sent.add(eff.send)
        for (const x of Object.values(eff.fields ?? {})) collect(x)
      }
      if ('set' in eff) collect(eff.to)
      if ('startTimer' in eff) {
        started.add(eff.startTimer)
        collect(eff.after)
      }
    }
  }
  for (const r of requirements) collect(r.predicate)
  for (const d of decisions) if (d.policy?.kind === 'rules') for (const r of d.policy.rules) collect(r.when)
  const crashable = new Set(faults.crash)
  for (const t of transitions) {
    const tr = t.trigger
    const dead =
      ('lit' in t.guard && t.guard.lit === false) ||
      (tr.on === 'receive' && !sent.has(tr.message)) ||
      (tr.on === 'timeout' && !started.has(tr.timer)) ||
      (tr.on === 'restart' && !crashable.has(t.actor))
    if (dead) warn('UNREACHABLE_TRANSITION', [t.id], `Transition "${t.label}" can never fire.`)
  }
  for (const m of messages) if (!sent.has(m.id)) warn('MESSAGE_NEVER_SENT', [m.id], `No transition sends "${m.label}".`)
  for (const v of vars) if (!read.has(v.id)) warn('VAR_NEVER_READ', [v.id], `Nothing reads "${v.label}".`)
  return out
}
