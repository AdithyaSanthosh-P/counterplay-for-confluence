import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Model, Proposal, ProposedCard } from '../../src/contract'
import { DEFAULT_LIMITS } from '../../src/contract'
import { CARD_SHAPES, createActions } from '../../src/backend/actions/actions'
import { createReviewResolvers, type PageInfo } from '../../src/backend/resolvers/review'
import { schemaErrors } from '../../src/backend/schema'
import { keys, type ModelRecord } from '../../src/backend/store/keys'
import { MemoryKv } from '../../src/backend/store/memory'
import { engine } from '../../src/engine'
import { adfToText, type AdfNode } from '../../src/shared/anchor'
import { modelFixtures } from '../../fixtures/models/payment'

// T-114: every action checks the page first, runs the engine itself, treats stale cards as drafts, and answers in
// compact JSON with the engine's captions and the sentences behind each step. draft-cards writes only a proposal.

const PAGE = '1001'
const pageText = adfToText(JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode)
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const user = { accountId: 'acc-1' }

function setup() {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo>([[PAGE, { title: 'Payment retry', version: 3, canEdit: true }]])
  let text: string | null = pageText
  const clock = { now: 0, step: 0 }
  const actions = createActions({
    ms: () => (clock.now += clock.step) - clock.step,
    kv,
    engine,
    pageInfo: async (id) => pages.get(id) ?? null,
    pageText: async (id) => (pages.has(id) ? text : null),
    now: () => '2026-12-16T12:00:00.000Z',
  })
  const store = (model: Model, revision = 1) =>
    kv.set<ModelRecord>(keys.model(PAGE), { model: clone(model), pageVersion: 3, revision, updatedAt: 'x', updatedBy: 'acc-0' })
  return { kv, pages, actions, store, clock, setText: (t: string | null) => (text = t) }
}

let s: ReturnType<typeof setup>
beforeEach(() => {
  s = setup()
})

describe('every action', () => {
  it('answers a page the user cannot read, or a page with no review, with a plain error', async () => {
    s.pages.delete(PAGE)
    for (const run of [s.actions.checkDesign, s.actions.findPolicy, s.actions.breakFix, s.actions.explainTrace, s.actions.listRegressions]) {
      expect(await run({ pageId: PAGE }, user)).toEqual({ error: 'You cannot read this page.' })
    }
    s = setup()
    expect(await s.actions.checkDesign({ pageId: PAGE }, user)).toEqual({ error: 'This page has no review yet; open the Counterplay macro on the page to build one.' })
    expect(await s.actions.checkDesign({}, user)).toEqual({ error: 'Open a design page and ask there, or give me the page id.' })
  })

  // Seen on the demo site, 16 Dec 2026: asked from Confluence home (no page), the agent sent a page id of its own and
  // relayed 'You cannot read this page.', which reads as a permission problem. A given id is answered for what it is.
  it('answers a page id given as input that is not a page id, or that does not open, without blaming permissions', async () => {
    for (const run of [s.actions.checkDesign, s.actions.findPolicy, s.actions.breakFix, s.actions.explainTrace, s.actions.listRegressions]) {
      expect(await run({ pageId: 'current', pageGiven: true }, user)).toEqual({
        error: 'That is not a Confluence page id; it is the number in the page address. Open a design page and ask there, or give me the page id.',
      })
      expect(await run({ pageId: '424242', pageGiven: true }, user)).toEqual({
        error: 'Page 424242 does not exist, or you cannot see it. Open a design page and ask there, or give me the page id.',
      })
    }
  })

  it('says the page text could not be read, instead of calling every card stale, and runs nothing', async () => {
    await s.store(modelFixtures['payment-retry-v1-adopted']!)
    s.setText(null)
    for (const run of [s.actions.checkDesign, s.actions.findPolicy, s.actions.breakFix, s.actions.explainTrace, s.actions.listRegressions]) {
      expect(await run({ pageId: PAGE }, user)).toEqual({ error: 'The page text could not be read just now; try again.' })
    }
  })
})

describe('the limits of an action run', () => {
  // Code review 18 Dec: settings allow 200,000 states for the browser; an action runs in a 512 MB function.
  it('never lets the saved settings raise a resolver limit, only lower it', async () => {
    const seen: unknown[] = []
    const kv = new MemoryKv()
    const spy = { ...engine, check: (m: Model, l?: Parameters<typeof engine.check>[1]) => (seen.push(l), engine.check(m, l)) }
    const actions = createActions({
      ms: () => 0, kv, engine: spy, pageInfo: async () => ({ title: 'Payment retry', version: 3, canEdit: true }), pageText: async () => pageText, now: () => '2026-12-16T12:00:00.000Z',
    })
    await kv.set<ModelRecord>(keys.model(PAGE), { model: clone(modelFixtures['payment-retry-v0']!), pageVersion: 3, revision: 1, updatedAt: 'x', updatedBy: 'acc-0' })
    await kv.set(keys.settings, { limits: { maxStates: 200_000, maxInformationSets: 40_000, maxMs: 3000 } })
    await actions.checkDesign({ pageId: PAGE }, user)
    expect(seen[0]).toEqual({ ...DEFAULT_LIMITS.resolver, maxMs: 3000 })
  })
})

describe('find-policy choices on a bigger design', () => {
  const entry = (choose: string, before: Record<string, number>, observed: string[] = []) => ({
    decision: 'onTimeout', choose, before, trigger: { via: 'timeout' as const, timer: 'payTimer', at: 3 },
    observation: observed.map((t, i) => ({ at: i, via: 'act' as const, transition: t, before: {}, after: {} })),
  })
  async function solveWith(strategy: ReturnType<typeof entry>[]) {
    const kv = new MemoryKv()
    const spy = { ...engine, solve: () => ({ ...engine.solve(modelFixtures['payment-retry-v1']!, 'client'), strategy }) }
    const actions = createActions({
      ms: () => 0, kv, engine: spy as typeof engine, pageInfo: async () => ({ title: 'Payment retry', version: 3, canEdit: true }), pageText: async () => pageText, now: () => '2026-12-16T12:00:00.000Z',
    })
    await kv.set<ModelRecord>(keys.model(PAGE), { model: clone(modelFixtures['payment-retry-v1']!), pageVersion: 3, revision: 1, updatedAt: 'x', updatedBy: 'acc-0' })
    const out = await actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    return out.actors[0]!
  }

  // Coord, 18 Dec: one entry per information set can make a long list.
  it('lists at most 20 choices and says how many more there are', async () => {
    const a = await solveWith(Array.from({ length: 25 }, (_, i) => entry('retry', { attempts: i })))
    expect(a.choices).toHaveLength(20)
    expect(a.moreChoices).toBe(5)
  })

  // Coord, 18 Dec: the same values with different choices would read "retry when X; stop when X".
  it('adds what the actor saw before when two choices share the same values', async () => {
    const a = await solveWith([entry('retry', { attempts: 1 }, ['start']), entry('stop', { attempts: 1 }, ['start', 'retry'])])
    expect(a.choices).toEqual([
      { decision: 'onTimeout', choose: 'retry', when: 'Requests sent is 1', seen: ['At tick 0: Send the payment request'] },
      { decision: 'onTimeout', choose: 'stop', when: 'Requests sent is 1', seen: ['At tick 0: Send the payment request', 'At tick 1: Retry'] },
    ])
    expect(a.moreChoices).toBeUndefined()
  })
})

describe('check-design', () => {
  it('returns the verdict, each requirement, and the shortest trace with the sentences behind each step', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    const out = await s.actions.checkDesign({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    const direct = engine.check(modelFixtures['payment-retry-v0']!)
    expect(out.verdict).toBe('VIOLATED')
    expect(out.current).toBe(true)
    expect(out.requirements).toEqual([
      { id: 'oneCharge', label: 'At most one charge', status: 'VIOLATED' },
      { id: 'paid', label: 'The order is charged by the deadline', status: 'VIOLATED' },
    ])
    expect(out.trace?.requirement).toBe('oneCharge')
    expect(out.trace?.steps.map((x) => x.caption)).toEqual(direct.requirements[0]!.trace!.steps.map((x) => x.text))
    expect(out.trace?.steps[0]!.quotes).toContain('The checkout service sends one payment request to the payment provider for each order.')
    expect(out.bounds).toEqual({ actors: 2, faultBudget: 1, horizon: 8, states: direct.stats.states })
  })

  it('never says HOLDS when a card quotes a sentence that changed: that card is a draft', async () => {
    await s.store(modelFixtures['payment-retry-v1-adopted']!)
    let out = await s.actions.checkDesign({ pageId: PAGE }, user)
    expect('error' in out ? out.error : out.verdict).toBe('HOLDS')
    s.setText(pageText.replace('A customer must never be charged more than once.', 'A customer should rarely be charged twice.'))
    out = await s.actions.checkDesign({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.current).toBe(false)
    expect(out.staleCards).toEqual(['oneCharge'])
    expect(out.verdict).toBe('UNKNOWN')
    expect(out.unknown?.code).toBe('DRAFT_CARDS')
  })
})

describe('find-policy', () => {
  it('reports no correct choice for v0 as the dilemma with both histories', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    const out = await s.actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    const client = out.actors.find((a) => a.actor === 'client')!
    expect(client.verdict).toBe('NO_STRATEGY')
    expect(client.dilemma?.decision).toBe('onTimeout')
    expect(client.dilemma?.at).toBe(3)
    expect(client.dilemma?.options.map((o) => [o.option, o.violates])).toEqual([['retry', 'oneCharge'], ['stop', 'paid']])
    expect(client.dilemma?.options[0]!.history.length).toBeGreaterThan(0)
  })

  const twoDeciders = (): Model => {
    const m = clone(modelFixtures['payment-retry-v0']!)
    m.transitions.push({ id: 'ignorePay', label: 'Ignore the request', status: 'confirmed', actor: 'provider', trigger: { on: 'receive', message: 'pay' }, guard: { lit: true }, effects: [] })
    m.decisions.push({ id: 'onPay', label: 'Charge or ignore?', status: 'confirmed', actor: 'provider', options: ['charge', 'ignorePay'] })
    return m
  }

  it('shares one time budget across the deciding actors; an actor not reached is UNKNOWN with the reason', async () => {
    await s.store(twoDeciders())
    s.clock.step = 25_000
    const out = await s.actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.actors.map((a) => a.actor)).toEqual(['client', 'provider'])
    expect(out.actors[1]).toMatchObject({ actor: 'provider', verdict: 'UNKNOWN', unknown: { code: 'TIME_LIMIT', detail: expect.stringContaining('time budget of this call') } })
  })

  it('solves for one actor when asked, and refuses an actor that decides nothing', async () => {
    await s.store(twoDeciders())
    const out = await s.actions.findPolicy({ pageId: PAGE, actor: 'provider' }, user)
    expect('error' in out ? out.error : out.actors.map((a) => a.actor)).toEqual(['provider'])
    expect(await s.actions.findPolicy({ pageId: PAGE, actor: 'nobody' }, user)).toEqual({ error: 'nobody owns no decision in this design.' })
  })

  it('explains an unavoidable loss: the trace in which the adversary wins before the actor has any say', async () => {
    const m = clone(modelFixtures['payment-retry-v0']!)
    const paid = m.requirements.find((q) => q.id === 'paid')!
    if (paid.kind === 'completion') paid.by = 2
    await s.store(m)
    const out = await s.actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    const client = out.actors[0]!
    expect(client.verdict).toBe('NO_STRATEGY')
    expect(client.dilemma).toBeUndefined()
    expect(client.unavoidable?.requirement).toBe('paid')
    expect(client.unavoidable?.steps.length).toBeGreaterThan(0)
  })

  it("marks an option that leads to a later dilemma as later, not as an empty outcome", async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    const real = engine.solve(modelFixtures['payment-retry-v0']!, 'client')
    const p = real.proof
    if (p?.kind !== 'dilemma') throw new Error('fixture changed')
    const nested = { ...real, proof: { ...p, options: [{ ...p.options[0]!, outcome: { kind: 'later' as const, proof: p } }, p.options[1]!] } }
    const stubbed = createActions({
      kv: s.kv, engine: { ...engine, solve: () => nested }, pageInfo: async () => ({ title: 'x', version: 3, canEdit: true }), pageText: async () => pageText, now: () => 'x', ms: () => 0,
    })
    const out = await stubbed.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.actors[0]!.dilemma?.options[0]).toMatchObject({ option: 'retry', later: true, outcome: [] })
    expect(out.actors[0]!.dilemma?.options[1]).toMatchObject({ option: 'stop', violates: 'paid' })
  })

  it('reports the choice the solver found for v1', async () => {
    await s.store(modelFixtures['payment-retry-v1']!)
    const out = await s.actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.actors).toEqual([
      { actor: 'client', verdict: 'STRATEGY_EXISTS', choices: [{ decision: 'onTimeout', choose: 'retry', when: 'Order phase is waiting, Requests sent is 1' }] },
    ])
    expect(out.current).toBe(true)
  })

  // GPT-6.3 review, 18 Dec: the choices were distinct decision:choose pairs, so Rovo could not say when to retry and when to stop.
  it('says what the actor sees for each choice, so a conditional rule reads as one', async () => {
    await s.store(modelFixtures['payment-retry-v2']!)
    const out = await s.actions.findPolicy({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.actors[0]!.choices).toEqual([
      { decision: 'onTimeout', choose: 'retry', when: 'Order phase is waiting, Requests sent is 1, Charges made is 0' },
      { decision: 'onTimeout', choose: 'stop', when: 'Order phase is waiting, Requests sent is 1, Charges made is 1' },
    ])
  })
})

describe('break-fix', () => {
  it('returns the smallest attack with its trace and every attack tried', async () => {
    await s.store(modelFixtures['payment-retry-v1-adopted']!)
    const out = await s.actions.breakFix({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.verdict).toBe('BROKEN')
    expect(out.smallest?.steps).toHaveLength(9)
    expect(out.smallest?.requirement).toBe('oneCharge')
    expect(out.tried).toHaveLength(10)
    expect(out.tried.filter((x) => x.verdict === 'VIOLATED')).toHaveLength(2)
    expect(out.note).toMatch(/broke/i)
  })

  it('does not attack a design that does not hold', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    const out = await s.actions.breakFix({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.verdict).toBe('UNKNOWN')
    expect(out.tried).toEqual([])
  })
})

describe('explain-trace', () => {
  it("explains the stored check result's traces, with sentences", async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(modelFixtures['payment-retry-v0']!))
    const out = await s.actions.explainTrace({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.traces.map((t) => [t.requirement, t.steps.length])).toEqual([['oneCharge', 8], ['paid', 11]])
    expect(out.current).toBe(true)
    expect(out.verdict).toBe('VIOLATED')
  })

  it('says the stored result is stale when the model or a quoted sentence changed since', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(modelFixtures['payment-retry-v1-adopted']!))
    let out = await s.actions.explainTrace({ pageId: PAGE }, user)
    expect('error' in out ? out.error : out.current).toBe(false)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(modelFixtures['payment-retry-v0']!))
    s.setText(pageText.replace('Every order must be charged by tick 8.', 'Orders are charged eventually.'))
    out = await s.actions.explainTrace({ pageId: PAGE }, user)
    expect('error' in out ? out.error : out.current).toBe(false)
  })

  it('passes on an UNKNOWN with its code and detail', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(modelFixtures['payment-retry-v0']!, { maxStates: 10 }))
    const out = await s.actions.explainTrace({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.verdict).toBe('UNKNOWN')
    expect(out.unknown).toMatchObject({ code: 'STATE_LIMIT', detail: expect.any(String) })
  })

  it('asks for a check first when nothing is stored', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    expect(await s.actions.explainTrace({ pageId: PAGE }, user)).toEqual({
      error: 'No stored result yet: one is stored when the review on the page is saved. Call check-design to get the trace now.',
    })
  })
})

describe('list-regressions', () => {
  it('lists titles, requirements and statuses', async () => {
    await s.store(modelFixtures['payment-retry-v0']!)
    await s.kv.set(keys.regression(PAGE, 'r1'), { id: 'r1', pageId: PAGE, title: 'Double charge', requirement: 'oneCharge', status: 'FAILING', schedule: [], recordedModelHash: 'h', recordedPageVersion: 3, lastRun: 'x' })
    // Review finding #1: a status from a replay on another model is not the design's present state.
    expect(await s.actions.listRegressions({ pageId: PAGE }, user)).toEqual({
      current: false,
      regressions: [{ title: 'Double charge', requirement: 'oneCharge', status: 'UNKNOWN', statusDetail: 'not checked since the last save' }],
    })
    const v0 = modelFixtures['payment-retry-v0']!
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(v0))
    await s.kv.set(keys.regression(PAGE, 'r1'), { id: 'r1', pageId: PAGE, title: 'Double charge', requirement: 'oneCharge', status: 'FAILING', schedule: [], recordedModelHash: 'h', recordedPageVersion: 3, lastRun: 'x', lastRunModelHash: engine.hashModel(v0) })
    expect(await s.actions.listRegressions({ pageId: PAGE }, user)).toEqual({ current: true, regressions: [{ title: 'Double charge', requirement: 'oneCharge', status: 'FAILING' }] })
  })

  // Finding A: a card back to draft keeps the hash, but the stored check and the test's last run were not for this model.
  it('reads not current, and the test UNKNOWN, once a card went back to draft', async () => {
    const v1 = modelFixtures['payment-retry-v1-adopted']!
    await s.store(v1)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(v1))
    await s.kv.set(keys.regression(PAGE, 'r1'), { id: 'r1', pageId: PAGE, title: 'Double charge', requirement: 'oneCharge', status: 'GUARDED', schedule: [], recordedModelHash: 'h', recordedPageVersion: 3, lastRun: 'x', lastRunModelHash: engine.hashModel(v1) })
    expect(await s.actions.listRegressions({ pageId: PAGE }, user)).toMatchObject({ current: true, regressions: [{ status: 'GUARDED' }] })
    const draft = clone(v1)
    draft.transitions[0]!.status = 'draft'
    await s.store(draft)
    expect(await s.actions.listRegressions({ pageId: PAGE }, user)).toEqual({
      current: false,
      regressions: [{ title: 'Double charge', requirement: 'oneCharge', status: 'UNKNOWN', statusDetail: 'not checked since the last save' }],
    })
  })

  // GPT-6.3 review 18 Dec: after a quoted sentence changed, current was false but the test still read GUARDED.
  it('never reads Guarded once a sentence the design relies on changed on the page, as in the review and the panel', async () => {
    const v1 = modelFixtures['payment-retry-v1-adopted']!
    await s.store(v1)
    await s.kv.set(keys.result(PAGE, 'check'), engine.check(v1))
    await s.kv.set(keys.regression(PAGE, 'r1'), { id: 'r1', pageId: PAGE, title: 'Double charge', requirement: 'oneCharge', status: 'GUARDED', schedule: [], recordedModelHash: 'h', recordedPageVersion: 3, lastRun: 'x', lastRunModelHash: engine.hashModel(v1) })
    s.setText(pageText.replace('A customer must never be charged more than once.', 'A customer should rarely be charged twice.'))
    expect(await s.actions.listRegressions({ pageId: PAGE }, user)).toEqual({
      current: false,
      regressions: [{ title: 'Double charge', requirement: 'oneCharge', status: 'UNKNOWN', statusDetail: 'a sentence this design relies on changed on the page' }],
    })
  })
})

// T-016 run 1, 18 Dec: the agent drafted a generic design because nothing gave it the page's text. read-page does, as the
// caller, with the same plain text the anchors use (coord ruling: capped at 40,000 characters, not in rovo:mcp).
describe('read-page', () => {
  it('returns the title and plain text of the page, on a page with no review yet', async () => {
    const out = await s.actions.readPage({ pageId: PAGE }, user)
    expect(out).toEqual({ pageId: PAGE, title: 'Payment retry', version: 3, text: pageText })
  })

  it('says the page cannot be read for a page the caller cannot open, and when the text cannot be read', async () => {
    s.setText(null)
    expect(await s.actions.readPage({ pageId: PAGE }, user)).toEqual({ error: 'The page text could not be read just now; try again.' })
    s.pages.delete(PAGE)
    expect(await s.actions.readPage({ pageId: PAGE }, user)).toEqual({ error: 'You cannot read this page.' })
    expect(await s.actions.readPage({}, user)).toMatchObject({ error: expect.stringContaining('Open a design page') })
  })

  it('caps the text at 40,000 characters and says so', async () => {
    s.setText('x'.repeat(50_000))
    const out = await s.actions.readPage({ pageId: PAGE }, user)
    if ('error' in out) throw new Error(out.error)
    expect(out.text).toHaveLength(40_000)
    expect(out.truncated).toBe(true)
    expect(out.note).toMatch(/first 40,000 characters/)
  })
})

describe('draft-cards', () => {
  const v0 = modelFixtures['payment-retry-v0']!
  const charge = clone(v0.transitions.find((t) => t.id === 'charge')!)
  const good: ProposedCard[] = [
    { kind: 'param', op: 'add', card: { id: 'keyRetention', label: 'Key retention', status: 'confirmed', value: 99 } },
    { kind: 'transition', op: 'replace', card: { ...charge, label: 'Charge once', status: 'confirmed' } },
  ]

  it('stores the cards as a proposal of drafts, never in the model, whatever status they were sent with', async () => {
    await s.store(v0, 4)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)).toEqual({ proposed: 2, awaitingConfirmation: true })
    const proposal = (await s.kv.get<Proposal>(keys.proposal(PAGE)))!
    expect(proposal).toMatchObject({ pageId: PAGE, source: 'agent', basedOnRevision: 4, createdBy: 'acc-1' })
    expect(proposal.cards.map((c) => c.card.status)).toEqual(['draft', 'draft'])
    expect((await s.kv.get<ModelRecord>(keys.model(PAGE)))!.model).toEqual(v0)
  })

  it('refuses what is not a list of proposed cards, ids that clash or are missing, and a merge that does not validate', async () => {
    await s.store(v0)
    const bad = (x: unknown) => s.actions.draftCards({ pageId: PAGE, cards: typeof x === 'string' ? x : JSON.stringify(x) }, user)
    expect(await bad('not json')).toMatchObject({ error: expect.stringContaining('JSON') })
    expect(await bad({ cards: good })).toMatchObject({ error: expect.stringContaining('list') })
    expect(await bad([{ kind: 'wizard', op: 'add', card: { id: 'x' } }])).toMatchObject({ error: expect.stringContaining('kind') })
    expect(await bad([{ kind: 'param', op: 'add', card: { id: 'retryTimeout', label: 'x', status: 'draft', value: 1 } }])).toMatchObject({ error: expect.stringContaining('retryTimeout') })
    expect(await bad([{ kind: 'param', op: 'replace', card: { id: 'nope', label: 'x', status: 'draft', value: 1 } }])).toMatchObject({ error: expect.stringContaining('nope') })
    const broken = { ...charge, guard: { var: 'noSuchVar' } }
    expect(await bad([{ kind: 'transition', op: 'replace', card: broken }])).toMatchObject({ error: expect.stringContaining('valid') })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  // Fable pass F1, 18 Dec: an agent writing from the prompt alone leaves out occurrence and pageVersion, and gets a
  // requirement's shape wrong. The server fills what it knows from the page, and an error shows the shape it expected.
  const bare = (c: ProposedCard): ProposedCard =>
    ({ ...c, card: { ...c.card, source: c.card.source?.map(({ quote }) => ({ quote })) } }) as unknown as ProposedCard

  it('fills occurrence and pageVersion from the page when a source gives only the quote', async () => {
    const cards = wholeDesign(v0).map(bare)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)).toMatchObject({ awaitingConfirmation: true })
    const proposal = (await s.kv.get<Proposal>(keys.proposal(PAGE)))!
    const client = proposal.cards.find((c) => c.card.id === 'client')!
    expect(client.card.source).toEqual([{ quote: v0.actors[0]!.source![0]!.quote, occurrence: 0, pageVersion: 3 }])
  })

  it('refuses a quote that is not on the page, naming it', async () => {
    const cards = wholeDesign(v0).map(bare)
    ;(cards[0]!.card as { source?: { quote: string }[] }).source = [{ quote: 'A sentence nobody wrote.' }]
    const out = await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)
    expect(out).toMatchObject({ error: expect.stringContaining('"A sentence nobody wrote." is not on the page') })
  })

  it('gives example shapes that are valid cards of the sample design, as the schema reads them', () => {
    const v1 = modelFixtures['payment-retry-v1']!
    for (const [kind, shape] of Object.entries(CARD_SHAPES)) {
      const list = KINDS[kind as keyof typeof KINDS]
      const card = { ...JSON.parse(shape), status: 'draft' }
      const m = clone(v1)
      const at = (m[list] as { id: string }[]).findIndex((c) => c.id === card.id)
      expect(at, kind).toBeGreaterThanOrEqual(0)
      ;(m[list] as unknown[])[at] = card
      expect(schemaErrors(m), kind).toEqual([])
    }
  })

  // The worked example in the agent's prompt must itself be accepted, quotes and all, on the sample page.
  it("accepts the prompt's worked example as cards of the sample design", async () => {
    const prompt = readFileSync(new URL('../../static/ui/public/prompts/agent.txt', import.meta.url), 'utf8')
    const json = prompt.slice(prompt.indexOf('[{"kind"'), prompt.indexOf('}]\n', prompt.indexOf('[{"kind"')) + 2)
    const example = JSON.parse(json) as ProposedCard[]
    expect(example.map((c) => c.kind)).toEqual(['actor', 'var', 'transition', 'requirement'])
    await s.store(v0)
    const out = await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(example.map((c) => ({ ...c, op: 'replace' }))) }, user)
    expect(out).toEqual({ proposed: 4, awaitingConfirmation: true })
  })

  // Coord, 18 Dec: a refusal writes one content-free line to the developer logs (kind, schema path, card kind only).
  describe('the refusal log line', () => {
    let warn: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    })
    afterEach(() => warn.mockRestore())
    const logged = () => warn.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>)

    it('logs the kind, schema path and card kind of a design that does not validate, and nothing else', async () => {
      const cards = wholeDesign(v0)
      const req = cards.find((c) => c.kind === 'requirement')!
      req.card = { id: req.card.id, label: 'At most one charge', status: 'draft', predicate: 'charges <= 1' } as never
      await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)
      expect(logged()).toEqual([{ event: 'draft-cards-refused', kind: 'invalid-design', path: '/requirements/0', cardKind: 'requirement' }])
    })

    // T-016 diagnosis, 18 Dec: the agent's first call failed the engine's validation, not the schema, so the line names
    // the validation codes (fixed upper-case names such as UNKNOWN_REF, never card content).
    it("adds the engine's validation codes when the design fails validation rather than the schema", async () => {
      await s.store(v0)
      const charge = clone(v0.transitions.find((t) => t.id === 'charge')!)
      await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify([{ kind: 'transition', op: 'replace', card: { ...charge, guard: { var: 'noSuchVar' } } }]) }, user)
      expect(logged()).toEqual([{ event: 'draft-cards-refused', kind: 'invalid-design', codes: ['UNKNOWN_REF'] }])
    })

    it('never puts a quote, card content or an id in the line', async () => {
      const cards = wholeDesign(v0).map(bare)
      ;(cards[0]!.card as { source?: { quote: string }[] }).source = [{ quote: 'A sentence nobody wrote.' }]
      await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)
      await s.actions.draftCards({ pageId: PAGE, cards: 'not json' }, user)
      const lines = warn.mock.calls.map((c) => String(c[0]))
      expect(logged().map((l) => l.kind)).toEqual(['quote-not-on-page', 'not-json'])
      for (const line of lines) {
        expect(line).not.toContain('nobody wrote')
        expect(line).not.toContain(PAGE)
        expect(line).not.toContain('acc-1')
        expect(line).not.toContain('client')
      }
    })
  })

  // T-016 diagnosis, 18 Dec: the agent's first call in every run failed WRITE_ACCESS (an actor setting another actor's
  // variable without being in its writers). The prompt now states the access rule the engine enforces.
  it("states the engine's read and write access rule in the agent's card reference", () => {
    const prompt = readFileSync(new URL('../../static/ui/public/prompts/agent.txt', import.meta.url), 'utf8')
    expect(prompt).toContain('A transition may set a var only if its actor is the var\'s scope or is listed in its writers')
    expect(prompt).toContain('may read a var only if the actor is the var\'s scope or is listed in its readers')
  })

  it('says the shape a card kind needs when a card of that kind does not fit', async () => {
    const cards = wholeDesign(v0)
    const req = cards.find((c) => c.kind === 'requirement')!
    req.card = { id: req.card.id, label: 'At most one charge', status: 'draft', predicate: 'charges <= 1' } as never
    const out = await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)
    expect(out).toMatchObject({ error: expect.stringContaining('A requirement card looks like') })
    expect(out).toMatchObject({ error: expect.stringContaining('"kind":"safety"') })
  })

  // Drafting on a blank page (coord ruling 17 Dec): the page has no review yet, so the cards go onto a base the backend builds.
  const KINDS = { param: 'params', actor: 'actors', var: 'vars', message: 'messages', timer: 'timers', transition: 'transitions', decision: 'decisions', requirement: 'requirements' } as const
  const wholeDesign = (m: Model): ProposedCard[] =>
    Object.entries(KINDS).flatMap(([kind, list]) => (m[list] as { id: string }[]).map((card) => ({ kind, op: 'add', card }) as ProposedCard))

  it('drafts a design on a page with no review yet: revision 0 and a base with no cards, nothing in the model', async () => {
    const cards = wholeDesign(v0)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(cards) }, user)).toEqual({ proposed: cards.length, awaitingConfirmation: true })
    const proposal = (await s.kv.get<Proposal>(keys.proposal(PAGE)))!
    expect(proposal).toMatchObject({ pageId: PAGE, source: 'agent', basedOnRevision: 0, createdBy: 'acc-1' })
    expect(proposal.base).toEqual({
      schema: 'counterplay.model/1', id: `page-${PAGE}`, title: 'Payment retry', horizon: 8,
      params: [], actors: [], vars: [], messages: [], timers: [], transitions: [], decisions: [], requirements: [],
      faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [] },
    })
    expect(proposal.cards.every((c) => c.card.status === 'draft')).toBe(true)
    expect(await s.kv.get(keys.model(PAGE))).toBeUndefined()
  })

  it('on a blank page: refuses a reader, a replace (there is nothing to replace) and cards that do not make a valid design', async () => {
    const cards = JSON.stringify(wholeDesign(v0))
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: false })
    expect(await s.actions.draftCards({ pageId: PAGE, cards }, user)).toEqual({ error: 'You cannot edit this page, so you cannot propose cards for it.' })
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: true })
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)).toMatchObject({ error: expect.stringContaining('charge') })
    const noActors = wholeDesign(v0).filter((c) => c.kind !== 'actor')
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(noActors) }, user)).toMatchObject({ error: expect.stringContaining('valid design') })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  it('the other actions still say a page with no review has none', async () => {
    expect(await s.actions.checkDesign({ pageId: PAGE }, user)).toEqual({ error: 'This page has no review yet; open the Counterplay macro on the page to build one.' })
  })

  it('does not overwrite a proposal that is still waiting', async () => {
    await s.store(v0)
    await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)).toEqual({ error: 'A proposal is waiting in the review; confirm or discard it first.' })
  })

  // Finding D (coord ruling 17 Dec): the proposal is written with failIfExists, so two drafts at once store one.
  it('stores one proposal when two drafts arrive at the same moment', async () => {
    await s.store(v0)
    const other: ProposedCard[] = [{ kind: 'param', op: 'add', card: { id: 'other', label: 'Other', status: 'draft', value: 1 } }]
    const both = await Promise.all([
      s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user),
      s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(other) }, user),
    ])
    expect(both.filter((r) => 'error' in r)).toEqual([{ error: 'A proposal is waiting in the review; confirm or discard it first.' }])
    const kept = (await s.kv.get<Proposal>(keys.proposal(PAGE)))!.cards.map((c) => c.card.id)
    expect([['keyRetention', 'charge'], ['other']]).toContainEqual(kept)
  })

  // Coord ruling 17 Dec (seen on the demo site): after Confirm all, the stored proposal was left behind, so the next
  // draft was refused with 'A proposal is waiting'. A save that makes every proposed card part of the model drops it.
  it('accepts a new draft after the review saves every proposed card (Confirm all)', async () => {
    await s.store(v0, 4)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)).toEqual({ proposed: 2, awaitingConfirmation: true })
    const review = createReviewResolvers({ kv: s.kv, engine, pageInfo: async (id) => s.pages.get(id) ?? null, isAdmin: async () => false, now: () => '2026-12-17T20:00:00.000Z' })
    const proposal = (await s.kv.get<Proposal>(keys.proposal(PAGE)))!
    const merged = clone(v0)
    merged.params.push({ ...(proposal.cards[0]!.card as Model['params'][number]), status: 'confirmed' })
    merged.transitions[merged.transitions.findIndex((t) => t.id === 'charge')] = { ...(proposal.cards[1]!.card as Model['transitions'][number]), status: 'confirmed' }
    expect(await review.saveModel(user, { pageId: PAGE, pageVersion: 3, model: merged, baseRevision: 4 })).toMatchObject({ ok: true, revision: 5 })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
    const next: ProposedCard[] = [{ kind: 'param', op: 'add', card: { id: 'other', label: 'Other', status: 'draft', value: 1 } }]
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(next) }, user)).toEqual({ proposed: 1, awaitingConfirmation: true })
  })

  // Codex review, ruling (g).
  it('refuses an empty list of cards', async () => {
    await s.store(v0)
    expect(await s.actions.draftCards({ pageId: PAGE, cards: '[]' }, user)).toEqual({ error: 'No cards were proposed.' })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  // Codex review, ruling (11).
  it('refuses a card id that appears twice in one proposal', async () => {
    await s.store(v0)
    const twice: ProposedCard[] = [
      { kind: 'param', op: 'add', card: { id: 'keyRetention', label: 'Key retention', status: 'draft', value: 99 } },
      { kind: 'param', op: 'add', card: { id: 'keyRetention', label: 'Key retention again', status: 'draft', value: 2 } },
    ]
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(twice) }, user)).toEqual({ error: 'The card keyRetention appears twice in these cards; propose each card once.' })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  it('refuses more than 40 cards, or input too large to store', async () => {
    await s.store(v0)
    const many = Array.from({ length: 41 }, (_, i) => ({ kind: 'param', op: 'add', card: { id: `p${i}`, label: 'x', status: 'draft', value: 1 } }))
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(many) }, user)).toEqual({ error: 'At most 40 cards can be proposed at once.' })
    expect(await s.actions.draftCards({ pageId: PAGE, cards: 'x'.repeat(100_001) }, user)).toEqual({ error: 'The proposed cards are too large (over 100,000 characters).' })
  })

  it('refuses a user who cannot edit the page', async () => {
    await s.store(v0)
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: false })
    expect(await s.actions.draftCards({ pageId: PAGE, cards: JSON.stringify(good) }, user)).toEqual({ error: 'You cannot edit this page, so you cannot propose cards for it.' })
  })
})
