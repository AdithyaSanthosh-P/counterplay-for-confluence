import type { Card, Expr, Model, Transition, Trigger, Var } from '../src/contract'

const card = (id: string): Card => ({ id, label: id, status: 'confirmed' })
const empty = (id: string): Expr => ({ op: 'eq', args: [{ var: id }, { lit: -1 }] })
const slot = (id: string, scope: string, durable: boolean): Var => ({
  ...card(id), scope, init: -1, type: { kind: 'int', min: -1, max: 1 }, readers: [], writers: [], durable,
})

// Mulberry32. All random state belongs to the call, including across retries
// of the same seed in one process.
export function random(seed: number) {
  let state = seed >>> 0
  return (count: number) => {
    state = (state + 0x6d2b79f5) >>> 0
    let n = Math.imul(state ^ (state >>> 15), state | 1)
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61)
    return Math.floor(((n ^ (n >>> 14)) >>> 0) / 4294967296 * count)
  }
}

export function generate(seed: number, count: number): Model[] {
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Expected an integer seed and a nonnegative integer count')
  }
  const draw = random(seed)
  const pick = <T>(xs: readonly T[]) => xs[draw(xs.length)]!
  return Array.from({ length: count }, (_, index) => {
    const id = `sample-${seed}-${index + 1}`
    const horizon = 1 + draw(4)
    const relay = !!draw(2)
    const decide = index % 2 === 0
    const actors = relay ? ['source', 'relay', 'sink'] : ['source', 'sink']
    const channels = relay ? ['request', 'forwarded'] : ['request']
    const via = pick(['receive', 'internal', 'timeout'] as const)
    const receive: Trigger = { on: 'receive', message: channels.at(-1)! }
    const trigger: Trigger = via === 'receive' ? receive :
      via === 'timeout' ? { on: 'timeout', timer: 'alarm' } : { on: 'internal' }
    const target = slot('target', 'source', true)
    const answer = slot('answer', 'sink', !!draw(2))
    const vars = [target, answer]
    if (draw(3) === 0) target.readers.push('sink')
    const transitions: Transition[] = []

    // A one-shot source may have two possible inputs. Some payloads hide
    // which input it chose. Others reveal it only in the receiver's history.
    const first = draw(2)
    const hidden = draw(4) === 0
    const env = draw(5) === 0
    for (const bit of draw(2) ? [first] : [first, 1 - first]) {
      transitions.push({
        ...card(`send${bit}`), actor: 'source', trigger: { on: env ? 'env' : 'internal' }, guard: empty('target'),
        effects: [{ set: 'target', to: { lit: bit } }, { send: 'request', fields: { bit: { lit: hidden ? first : bit } } }],
      })
    }
    if (relay) transitions.push({
      ...card('forward'), actor: 'relay', trigger: { on: 'receive', message: 'request' }, guard: { lit: true },
      effects: [{ send: 'forwarded', fields: { bit: { field: 'bit' } } }],
    })

    if (via !== 'receive') {
      vars.push(slot('inbox', 'sink', !!draw(2)))
      transitions.push({
        ...card('accept'), actor: 'sink', trigger: receive, guard: { op: 'and', args: [empty('inbox'), empty('answer')] },
        effects: [
          { set: 'inbox', to: decide && draw(2) ? { lit: 0 } : { field: 'bit' } },
          ...(via === 'timeout' ? [{ startTimer: 'alarm', after: { lit: draw(2) } }] : []),
        ],
      })
    }

    const ready: Expr = via === 'receive' ? empty('answer') :
      { op: 'and', args: [empty('answer'), { op: 'not', args: [empty('inbox')] }] }
    const commit = (name: string, to: Expr): Transition => ({
      ...card(name), actor: 'sink', trigger, guard: ready, effects: [{ set: 'answer', to }],
    })
    if (decide) {
      transitions.push(commit('writeZero', { lit: 0 }), commit('writeOne', { lit: 1 }))
    } else {
      const input: Expr = via === 'receive' ? { field: 'bit' } : { var: 'inbox' }
      const write = commit('copy', target.readers.length ? { var: 'target' } : input)
      if (via === 'receive' && draw(2)) {
        // Non-idempotent writes expose duplicate deliveries to safety.
        vars.push({ ...slot('writes', 'sink', true), init: 0, type: { kind: 'int', min: 0, max: 3 } })
        write.guard = { lit: true }
        write.effects.push({ set: 'writes', to: { op: 'add', args: [{ var: 'writes' }, { lit: 1 }] } })
      }
      transitions.push(write)
    }

    const faults: Model['faults'] = { budget: draw(2), lose: [], duplicate: [], crash: [], pause: [] }
    const kinds = ['lose', 'duplicate', 'crash', 'pause'] as const
    const crashable = decide ? actors.slice(0, -1) : actors
    for (const kind of new Set([pick(kinds), pick(kinds)])) {
      if (kind === 'crash') faults.crash.push(pick(crashable))
      else if (kind === 'pause') faults.pause.push({ actor: pick(actors), maxTicks: decide ? 1 : 1 + draw(3) })
      else faults[kind].push(pick(channels))
    }
    const model: Model = {
      schema: 'counterplay.model/1', id, title: `Deliver a bit (${id})`, horizon,
      params: [{ ...card('delay'), value: draw(3), domain: [0, 1, 2] }],
      actors: actors.map(card), vars,
      messages: channels.map((name, i) => ({
        ...card(name), from: actors[i]!, to: actors[i + 1]!,
        fields: [{ name: 'bit', type: { kind: 'int', min: 0, max: 1 } }],
        maxDelay: i ? { lit: draw(2) } : { param: 'delay' },
      })),
      timers: via === 'timeout' ? [{ ...card('alarm'), actor: 'sink' }] : [],
      transitions, faults,
      decisions: decide ? [{ ...card('choose'), actor: 'sink',
        options: draw(2) ? ['writeZero', 'writeOne'] : ['writeOne', 'writeZero'] }] : [],
      requirements: [
        { ...card('accurate'), kind: 'safety', predicate: { op: 'or', args: [
          empty('answer'), { op: 'eq', args: [{ var: 'answer' }, { var: 'target' }] },
        ] } },
        { ...card('complete'), kind: 'completion', predicate: { op: 'not', args: [empty('answer')] },
          ...(draw(4) === 0 && { by: draw(horizon) }) },
      ],
    }
    if (vars.some(v => v.id === 'writes')) model.requirements.push({
      ...card('once'), kind: 'safety', predicate: { op: 'le', args: [{ var: 'writes' }, { lit: 1 }] },
    })
    return model
  })
}
