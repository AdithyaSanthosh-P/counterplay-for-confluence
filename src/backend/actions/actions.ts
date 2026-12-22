/**
 * The Rovo agent's actions (T-114, Flow B). Each checks that the caller can read the page, runs the engine itself and
 * answers in compact JSON: the engine's verdict and captions, and the page sentences behind each step. Cards whose
 * sentence changed on the page are treated as drafts first (contract section 8), so a stale card never yields HOLDS.
 * The agent can explain and propose; it cannot produce, store or change a verdict.
 */
import type {
  ActionError,
  ActionInput,
  BreakFixOutput,
  CaptionedStep,
  Card,
  CheckDesignOutput,
  CheckResult,
  DraftCardsInput,
  DraftCardsOutput,
  Engine,
  ExplainTraceOutput,
  FindPolicyInput,
  FindPolicyOutput,
  ListRegressionsOutput,
  Model,
  Proposal,
  ProposedCard,
  ReadPageOutput,
  Regression,
  Settings,
  TraceStep,
  StrategyEntry,
  UnknownCode,
  Value,
} from '../../contract'
import { MODEL_SCHEMA } from '../../contract'
import { freshness, resolveQuote } from '../../shared/anchor'
import { asOf, freshnessOf, isFor, onStalePage, PROPOSAL_WAITING, resolverLimits, type Caller, type PageInfo } from '../resolvers/review'
import { schemaErrors } from '../schema'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import { listAll, type KvStore } from '../store/kv'

export interface ActionDeps {
  kv: KvStore
  engine: Engine
  pageInfo(pageId: string): Promise<PageInfo | null>
  /** The page's plain text (src/shared/anchor.ts adfToText of its body), or null if it could not be read: then no action runs. */
  pageText(pageId: string): Promise<string | null>
  now(): string
  /** Milliseconds from a monotonic clock, for the one time budget a call shares. */
  ms(): number
}

const MAX_CARDS = 40
const MAX_INPUT = 100_000
/**
 * The shape of each card kind, as model.schema.json defines it, for errors the agent can act on (Fable pass F1).
 * Expr is { lit } | { var } | { param } | { field } | { now: true } | { op, args: [Expr, ...] }.
 */
export const CARD_SHAPES: Record<string, string> = {
  param: '{"id":"keyRetention","label":"Key retention (ticks)","value":99,"domain":[2,99]}',
  actor: '{"id":"client","label":"Checkout service"}',
  var: '{"id":"charges","label":"Charges made","scope":"provider","type":{"kind":"int","min":0,"max":2},"init":0,"readers":[],"writers":[],"durable":true}',
  message: '{"id":"pay","label":"Payment request","from":"client","to":"provider","fields":[],"maxDelay":{"lit":1}}',
  timer: '{"id":"payTimer","label":"Payment timer","actor":"client"}',
  transition:
    '{"id":"charge","label":"Charge the card","actor":"provider","trigger":{"on":"receive","message":"pay"},"guard":{"lit":true},"effects":[{"set":"charges","to":{"op":"add","args":[{"var":"charges"},{"lit":1}]}},{"send":"ok"}]}',
  decision: '{"id":"onTimeout","label":"On timeout: retry or stop?","actor":"client","options":["retry","stop"]}',
  requirement: '{"id":"oneCharge","label":"At most one charge","kind":"safety","predicate":{"op":"le","args":[{"var":"charges"},{"lit":1}]}}',
}
/**
 * A draft-cards refusal: the answer for the agent, and one line in the developer logs with the refusal kind, the schema
 * path (list and index, as /requirements/0), the card kind and the engine's validation codes only; never a quote, card content, a page id or an
 * account id (coord, 18 Dec). Rovo does not show the agent's failed calls, so this is how a refusal can be read.
 */
function refused(kind: string, error: string, where: { path?: string; cardKind?: string; codes?: string[] } = {}): ActionError {
  const cardKind = where.cardKind && Object.hasOwn(LISTS_FOR_LOG, where.cardKind) ? where.cardKind : undefined
  // The engine's validation codes are fixed upper-case names (UNKNOWN_REF, WRITE_ACCESS); anything else is left out.
  const codes = [...new Set((where.codes ?? []).filter((c) => /^[A-Z_]{1,40}$/.test(c)))].slice(0, 5)
  console.warn(JSON.stringify({ event: 'draft-cards-refused', kind, ...(where.path ? { path: where.path } : {}), ...(cardKind ? { cardKind } : {}), ...(codes.length ? { codes } : {}) }))
  return { error }
}
const SOURCE_SHAPE = 'Each card may carry "source":[{"quote":"<a sentence copied exactly from the page>"}].'

const LISTS_FOR_LOG: Record<string, true> = { param: true, actor: true, var: true, message: true, timer: true, transition: true, decision: true, requirement: true }
const LISTS = { param: 'params', actor: 'actors', var: 'vars', message: 'messages', timer: 'timers', transition: 'transitions', decision: 'decisions', requirement: 'requirements' } as const

const unknownOf = (u?: { code: UnknownCode; detail: string }) => (u ? { unknown: { code: u.code, detail: u.detail } } : {})

function cardsOf(m: Model): Card[] {
  return Object.values(LISTS).flatMap((list) => m[list] as Card[])
}

/** "Order phase is waiting, Requests sent is 1": the values an actor sees, by their cards' labels. */
function snapshot(model: Model, vals: Record<string, Value>): string {
  const label = new Map(cardsOf(model).map((c) => [c.id, c.label]))
  return Object.entries(vals)
    .map(([k, v]) => `${label.get(k) ?? k} is ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)}`)
    .join(', ')
}

const MAX_CHOICES = 20
const MAX_PAGE_TEXT = 40_000

/**
 * Each choice with what the actor sees when it makes it, so a conditional rule reads as one (review 18 Dec). When two
 * choices share those values, the choice depends on what the actor saw earlier, so that goes with it (coord, 18 Dec).
 * At most 20, with the count of the rest.
 */
function choicesOf(model: Model, strategy: StrategyEntry[]): Pick<FindPolicyOutput['actors'][number], 'choices' | 'moreChoices'> {
  const label = new Map(cardsOf(model).map((c) => [c.id, c.label]))
  const all = [...new Map(strategy.map((e) => { const when = snapshot(model, e.before); return [`${e.decision}:${e.choose}:${when}`, { e, when }] })).values()]
  const options = new Map<string, Set<string>>()
  for (const { e, when } of all) options.set(`${e.decision}:${when}`, (options.get(`${e.decision}:${when}`) ?? new Set()).add(e.choose))
  const choices = all.slice(0, MAX_CHOICES).map(({ e, when }) => ({
    decision: e.decision,
    choose: e.choose,
    when,
    ...(options.get(`${e.decision}:${when}`)!.size > 1 ? { seen: e.observation.map((ev) => `At tick ${ev.at}: ${label.get(ev.transition) ?? ev.transition}`) } : {}),
  }))
  return { choices, ...(all.length > MAX_CHOICES ? { moreChoices: all.length - MAX_CHOICES } : {}) }
}

/** Each step's caption and the sentences its cards (or, for crash, pause, resume and recovered, its actor) quote. */
function captioned(model: Model, steps: TraceStep[]): CaptionedStep[] {
  const byId = new Map(cardsOf(model).map((c) => [c.id, c]))
  return steps.map((st) => {
    const ids = st.cards.length ? st.cards : st.actor ? [st.actor] : []
    return { caption: st.text, quotes: [...new Set(ids.flatMap((id) => byId.get(id)?.source?.map((s) => s.quote) ?? []))] }
  })
}

/** The design a blank page's drafted cards go into: no cards, horizon 8 and a fault budget of 1, as in the sample. */
export function blankModel(pageId: string, title: string): Model {
  return {
    schema: MODEL_SCHEMA,
    id: `page-${pageId}`,
    title,
    horizon: 8,
    params: [],
    actors: [],
    vars: [],
    messages: [],
    timers: [],
    transitions: [],
    decisions: [],
    requirements: [],
    faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [] },
  }
}

export function createActions(d: ActionDeps) {
  async function limits() {
    return resolverLimits((await d.kv.get<Settings>(keys.settings))?.limits)
  }

  /** Page permission, the stored model, and the model with stale cards set to draft. */
  async function load(input: ActionInput): Promise<ActionError | { pageId: string; page: PageInfo; rec: ModelRecord; model: Model; stale: string[] }> {
    const pageId = input.pageId
    const ask = 'Open a design page and ask there, or give me the page id.'
    if (!pageId) return { error: ask }
    // A given id may be one the model made up (seen on the demo site): say what it is, not that access was refused.
    if (input.pageGiven && !isPageId(pageId)) return { error: `That is not a Confluence page id; it is the number in the page address. ${ask}` }
    const page = isPageId(pageId) ? await d.pageInfo(pageId) : null
    if (!page) return { error: input.pageGiven ? `Page ${pageId} does not exist, or you cannot see it. ${ask}` : 'You cannot read this page.' }
    const rec = await d.kv.get<ModelRecord>(keys.model(pageId))
    if (!rec) return { error: 'This page has no review yet; open the Counterplay macro on the page to build one.' }
    const text = await d.pageText(pageId)
    if (text === null) return { error: 'The page text could not be read just now; try again.' }
    const hash = d.engine.hashModel(rec.model)
    const f = freshness({ resultModelHash: hash, storedModelHash: hash, model: rec.model, pageText: text })
    return { pageId, page, rec, model: f.model, stale: f.staleCardIds }
  }

  /**
   * draft-cards also works on a page with no review yet (coord ruling 17 Dec): the cards then go onto an empty base,
   * stored with the proposal; the first save starts the review. Every other action still needs a review.
   */
  async function draftTarget(input: ActionInput): Promise<ActionError | { pageId: string; page: PageInfo; model: Model; revision: number; base?: Model }> {
    const loaded = await load(input)
    if (!('error' in loaded)) return { pageId: loaded.pageId, page: loaded.page, model: loaded.rec.model, revision: loaded.rec.revision }
    const pageId = input.pageId
    if (!pageId || !isPageId(pageId) || (await d.kv.get(keys.model(pageId)))) return loaded
    const page = await d.pageInfo(pageId)
    if (!page) return loaded
    const base = blankModel(pageId, page.title)
    return { pageId, page, model: base, revision: 0, base }
  }

  /** A stored result is current when it was computed for the stored model and every quote still resolves. */
  function isCurrent(stored: { modelHash: string; provisional?: boolean } | undefined, ctx: { rec: ModelRecord; stale: string[] }) {
    return isFor(stored, freshnessOf(d.engine, ctx.rec.model)) && ctx.stale.length === 0
  }

  return {
    async checkDesign(input: ActionInput, _caller: Caller): Promise<CheckDesignOutput | ActionError> {
      const ctx = await load(input)
      if ('error' in ctx) return ctx
      const lim = await limits()
      const r = d.engine.check(ctx.model, lim)
      const violated = r.requirements.find((q) => q.status === 'VIOLATED' && q.trace)
      const labels = new Map(ctx.model.requirements.map((q) => [q.id, q.label]))
      return {
        verdict: r.verdict,
        current: ctx.stale.length === 0,
        staleCards: ctx.stale,
        requirements: r.requirements.map((q) => ({ id: q.id, label: labels.get(q.id) ?? q.id, status: q.status })),
        ...(violated ? { trace: { requirement: violated.id, steps: captioned(ctx.model, violated.trace!.steps) } } : {}),
        ...unknownOf(r.unknown),
        bounds: { actors: ctx.model.actors.length, faultBudget: ctx.model.faults.budget, horizon: ctx.model.horizon, states: r.stats.states },
        limits: lim,
      }
    },

    async findPolicy(input: FindPolicyInput, _caller: Caller): Promise<FindPolicyOutput | ActionError> {
      const ctx = await load(input)
      if ('error' in ctx) return ctx
      const deciders = ctx.model.actors.map((a) => a.id).filter((a) => ctx.model.decisions.some((x) => x.actor === a))
      if (input.actor !== undefined && !deciders.includes(input.actor)) return { error: `${input.actor} owns no decision in this design.` }
      const lim = await limits()
      const start = d.ms()
      let elapsed = 0
      const actors: FindPolicyOutput['actors'] = []
      for (const actor of input.actor !== undefined ? [input.actor] : deciders) {
        if (elapsed >= lim.maxMs) {
          actors.push({ actor, verdict: 'UNKNOWN', unknown: { code: 'TIME_LIMIT', detail: 'Not reached within the time budget of this call; ask for this actor alone.' } })
          continue
        }
        const r = d.engine.solve(ctx.model, actor, { ...lim, maxMs: lim.maxMs - elapsed })
        elapsed = d.ms() - start
        const p = r.proof
        actors.push({
          actor,
          verdict: r.verdict,
          ...(r.strategy ? choicesOf(ctx.model, r.strategy) : {}),
          ...(p?.kind === 'dilemma'
            ? {
                dilemma: {
                  decision: p.decision,
                  at: p.trigger.at,
                  options: p.options.map((o) => ({
                    option: o.option,
                    history: captioned(ctx.model, o.history.steps),
                    outcome: o.outcome.kind === 'violation' ? captioned(ctx.model, o.outcome.trace.steps.slice(o.history.steps.length)) : [],
                    ...(o.outcome.kind === 'violation' ? { violates: o.outcome.trace.requirement } : { later: true as const }),
                  })),
                },
              }
            : {}),
          ...(p?.kind === 'unavoidable' ? { unavoidable: { requirement: p.trace.requirement, steps: captioned(ctx.model, p.trace.steps) } } : {}),
          ...unknownOf(r.unknown),
        })
      }
      return { current: ctx.stale.length === 0, actors }
    },

    async breakFix(input: ActionInput, _caller: Caller): Promise<BreakFixOutput | ActionError> {
      const ctx = await load(input)
      if ('error' in ctx) return ctx
      const r = d.engine.attack(ctx.model, await limits())
      const smallest = r.attacks.find((a) => a.id === r.smallest)
      const note =
        r.verdict === 'BROKEN'
          ? 'A weakening the design does not rule out broke it; the smallest one is shown.'
          : r.verdict === 'SURVIVED'
            ? 'The design survived every attack listed. This is not a proof that it is correct.'
            : `No verdict: ${r.unknown?.detail ?? 'the attack did not finish.'}`
      return {
        verdict: r.verdict,
        ...(smallest?.trace ? { smallest: { label: smallest.label, requirement: smallest.trace.requirement, steps: captioned(ctx.model, smallest.trace.steps) } } : {}),
        tried: r.attacks.map((a) => ({ label: a.label, verdict: a.verdict })),
        note,
        ...unknownOf(r.unknown),
      }
    },

    async explainTrace(input: ActionInput, _caller: Caller): Promise<ExplainTraceOutput | ActionError> {
      const ctx = await load(input)
      if ('error' in ctx) return ctx
      const stored = await d.kv.get<CheckResult>(keys.result(ctx.pageId, 'check'))
      if (!stored) return { error: 'No stored result yet: one is stored when the review on the page is saved. Call check-design to get the trace now.' }
      return {
        current: isCurrent(stored, ctx),
        verdict: stored.verdict,
        ...unknownOf(stored.unknown),
        traces: stored.requirements.filter((q) => q.trace).map((q) => ({ requirement: q.id, steps: captioned(ctx.rec.model, q.trace!.steps) })),
      }
    },

    async listRegressions(input: ActionInput, _caller: Caller): Promise<ListRegressionsOutput | ActionError> {
      const ctx = await load(input)
      if ('error' in ctx) return ctx
      const stored = await d.kv.get<CheckResult>(keys.result(ctx.pageId, 'check'))
      const regs = (await listAll<Regression>(d.kv, keys.regressionPrefix(ctx.pageId))).map((x) => x.value)
      const f = freshnessOf(d.engine, ctx.rec.model)
      return {
        current: isCurrent(stored, ctx),
        regressions: regs
          .map((g) => asOf(g, f))
          // Section 8, as in the review and the Jira panel: a sentence the design relies on changed, so nothing reads Guarded.
          .map((g) => (ctx.stale.length ? onStalePage(g) : g))
          .map((g) => ({ title: g.title, requirement: g.requirement, status: g.status, ...(g.statusDetail ? { statusDetail: g.statusDetail } : {}) })),
      }
    },

    /**
     * The page's title and plain text, as the caller, so the agent drafts from the page itself (T-016 run 1, 18 Dec).
     * Works on a page with no review; the text is the one quotes are matched against, capped at 40,000 characters.
     */
    async readPage(input: ActionInput, _caller: Caller): Promise<ReadPageOutput | ActionError> {
      const pageId = input.pageId
      const ask = 'Open a design page and ask there, or give me the page id.'
      if (!pageId) return { error: ask }
      if (input.pageGiven && !isPageId(pageId)) return { error: `That is not a Confluence page id; it is the number in the page address. ${ask}` }
      const page = isPageId(pageId) ? await d.pageInfo(pageId) : null
      if (!page) return { error: 'You cannot read this page.' }
      const text = await d.pageText(pageId)
      if (text === null) return { error: 'The page text could not be read just now; try again.' }
      if (text.length <= MAX_PAGE_TEXT) return { pageId, title: page.title, version: page.version, text }
      return {
        pageId, title: page.title, version: page.version, text: text.slice(0, MAX_PAGE_TEXT), truncated: true,
        note: 'This is the first 40,000 characters of the page; draft only from what is here.',
      }
    },

    /** Proposes cards as drafts beside the model (ADR-012); the user confirms them one by one in the review. */
    async draftCards(input: DraftCardsInput, caller: Caller): Promise<DraftCardsOutput | ActionError> {
      const ctx = await draftTarget(input)
      if ('error' in ctx) return refused('no-page', ctx.error)
      if (!ctx.page.canEdit) return refused('read-only', 'You cannot edit this page, so you cannot propose cards for it.')
      if (await d.kv.get(keys.proposal(ctx.pageId))) return refused('proposal-waiting', PROPOSAL_WAITING)
      if (typeof input.cards !== 'string') return refused('no-cards', 'No cards were given: send them as one JSON list in the cards input.')
      if (input.cards.length > MAX_INPUT) return refused('too-large', 'The proposed cards are too large (over 100,000 characters).')
      let parsed: unknown
      try {
        parsed = JSON.parse(input.cards)
      } catch {
        return refused('not-json', 'The cards are not valid JSON.')
      }
      if (!Array.isArray(parsed)) return refused('not-list', 'The cards must be a list of proposed cards: [{ kind, op, card }].')
      if (parsed.length === 0) return refused('empty', 'No cards were proposed.')
      if (parsed.length > MAX_CARDS) return refused('too-many', `At most ${MAX_CARDS} cards can be proposed at once.`)

      // The agent may give only the quote: occurrence and pageVersion come from the page (Fable pass F1).
      let pageText: string | null | undefined
      for (const item of parsed as { card?: { source?: unknown } }[]) {
        const sources = item?.card?.source
        if (!Array.isArray(sources)) continue
        for (const ref of sources as { quote?: unknown; occurrence?: unknown; pageVersion?: unknown }[]) {
          if (!ref || typeof ref.quote !== 'string') continue
          if (ref.occurrence === undefined) {
            if (pageText === undefined) pageText = await d.pageText(ctx.pageId)
            if (pageText === null) return refused('page-text-unread', 'The page text could not be read just now, so the quotes cannot be placed; try again.')
            if (!resolveQuote(pageText, { quote: ref.quote, occurrence: 0 })) return refused('quote-not-on-page', `The quote ${JSON.stringify(ref.quote)} is not on the page; copy the sentence exactly as the page has it.`)
            ref.occurrence = 0
          }
          if (ref.pageVersion === undefined) ref.pageVersion = ctx.page.version
        }
      }

      const merged = structuredClone(ctx.model)
      const cards: ProposedCard[] = []
      const seen = new Set<string>()
      for (const item of parsed as { kind?: unknown; op?: unknown; card?: { id?: unknown } }[]) {
        const list = typeof item?.kind === 'string' && Object.hasOwn(LISTS, item.kind) ? LISTS[item.kind as keyof typeof LISTS] : undefined
        if (!list) return refused('unknown-kind', `Unknown card kind ${JSON.stringify(item?.kind)}; use one of ${Object.keys(LISTS).join(', ')}.`)
        if (item.op !== 'add' && item.op !== 'replace') return refused('unknown-op', `Unknown op ${JSON.stringify(item.op)}; use add or replace.`, { cardKind: item.kind as string })
        const id = item.card?.id
        if (typeof id !== 'string') return refused('no-id', 'Every proposed card needs an id.', { cardKind: item.kind as string })
        if (seen.has(id)) return refused('duplicate-id', `The card ${id} appears twice in these cards; propose each card once.`, { cardKind: item.kind as string })
        seen.add(id)
        const target = merged[list] as Card[]
        const at = target.findIndex((c) => c.id === id)
        if (item.op === 'add' && cardsOf(merged).some((c) => c.id === id)) return refused('id-exists', `A card ${id} already exists; propose it with op replace.`, { cardKind: item.kind as string })
        if (item.op === 'replace' && at < 0) return refused('no-replace-target', `There is no ${item.kind} ${id} to replace.`, { cardKind: item.kind as string })
        const card = { ...(item.card as Card), status: 'draft' as const }
        if (item.op === 'replace') target[at] = card
        else target.push(card)
        cards.push({ kind: item.kind, op: item.op, card } as ProposedCard)
      }
      const problems = schemaErrors(merged)
      const invalid = problems.length ? [] : d.engine.validate(merged).filter((x) => x.severity === 'error')
      problems.push(...invalid.map((x) => x.message))
      if (problems.length) {
        // Say the shape of the first kind that failed, so the next try can fix it (Fable pass F1).
        const firstPath = /^(\/\w+\/\d+)/.exec(problems[0] ?? '')?.[1]
        const list = problems.map((x) => /^\/(\w+)\//.exec(x)?.[1]).find((l) => l && Object.values(LISTS).includes(l as never))
        const kind = list ? Object.keys(LISTS).find((k) => LISTS[k as keyof typeof LISTS] === list) : undefined
        const shape = kind ? ` A ${kind} card looks like ${CARD_SHAPES[kind]}. ${SOURCE_SHAPE}` : ''
        return refused('invalid-design', `The proposed cards do not make a valid design: ${problems.slice(0, 5).join('; ')}.${shape}`, { path: firstPath, cardKind: kind, codes: invalid.map((x) => x.code) })
      }

      const proposal: Proposal = {
        pageId: ctx.pageId,
        cards,
        basedOnRevision: ctx.revision,
        ...(ctx.base ? { base: ctx.base } : {}),
        source: 'agent',
        createdAt: d.now(),
        createdBy: caller.accountId,
      }
      // failIfExists: of two drafts at the same moment, one is stored and the other told a proposal waits (finding D).
      if (!(await d.kv.set(keys.proposal(ctx.pageId), proposal, { failIfExists: true }))) return refused('proposal-waiting', PROPOSAL_WAITING)
      return { proposed: cards.length, awaitingConfirmation: true }
    },
  }
}
