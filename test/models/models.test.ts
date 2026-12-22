import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import schema from '../../src/contract/model.schema.json'
import type { Card, Expr, Model } from '../../src/contract'
import { adfToText, resolveQuote } from '../../src/shared/anchor'
import { adfPage } from '../../models/kit'
import { seedDesigns } from '../../models'
import { payment } from '../../models/payment'
import { NEW_KEY, newKeyPattern } from '../../models/newkey'
import { engine } from '../../src/engine'
import { modelFixtures } from '../../fixtures/models/payment'
import { renderModels } from '../../scripts/build-models'
import { expectedFromEngine, readExpected } from '../../scripts/models-verify'

// T-103 groundwork: every seed design validates against the schema and against the reference rules of
// engine-contract section 2 that need no engine, and every card quotes a sentence that occurs exactly once on its page.

const validateSchema = new Ajv2020({ allErrors: true }).compile(schema)
const ID = /^[a-z][A-Za-z0-9_]*$/

const cards = (m: Model): Card[] => [
  ...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements,
]

function varsIn(e: Expr, out: string[] = [], fieldsOut: string[] = []): { vars: string[]; fields: string[] } {
  if ('var' in e) out.push(e.var)
  if ('field' in e) fieldsOut.push(e.field)
  if ('args' in e) for (const a of e.args) varsIn(a, out, fieldsOut)
  return { vars: out, fields: fieldsOut }
}

/** Section 2 rules that are about references and access, checked without an engine. */
function referenceErrors(m: Model): string[] {
  const errors: string[] = []
  const all = cards(m).map((c) => c.id)
  for (const id of all) if (!ID.test(id)) errors.push(`malformed id ${id}`)
  for (const id of new Set(all)) if (all.filter((x) => x === id).length > 1) errors.push(`duplicate id ${id}`)

  const actors = new Set(m.actors.map((a) => a.id))
  const vars = new Map(m.vars.map((x) => [x.id, x]))
  const messages = new Map(m.messages.map((x) => [x.id, x]))
  const timers = new Map(m.timers.map((x) => [x.id, x]))
  const params = new Set(m.params.map((x) => x.id))
  const canRead = (a: string, id: string) => { const x = vars.get(id); return !!x && (x.scope === a || x.readers.includes(a)) }
  const canWrite = (a: string, id: string) => { const x = vars.get(id); return !!x && (x.scope === a || x.writers.includes(a)) }

  for (const x of m.vars) {
    if (x.scope !== 'shared' && !actors.has(x.scope)) errors.push(`${x.id}: unknown scope`)
    for (const a of [...x.readers, ...x.writers]) if (!actors.has(a)) errors.push(`${x.id}: unknown actor ${a}`)
  }
  for (const x of m.messages) if (!actors.has(x.from) || !actors.has(x.to)) errors.push(`${x.id}: unknown actor`)
  for (const x of m.timers) if (!actors.has(x.actor)) errors.push(`${x.id}: unknown actor`)

  for (const t of m.transitions) {
    if (!actors.has(t.actor)) errors.push(`${t.id}: unknown actor`)
    const received = t.trigger.on === 'receive' ? messages.get(t.trigger.message) : undefined
    if (t.trigger.on === 'receive' && received?.to !== t.actor) errors.push(`${t.id}: receives a message not addressed to it`)
    if (t.trigger.on === 'timeout' && timers.get(t.trigger.timer)?.actor !== t.actor) errors.push(`${t.id}: timer of another actor`)
    const exprs: Expr[] = [t.guard]
    const sets: string[] = []
    for (const e of t.effects) {
      if ('set' in e) { sets.push(e.set); exprs.push(e.to); if (!canWrite(t.actor, e.set)) errors.push(`${t.id}: may not write ${e.set}`) }
      if ('send' in e) {
        const msg = messages.get(e.send)
        if (msg?.from !== t.actor) errors.push(`${t.id}: sends ${e.send} it is not the sender of`)
        const given = Object.keys(e.fields ?? {}).sort()
        if (JSON.stringify(given) !== JSON.stringify((msg?.fields ?? []).map((x) => x.name).sort())) errors.push(`${t.id}: wrong fields for ${e.send}`)
        exprs.push(...Object.values(e.fields ?? {}))
      }
      if ('startTimer' in e) { exprs.push(e.after); if (timers.get(e.startTimer)?.actor !== t.actor) errors.push(`${t.id}: timer of another actor`) }
      if ('cancelTimer' in e && timers.get(e.cancelTimer)?.actor !== t.actor) errors.push(`${t.id}: timer of another actor`)
    }
    if (new Set(sets).size !== sets.length) errors.push(`${t.id}: two sets on one variable`)
    for (const e of exprs) {
      const { vars: read, fields } = varsIn(e)
      for (const id of read) if (!canRead(t.actor, id)) errors.push(`${t.id}: may not read ${id}`)
      for (const name of fields) if (!received?.fields.some((x) => x.name === name)) errors.push(`${t.id}: no field ${name}`)
    }
    for (const e of exprs) JSON.stringify(e).replace(/"param":"([^"]+)"/g, (_, id) => { if (!params.has(id)) errors.push(`${t.id}: unknown param ${id}`); return '' })
  }

  const inDecision = m.decisions.flatMap((d) => d.options)
  if (new Set(inDecision).size !== inDecision.length) errors.push('a transition is in two decisions')
  for (const d of m.decisions) {
    const opts = d.options.map((o) => m.transitions.find((t) => t.id === o))
    if (opts.some((t) => !t || t.actor !== d.actor || JSON.stringify(t.trigger) !== JSON.stringify(opts[0]!.trigger))) errors.push(`${d.id}: options differ`)
  }
  for (const r of m.requirements) {
    for (const id of varsIn(r.predicate).vars) if (!vars.has(id)) errors.push(`${r.id}: unknown var ${id}`)
    if (r.kind === 'safety' && 'by' in r) errors.push(`${r.id}: safety with by`)
    if (r.kind === 'completion' && r.by !== undefined && r.by > m.horizon) errors.push(`${r.id}: by after the horizon`)
  }
  const f = m.faults
  for (const id of [...f.lose, ...f.duplicate]) if (!messages.has(id)) errors.push(`faults: unknown message ${id}`)
  for (const id of [...f.crash, ...f.pause.map((x) => x.actor)]) if (!actors.has(id)) errors.push(`faults: unknown actor ${id}`)
  return errors
}

describe('seed designs', () => {
  it('has the five families of research.md section 6', () => {
    expect(seedDesigns.map((d) => d.id)).toEqual(['payment', 'leases', 'outbox', 'cache', 'rollout'])
  })

  for (const design of seedDesigns) {
    describe(design.id, () => {
      const text = adfToText(adfPage(design.page))
      const fixSentences = design.page.sections.find((s) => s.heading === 'Proposed fix')!.paragraphs.flat()

      for (const [which, model] of [['failing', design.failing], ['fixed', design.fixed], ...(design.variants ?? []).map((m) => [m.id, m] as const)] as const) {
        it(`${which}: passes the JSON Schema`, () => {
          expect(validateSchema(model), JSON.stringify(validateSchema.errors)).toBe(true)
        })
        it(`${which}: breaks no reference or access rule of contract section 2`, () => {
          expect(referenceErrors(model)).toEqual([])
        })
        it(`${which}: every card is confirmed and quotes sentences that occur exactly once on the page`, () => {
          for (const c of cards(model)) {
            expect(c.status, c.id).toBe('confirmed')
            expect(c.source?.length, c.id).toBeGreaterThan(0)
            for (const ref of c.source!) {
              expect(resolveQuote(text, ref), `${c.id}: ${ref.quote}`).not.toBeNull()
              expect(resolveQuote(text, { ...ref, occurrence: 1 }), `${c.id} quotes a repeated sentence`).toBeNull()
            }
          }
        })
      }

      it('quotes the proposed fix only in the fixed design, and every sentence of the page in the fixed design or a variant', () => {
        const quoted = (m: Model) => new Set(cards(m).flatMap((c) => c.source!.map((s) => s.quote)))
        for (const s of fixSentences) expect(quoted(design.failing).has(s), s).toBe(false)
        const used = new Set([design.fixed, ...(design.variants ?? [])].flatMap((m) => [...quoted(m)]))
        for (const s of design.page.sections.flatMap((x) => x.paragraphs.flat())) expect(used.has(s), s).toBe(true)
      })
    })
  }
})

describe('generated JSON', () => {
  it('is up to date with models/*.ts (run npm run models:build)', () => {
    for (const [path, content] of Object.entries(renderModels())) {
      const file = fileURLToPath(new URL(`../../${path}`, import.meta.url))
      expect(existsSync(file) ? readFileSync(file, 'utf8') : '(missing)', path).toBe(content)
    }
  })

  it('has an expected.json for each design that equals live engine output (run npm run models:expected)', () => {
    for (const [design, expected] of Object.entries(expectedFromEngine())) expect(readExpected(design), design).toEqual(expected)
  }, 120_000)
})

describe('payment sample proposal (ADR-012)', () => {
  const kinds = { param: 'params', actor: 'actors', var: 'vars', message: 'messages', timer: 'timers', transition: 'transitions', decision: 'decisions', requirement: 'requirements' } as const

  it('proposes the "Proposed fix" cards as drafts: keyRetention, seenAt, dedupe and forget added, charge replaced', () => {
    expect(payment.proposal.map((p) => `${p.op} ${p.kind} ${p.card.id}`)).toEqual([
      'add param keyRetention',
      'add var seenAt',
      'replace transition charge',
      'add transition dedupe',
      'add transition forget',
    ])
    for (const p of payment.proposal) expect(p.card.status).toBe('draft')
  })

  it('turns v0 into v1 when every proposed card is confirmed', () => {
    const model = JSON.parse(JSON.stringify(payment.failing)) as Model
    for (const p of payment.proposal) {
      const list = model[kinds[p.kind]] as Card[]
      const card = { ...p.card, status: 'confirmed' as const }
      const at = list.findIndex((c) => c.id === card.id)
      if (p.op === 'replace') list[at] = card
      else list.push(card)
    }
    model.id = 'payment-retry-v1'
    model.title = modelFixtures['payment-retry-v1']!.title
    expect(model).toEqual(modelFixtures['payment-retry-v1'])
  })
})

describe('pattern: payment, look up then retry with a new key', () => {
  const { page, design, control } = newKeyPattern
  const text = adfToText(adfPage(page))

  for (const m of [design, control]) {
    it(`${m.id}: schema, contract section 2 references, and quotes that occur once on its page`, () => {
      expect(validateSchema(m), JSON.stringify(validateSchema.errors)).toBe(true)
      expect(referenceErrors(m)).toEqual([])
      expect(engine.validate(m).filter((x) => x.severity === 'error')).toEqual([])
      for (const c of cards(m)) {
        expect(c.status, c.id).toBe('confirmed')
        for (const ref of c.source ?? []) {
          expect(resolveQuote(text, ref), `${c.id}: ${ref.quote}`).not.toBeNull()
          expect(resolveQuote(text, { ...ref, occurrence: 1 }), c.id).toBeNull()
        }
      }
    })
  }

  it('quotes the new-key sentence only in the new-key design', () => {
    const quotes = (m: Model) => cards(m).flatMap((c) => (c.source ?? []).map((s) => s.quote))
    expect(quotes(design)).toContain(NEW_KEY)
    expect(quotes(control)).not.toContain(NEW_KEY)
  })

  it('holds as written, and Break my fix finds the 1-tick timeout: the late original and the new-key retry both charge', () => {
    expect(engine.check(design).verdict).toBe('HOLDS')
    const a = engine.attack(design)
    expect(a.verdict).toBe('BROKEN')
    expect(a.smallest).toBe('param:retryTimeout=1')
    const t = a.attacks.find((x) => x.id === a.smallest)!.trace!
    expect(t.requirement).toBe('oneCharge')
    expect(t.steps.map((s) => (s.transition ? `${s.kind}:${s.transition}` : s.kind))).toEqual(['act:start', 'tick', 'timeout:retry', 'deliver:charge', 'deliver:charge'])
  }, 60_000)

  it('with the same key, the 1-tick timeout holds', () => {
    expect(engine.check(control).verdict).toBe('HOLDS')
    expect(engine.attack(control).attacks.find((x) => x.id === 'param:retryTimeout=1')?.verdict).toBe('HOLDS')
  }, 60_000)
})
