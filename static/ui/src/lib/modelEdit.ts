/** Pure edits of a model. Every edit returns a new model; none of them validates (the engine and `validateModel` do). */
import type { Card, Decision, Expr, Model, Policy, ProposedCard, Requirement, SourceRef, Transition, Var } from '@contract'
import { resolveQuote } from '@shared/anchor'

export type CardKind = 'param' | 'actor' | 'var' | 'message' | 'timer' | 'transition' | 'decision' | 'requirement'

export const KINDS: { kind: CardKind; group: string; one: string }[] = [
  { kind: 'actor', group: 'Actors', one: 'actor' },
  { kind: 'var', group: 'State', one: 'piece of state' },
  { kind: 'message', group: 'Messages', one: 'message' },
  { kind: 'timer', group: 'Timers', one: 'timer' },
  { kind: 'transition', group: 'Rules', one: 'rule' },
  { kind: 'decision', group: 'Decisions', one: 'decision' },
  { kind: 'param', group: 'Constants', one: 'constant' },
  { kind: 'requirement', group: 'Requirements', one: 'requirement' },
]

const LISTS = {
  param: 'params',
  actor: 'actors',
  var: 'vars',
  message: 'messages',
  timer: 'timers',
  transition: 'transitions',
  decision: 'decisions',
  requirement: 'requirements',
} as const

export const cardsOf = (m: Model, kind: CardKind): Card[] => m[LISTS[kind]] as Card[]

export function findCard(m: Model, id: string): { kind: CardKind; card: Card } | undefined {
  for (const kind of Object.keys(LISTS) as CardKind[]) {
    const card = cardsOf(m, kind).find((c) => c.id === id)
    if (card) return { kind, card }
  }
}

const clone = <T,>(x: T): T => structuredClone(x)

/** Changes a card. The card goes back to draft, because the author has not confirmed the new reading. */
export function editCard(m: Model, id: string, change: (card: any) => void, keepStatus = false): Model {
  const out = clone(m)
  const hit = findCard(out, id)
  if (!hit) return m
  change(hit.card)
  if (!keepStatus) hit.card.status = 'draft'
  return out
}

export const confirmCard = (m: Model, id: string): Model => editCard(m, id, (c) => (c.status = 'confirmed'), true)

export function setMember(m: Model, varId: string, role: 'readers' | 'writers', actorId: string, on: boolean): Model {
  return editCard(m, varId, (v: Var) => {
    const has = v[role].includes(actorId)
    if (on && !has) v[role].push(actorId)
    if (!on && has) v[role] = v[role].filter((a) => a !== actorId)
  })
}

export function nextId(m: Model, base: string): string {
  const taken = new Set((Object.keys(LISTS) as CardKind[]).flatMap((k) => cardsOf(m, k).map((c) => c.id)))
  for (let i = 1; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`
}

const BASE: Record<CardKind, string> = { param: 'const', actor: 'actor', var: 'state', message: 'message', timer: 'timer', transition: 'rule', decision: 'decision', requirement: 'requirement' }

/** A new draft card with valid defaults. Anything the author still has to decide is left for validation to point at. */
export function addCard(m: Model, kind: CardKind): { model: Model; id: string } {
  const out = clone(m)
  const id = nextId(out, BASE[kind])
  const first = out.actors[0]?.id ?? ''
  const second = out.actors[1]?.id ?? first
  const label = `New ${KINDS.find((k) => k.kind === kind)!.one}`
  const base = { id, label, status: 'draft' as const }
  switch (kind) {
    case 'param':
      out.params.push({ ...base, value: 1 })
      break
    case 'actor':
      out.actors.push(base)
      break
    case 'var':
      out.vars.push({ ...base, scope: first, type: { kind: 'int', min: 0, max: 2 }, init: 0, readers: [], writers: [], durable: true })
      break
    case 'message':
      out.messages.push({ ...base, from: first, to: second, fields: [], maxDelay: { lit: 1 } })
      break
    case 'timer':
      out.timers.push({ ...base, actor: first })
      break
    case 'transition':
      out.transitions.push({ ...base, actor: first, trigger: { on: 'internal' }, guard: { lit: true }, effects: [] } satisfies Transition)
      break
    case 'decision':
      out.decisions.push({ ...base, actor: first, options: [] } satisfies Decision)
      break
    case 'requirement':
      out.requirements.push({ ...base, kind: 'safety', predicate: { lit: true } } as Requirement)
      break
  }
  return { model: out, id }
}

/** Removes a card and the places that only list it. Anything else that used it is left for validation to flag. */
export function removeCard(m: Model, id: string): Model {
  const out = clone(m)
  const hit = findCard(out, id)
  if (!hit) return m
  const list = cardsOf(out, hit.kind)
  list.splice(list.findIndex((c) => c.id === id), 1)
  const drop = (xs: string[]) => xs.filter((x) => x !== id)
  out.faults.lose = drop(out.faults.lose)
  out.faults.duplicate = drop(out.faults.duplicate)
  out.faults.crash = drop(out.faults.crash)
  out.faults.pause = out.faults.pause.filter((p) => p.actor !== id)
  for (const v of out.vars) {
    v.readers = drop(v.readers)
    v.writers = drop(v.writers)
  }
  for (const d of out.decisions) d.options = drop(d.options)
  return out
}

/** The content of a model without the words that do not change what it means; used to recognise a design the fixtures know. */
export function semanticKey(m: Model, opts: { policies?: boolean } = {}): string {
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip)
    if (x && typeof x === 'object') {
      const o: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(x)) if (!['label', 'note', 'status', 'source', 'title'].includes(k) && !(k === 'policy' && opts.policies === false)) o[k] = strip(v)
      return o
    }
    return x
  }
  const { id: _id, ...rest } = m
  return JSON.stringify(strip(rest))
}

export const isDraft = (m: Model): boolean => (Object.keys(LISTS) as CardKind[]).some((k) => cardsOf(m, k).some((c) => c.status === 'draft'))

/** Whether the actor may read a variable (contract section 2: owner, shared, or a listed reader). */
const canRead = (v: Var, actor: string) => v.scope === actor || v.scope === 'shared' || v.readers.includes(actor)

/** One click: the rule's guard gains a comparison the author can then change. The rule goes back to draft. */
export function addCondition(m: Model, transitionId: string): Model {
  return editCard(m, transitionId, (t: Transition) => {
    const v = m.vars.find((x) => canRead(x, t.actor))
    const part: Expr = v ? { op: 'eq', args: [{ var: v.id }, { lit: v.init }] } : { lit: true }
    const g = t.guard
    t.guard = 'op' in g && g.op === 'and' ? { op: 'and', args: [...g.args, part] } : { op: 'and', args: [g, part] }
  })
}

/** The author adopts the policy the solver found. Their click is the confirmation, so the decision stays confirmed. */
export const adoptPolicy = (m: Model, decisionId: string, policy: Policy): Model =>
  editCard(m, decisionId, (d: Decision) => {
    d.policy = structuredClone(policy)
    d.status = 'confirmed'
  }, true)

/** JSON with object keys sorted at every depth, so two equal cards give the same text. */
const stable = (x: unknown): string =>
  Array.isArray(x) ? `[${x.map(stable).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${stable((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x)
const sameCard = (a: Card, b: Card) => stable({ ...a, status: '' }) === stable({ ...b, status: '' })

/** A proposed card is merged once the model holds the same card (status aside). */
export function isMerged(m: Model, pc: ProposedCard): boolean {
  const have = cardsOf(m, pc.kind).find((c) => c.id === pc.card.id)
  return !!have && sameCard(have, pc.card as Card)
}

/**
 * Merges one proposed card (ADR-012) into the model with status 'confirmed'. Returns undefined when the card no
 * longer fits: an addition whose id is taken, or a replacement whose card is gone.
 */
export function applyProposed(m: Model, pc: ProposedCard): Model | undefined {
  const out = clone(m)
  const list = cardsOf(out, pc.kind)
  const at = list.findIndex((c) => c.id === pc.card.id)
  const card = { ...clone(pc.card), status: 'confirmed' as const } as Card
  if (pc.op === 'add') {
    if (at >= 0) return undefined
    list.push(card)
  } else {
    if (at < 0) return undefined
    list[at] = card
  }
  return out
}

/**
 * A stale card's sentence changed on the page (contract section 8): the quotes that no longer resolve on the page text give
 * way to the newly picked sentence; quotes that still resolve stay. It goes back to draft for the author to confirm.
 * (addQuote only appends, and a card leaves the stale set only when every quote resolves, so it could never clear it.)
 */
export const replaceQuote = (m: Model, id: string, ref: SourceRef, pageText: string): Model =>
  editCard(m, id, (c: Card) => {
    const keep = (c.source ?? []).filter((r) => resolveQuote(pageText, r) !== null && !(r.quote === ref.quote && r.occurrence === ref.occurrence))
    c.source = [...keep, ref]
  })

/** The card now also quotes a sentence of the page. It goes back to draft for the author to confirm the reading. */
export const addQuote = (m: Model, id: string, ref: SourceRef): Model =>
  editCard(m, id, (c: Card) => {
    const have = c.source ?? []
    if (!have.some((r) => r.quote === ref.quote && r.occurrence === ref.occurrence)) c.source = [...have, ref]
  })
