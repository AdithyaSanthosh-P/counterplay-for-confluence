# Counterplay engine contract (v1)

Status: **frozen**, 16 December 2026 (task T-001): the engine and the independent oracle both reproduce the worked example in section 9 and agree on the history-merging trap (`npm run contract:example`). From now on this file changes only as section 10 says. CR-008 (an env transition that would change nothing does not happen) was ruled by coord on 16 December 2026 and is applied; no item is open.

Review history: a Codex adversarial review on 15 December 2026 confirmed every verdict and step count in section 9 by exhaustive enumeration, found one false-pass hole (state merging that ignored observation history; fixed in section 3) and 21 ambiguities (resolved in place below).

This file is the only thing the three lanes share. The engine lane implements it, the UI lane renders its outputs from fixture files, and the test lane writes an independent brute-force oracle **from this file alone**, without reading engine code. If two careful readers could implement a rule differently, that is a bug in this file: raise a change request, do not guess.

Nothing here depends on Forge. The engine is plain TypeScript with no I/O, no randomness, no clock reads inside the verdict path, and no LLM.

## 1. Cards and the model

A design is a set of **cards**. Every element of the model below is a card and carries the same metadata:

```ts
interface Card {
  id: string            // ^[a-z][A-Za-z0-9_]*$ , unique across the whole model
  label: string         // author's own noun, shown in the UI and in captions
  note?: string
  status: 'draft' | 'confirmed'
  source?: SourceRef[]  // sentences this card was read from
}
interface SourceRef { quote: string; occurrence: number; pageVersion: number }
```

`quote` is an exact substring of the page's plain text; `occurrence` is its 0-based index among identical substrings. A card whose quote no longer resolves on the current page version is **stale** (section 8).

```ts
interface Model {
  schema: 'counterplay.model/1'
  id: string
  title: string
  horizon: number                 // last clock value, 1..12
  params: Param[]
  actors: Actor[]
  vars: Var[]
  messages: MessageType[]
  timers: Timer[]
  transitions: Transition[]
  decisions: Decision[]
  faults: FaultModel
  requirements: Requirement[]
}

type Value = boolean | number | string        // bool, int, enum member
type Type =
  | { kind: 'bool' }
  | { kind: 'int'; min: number; max: number } // inclusive, max - min <= 16
  | { kind: 'enum'; values: string[] }        // 2..8 members

interface Param extends Card { value: number; domain?: number[] }   // int constant; domain lists the alternatives "Break my fix" may try
interface Actor extends Card {}
interface Var extends Card {
  scope: string            // an actor id, or 'shared'
  type: Type
  init: Value
  readers: string[]        // actor ids that may read it; the scope actor is always a reader
  writers: string[]        // actor ids that may write it; the scope actor is always a writer
  durable: boolean         // false: reset to init when the scope actor crashes ('shared' vars are always durable)
}
interface MessageType extends Card {
  from: string; to: string
  fields: { name: string; type: Type }[]
  maxDelay: Expr           // int, may read params only, result 0..4
}
interface Timer extends Card { actor: string }
interface Transition extends Card {
  actor: string
  trigger:
    | { on: 'internal' }               // fires as soon as its guard holds (urgent)
    | { on: 'env' }                    // may fire whenever its guard holds (not urgent)
    | { on: 'receive'; message: string }
    | { on: 'timeout'; timer: string }
    | { on: 'restart' }                // fires once after a crash of the actor
  guard: Expr                          // bool
  effects: Effect[]
}
type Effect =
  | { set: string; to: Expr }
  | { send: string; fields?: Record<string, Expr> }
  | { startTimer: string; after: Expr }   // int >= 0
  | { cancelTimer: string }
interface Decision extends Card {
  actor: string
  options: string[]        // >= 2 transition ids, same actor, same trigger
  policy?: Policy          // the adopted choice rule, if any (section 5.4)
}
interface FaultModel {
  budget: number           // 0..2 faults per execution
  lose: string[]           // message type ids that may be lost
  duplicate: string[]      // message type ids that may be duplicated
  crash: string[]          // actor ids that may crash and restart
  pause: { actor: string; maxTicks: number }[]   // actor may freeze for up to maxTicks (1..4)
}
type Requirement = Card & (
  | { kind: 'safety'; predicate: Expr }                  // must hold in every reachable state
  | { kind: 'completion'; predicate: Expr; by?: number } // must hold at the end of instant `by` (default: horizon)
)
```

### Expressions

```ts
type Expr =
  | { lit: Value }
  | { var: string }
  | { param: string }
  | { field: string }      // payload field of the message being received; receive transitions only
  | { now: true }          // the clock, int
  | { op: 'not'; args: [Expr] }
  | { op: 'and' | 'or'; args: Expr[] }                       // 1 or more args
  | { op: 'eq' | 'ne'; args: [Expr, Expr] }                  // any one type
  | { op: 'lt' | 'le' | 'gt' | 'ge'; args: [Expr, Expr] }    // int
  | { op: 'add' | 'sub' | 'min' | 'max'; args: [Expr, Expr] }// int
  | { op: 'ite'; args: [Expr, Expr, Expr] }
```

Every number in a model is a safe integer. Arithmetic is on mathematical integers; an intermediate value outside the safe-integer range is a range error. A `set` whose value falls outside the variable's range, a `send` whose field value falls outside the field's type, or a timer `after` below 0, is a **range error** (section 6).

### Canonical JSON and hashes

Wherever this file says "canonical JSON": object keys sorted by UTF-16 code unit, no insignificant whitespace, integers in plain decimal, strings escaped as `JSON.stringify` does, absent optional properties omitted, arrays in their given order. A hash is the lowercase hex SHA-256 of that text encoded as UTF-8.

## 2. Validation

`validate(model)` returns diagnostics; any diagnostic of severity `error` means no verdict other than `UNKNOWN / INVALID_MODEL`.

Errors:
- duplicate or malformed ids; unknown references; type errors in any expression or effect; any number that is not a safe integer; an `init` outside its type; an empty param `domain`; a pause entry for an unknown actor or with `maxTicks` outside 1..4; a policy that names a transition outside its decision's options.
- size: more than 4 actors, 24 vars, 8 message types, 6 timers, 40 transitions, 4 decisions, 8 requirements; horizon outside 1..12.
- any bound stated in section 1: an int type with `min > max` or `max - min > 16`; an enum with fewer than 2 or more than 8 members, or with a repeated member; a `maxDelay` whose value is outside 0..4; a fault `budget` outside 0..2; a decision with fewer than 2 options.
- a safety requirement that has a `by`.
- (CR-006) a `schema` other than `counterplay.model/1`; a card `status` other than `draft` or `confirmed`; an actor listed twice in `faults.pause`; a model with no requirements (code `NO_REQUIREMENTS`); `faults`, or any of its lists, missing.

These are the only size and range limits. The JSON Schema in `src/contract/model.schema.json` checks shape and the limits it can express; `validate` checks all of them, so the two never disagree about a model the schema accepts.
- a transition's guard or effect expressions read a variable its actor is not a reader of, or `set` a variable its actor is not a writer of. Requirement predicates may read every variable.
- `field` used outside a receive transition, or naming a field the message type lacks.
- `send` of a message type whose `from` is not the transition's actor, or with missing or extra fields.
- timer effects on a timer owned by another actor.
- two `set` effects on one variable in one transition.
- a decision whose options differ in actor or trigger, or a transition listed in two decisions.
- a completion `by` greater than the horizon, or below 0.
- a receive transition whose actor is not the message type's `to`; a timeout transition on a timer its actor does not own.
- two fields with the same name in one message type; a decision that lists the same option twice.

Warnings (verdicts still produced) are static: judged on the model's text, never on exploration (CR-005). Exactly these: a receive transition for a message type that no `send` effect sends; a timeout transition for a timer that no `startTimer` effect starts; a restart transition of an actor not in `faults.crash`; a guard that is literally `{ lit: false }`.

## 3. State

```ts
interface State {
  now: number                                  // 0..horizon
  vals: Record<string, Value>
  timers: Record<string, number | null>        // expiry instant, or null when not running
  inflight: { type: string; fields: Record<string, Value>; sentAt: number }[]   // multiset
  paused: Record<string, number | null>        // instant the pause began, or null
  recovering: Record<string, boolean>
  faultsUsed: number
}
```

Initial state: `now = 0`, every var at `init`, no timers, nothing in flight, nobody paused or recovering, `faultsUsed = 0`.

Two in-flight messages with equal type, fields and `sentAt` are interchangeable. A state's canonical form sorts `inflight` (by type, then `sentAt`, then the JSON of `fields` with keys sorted) and sorts every record by key. Two states are the same state when their canonical forms are equal.

More than 4 messages in flight is an **overflow** (section 6).

### Exploration nodes

A `State` is the physical state. What the operations explore are **nodes**: a state together with the observation history (section 5.3) of every *tracked* actor. The tracked actors are the actor being solved for, and every actor that owns a decision with a `table` policy. Two nodes are the same node only when their states are the same **and** every tracked actor's history is the same. Merging nodes that differ only in a tracked history is forbidden: it can hide a violation, because a table policy and a strategy both choose by history.

With no tracked actors (plain `check` with no table policy) a node is just a state.

## 4. Steps

In state `s` the following steps may exist. "Actor `a` is active" means `a` is not paused.

| Step | Enabled when | Effect | Urgent |
|---|---|---|---|
| `act(t)` | `t` is internal, its actor is active and not recovering, guard true | apply `t` | yes |
| `env(t)` | `t` is env, its actor is active and not recovering, guard true, and, when `t` is standalone (in no decision), applying `t` would change the state | apply `t` | no |
| `timeout(t)` | `t` is a timeout transition for timer `k`, actor active and not recovering, `timers[k] != null`, `now >= timers[k]`, guard true | clear `k`, then apply `t` | yes |
| `expire(k)` | `timers[k] != null`, `now >= timers[k]`, owner active and not recovering, and no `timeout(t)` for `k` is enabled | clear `k` | yes |
| `deliver(m, t)` | `m` in flight, recipient active and not recovering, `t` is a receive transition for `m.type` whose guard is true with `m.fields` bound | remove one `m`, apply `t` | only if `now - m.sentAt >= maxDelay(m.type)` |
| `ignore(m)` | `m` in flight, recipient active and not recovering, and no `deliver(m, t)` is enabled | remove one `m` | same as deliver |
| `recover(t)` | `recovering[a]`, `a` active, `t` is a restart transition of `a`, guard true | `recovering[a] = false`, apply `t` | yes |
| `recovered(a)` | `recovering[a]`, `a` active, no `recover(t)` enabled | `recovering[a] = false` | yes |
| `resume(a)` | `paused[a] != null` | `paused[a] = null` | only if `now - paused[a] >= maxTicks(a)` |
| `lose(m)` | `faultsUsed < budget`, `m` in flight, `m.type` in `faults.lose` | remove one `m`, `faultsUsed += 1` | no |
| `duplicate(m)` | `faultsUsed < budget`, `m` in flight, `m.type` in `faults.duplicate` | add one more `m` (same `sentAt`), `faultsUsed += 1` | no |
| `crash(a)` | `faultsUsed < budget`, `a` in `faults.crash`, `a` active (it may already be recovering) | reset every non-durable var with scope `a` to `init`; clear `a`'s timers; `recovering[a] = true`; `faultsUsed += 1` | no |
| `pause(a)` | `faultsUsed < budget`, `a` has a pause entry, `a` active | `paused[a] = now`, `faultsUsed += 1` | no |
| `tick` | `now < horizon` and no urgent step is enabled | `now += 1` | no |

Applying a transition `t` (with payload `m.fields` for receive) is one atomic step with no intermediate state:
1. Consume the trigger: remove the message, clear the timer, or clear `recovering`.
2. Evaluate every expression in `t.effects` against the state as it stands after step 1.
3. Apply all `set` effects together.
4. Append `send` effects in listed order, each with `sentAt = now`.
5. Apply timer effects in listed order: `startTimer k after n` sets `timers[k] = now + n` (restarting it if running); `cancelTimer k` sets it to null.

Guards are always evaluated on the state before step 1, with the payload bound.

**Who picks what.** A *trigger occurrence* is: an expired timer; an in-flight message; or, for internal, env and restart triggers, the transition itself, except that all enabled options of one decision count as a single occurrence. For an occurrence, the enabled transitions split into *standalone* transitions (in no decision) and *decisions* with at least one enabled option. The adversary picks the occurrence, and then either a standalone transition or a decision. When it picks a decision, the owning actor's choice among that decision's enabled options is made as section 5 says for the operation in hand. `expire`, `ignore` and `recovered` exist only when **no** transition at all is enabled for the occurrence, judged on guards alone, before any policy is consulted.

Notes that follow from the table and are stated to remove doubt:
- Urgency does exactly one thing: while any urgent step is enabled, `tick` is not. It gives no priority among the other steps; every enabled step, fault steps included, stays available.
- A step that is not enabled is never urgent.
- Message order is not preserved. Any in-flight message may be delivered at any instant up to its `maxDelay`. A design that needs ordering must carry sequence numbers in its own state.
- A message with `maxDelay` 0 must be delivered, ignored or lost before the clock advances.
- Steps of a paused actor are not enabled, so they are not urgent and do not hold the clock. Messages addressed to a paused or recovering actor wait, and its timers keep their expiry instants; once it is active and recovered, any that are overdue are urgent. `lose` and `duplicate` remain available throughout.
- A crash leaves in-flight messages untouched. An actor may be paused or crashed again while recovering; a second crash leaves one recovery owed, not two.
- Time is the one thing the adversary cannot stop: with eager actors and bounded delays, every execution reaches the horizon unless the model loops (section 6, `ZENO`).
- An env transition that would change nothing does not happen (CR-008). For a standalone env transition `t` whose guard is true in `s`: if applying `t` (steps 1 to 5) succeeds and produces the same state as `s` (section 3, physical state, histories ignored), `env(t)` is not enabled in `s`. It makes no successor, no trace step and no observation event, and it is not counted in stats. If applying `t` would overflow or raise a range error, or its guard raises one, section 6 applies unchanged. The rule covers standalone env transitions only. An env transition that is an option of a decision stays enabled on its guard alone, so every point of an information set keeps the same options (5.3); an option that changes nothing is a self-loop and is `ZENO`.

An **execution** is a sequence of steps from the initial state. A state is an **instant boundary** when no urgent step is enabled.

### Requirement semantics

- A safety requirement is **violated at** state `s` when its predicate is false in `s` (the initial state included).
- A completion requirement with deadline `by` is **violated at** `s` when `s.now == by`, `s` is an instant boundary, and its predicate is false in `s`. This is tested at every such state, including those reached by a fault injected at the boundary.
- States at which any requirement is violated have no successors (absorbing). The test is made when the state is created.

## 5. Operations

All operations are pure functions of their arguments. Given the same model and limits they return the same result on every machine.

```ts
validate(model): Diagnostic[]
check(model, limits?): CheckResult
solve(model, actor, limits?): SolveResult
attack(model, limits?): AttackResult
replay(model, schedule, requirementId): ReplayResult
hashModel(model): string     // SHA-256 hex of the canonical JSON of the model with `label`, `note`, `status` and `source` removed
```

### 5.1 Successor order

Wherever "first" or "shortest" is used, successors of a state are ordered: `act`, `timeout`, `expire`, `recover`, `recovered`, `deliver`, `ignore`, `env`, `resume`, `lose`, `duplicate`, `crash`, `pause`, `tick`. Within a kind: by declaration order of the transition (for `expire`, of the timer; for actor steps, of the actor), then by canonical order of the message. Search is first-in, first-out, and a node keeps the first predecessor that discovered it; "the shortest trace" means the one this produces.

### 5.2 `check`: the design as written

Explores every execution breadth-first. At a decision with no policy, and anywhere several transitions are enabled for one trigger, every enabled alternative is explored: an unstated choice is treated as the worst choice. For each decision with no policy that was reached with two or more options enabled, the result carries one `info` diagnostic with code `OPEN_DECISION` naming the decision card.

At a decision with a policy (5.4), only the option the policy names is explored. If the policy names no option, or names one that is not enabled, all enabled options of that decision are explored and a `POLICY_GAP` warning is added. A policy filters only its own decision's options: standalone transitions and other decisions for the same occurrence remain adversary choices. A `rules` policy whose `when` raises a range error names no option there, so the decision gets `POLICY_GAP` and all its enabled options are explored (CR-006).

Per requirement the result is `HOLDS`, `VIOLATED` (with the first violating state found in breadth-first order and the trace to it, which is a shortest one), or `UNKNOWN`. Overall verdict: `VIOLATED` if any requirement is violated; otherwise `UNKNOWN` if exploration was incomplete (section 6) or any card is `draft`; otherwise `HOLDS`.

With a `draft` card, a requirement found violated stays `VIOLATED` and every other requirement is `UNKNOWN`. The result's `unknown` (code and detail) is present exactly when the overall verdict is `UNKNOWN` or at least one requirement is `UNKNOWN`, so also on a `VIOLATED` result with an `UNKNOWN` requirement (CR-005, CR-009). When every requirement is `VIOLATED` nothing is unknown and there is no `unknown` field; a draft card still shows through `provisional: true` (CR-009).

A violation found before a limit was hit is still reported: counterexamples are always real executions of the model.

### 5.3 `solve`: is there any correct policy for this actor?

`solve(model, a)` treats the options of every decision owned by actor `a` as `a`'s moves and everything else (scheduling, delays, faults, the open decisions of other actors) as the adversary. Policies stored on `a`'s decisions are ignored; policies on other actors' decisions are followed as in `check`. It is unsupported (`UNKNOWN / UNSUPPORTED_SOLVE`) when `a` is in `faults.crash`.

**What `a` knows.** `a` remembers every step it took part in. Its observation history is the list of:

```ts
interface ObsEvent {
  at: number                               // clock at the step
  via: 'act' | 'env' | 'timeout' | 'deliver' | 'recover'
  transition: string                       // the transition that fired (for a decision: the chosen option)
  message?: { type: string; fields: Record<string, Value> }
  timer?: string
  before: Record<string, Value>            // values of the vars `a` may read, just before the step
  after: Record<string, Value>             // the same vars just after
}
```

`ignore` of a message addressed to `a`, `expire` of `a`'s timer and `recovered(a)` are not observed. `a` does not observe being paused.

The history records only steps in which a transition of `a` fired. `message` carries type and fields, never `sentAt`.

A **decision point** is a node at which the adversary has picked a decision `d` of `a` for some occurrence (section 4, "Who picks what"). Its **information set** is identified by exactly:

```ts
{ history: ObsEvent[]; decision: string; via: string; message?: { type: string; fields: Record<string, Value> }; timer?: string; at: number; before: Record<string, Value> }
```

All decision points with equal identifiers (compared as canonical JSON) are indistinguishable to `a`.

Because guards may read only what `a` may read, the same options are enabled at every point of an information set.

**Winning.** Defined by induction (the game graph is finite and acyclic once `ZENO` is excluded):
- A state where a requirement is violated is **lost**.
- An information set is **won** when some option, taken at every point in the set, leads only to states that are not lost. The first such option in the decision's `options` order is the one reported.
- A decision point is **lost** when its information set is not won.
- Any other state is **lost** when some adversary step from it leads to a lost state or a lost decision point; otherwise it is not lost. A state with no steps is not lost.

Verdicts:
- `STRATEGY_EXISTS`: the initial state is not lost. The result carries the strategy: every won information set reachable under it, with the option chosen.
- `NO_STRATEGY`: the initial state is lost. The result carries a proof (below).
- `UNKNOWN`: incomplete exploration, a draft card, or unsupported input.

**Proof of impossibility.** A tree:

```ts
type Proof =
  | { kind: 'unavoidable'; trace: Trace }      // the adversary wins before `a` gets any say
  | { kind: 'dilemma'
      decision: string
      observation: ObsEvent[]                  // what `a` has seen: identical in every history below
      trigger: { via: string; message?: object; timer?: string; at: number }
      before: Record<string, Value>            // what `a` can read at the moment of choice
      options: {
        option: string
        history: Trace                         // an execution reaching this information set
        outcome: { kind: 'violation'; trace: Trace } | { kind: 'later'; proof: Proof }
      }[] }                                    // one entry per enabled option
```

For each enabled option the proof gives one concrete history, indistinguishable from the others, in which that option fails: directly, or by leading to a later lost information set. Every `history` and `trace` is a complete execution from the initial state. In a nested dilemma, each history passes through the parent information set and takes the parent's option there; the histories may differ from the parent's in everything `a` cannot see. A proof is checkable by replaying its traces and comparing observation histories. A proof is `unavoidable` whenever some losing path from the initial state has no decision point of `a` on it, and such a path is preferred over any dilemma (CR-006). The set of distinct `history` values is the witness the UI shows ("two indistinguishable histories").

The claim is exactly: *no rule that maps what this actor observes to one of the listed options satisfies every requirement under the stated faults and delays.* It says nothing about options the model does not list.

### 5.4 Policies

```ts
type Policy =
  | { kind: 'rules'; rules: { when: Expr; choose: string }[] }   // first matching rule wins; `when` may read only the actor's readable vars and, for receive decisions, `field`
  | { kind: 'table'; entries: { key: string; choose: string }[] } // key = hash of the canonical JSON of the information-set identifier
```

`solve` always returns a `table` policy per decision. It also returns a `rules` policy for a decision when the strategy's choice there is a function of the `before` snapshot and message fields alone (so not of time or earlier history): one rule per distinct (snapshot, fields) pair among the reached information sets, in first-reached order, whose `when` is the `and` of `eq` tests over every readable var in declaration order, then every message field in declaration order; with nothing to test, `when` is `{ lit: true }`. Adopting a strategy means storing one of these on the decision card.

### 5.5 `attack`: Break my fix

Input: a model whose `check` verdict is `HOLDS`. The engine builds **mutants**, each a copy of the original model with exactly one change (changes never accumulate; policies are kept as they are). Within each group below, mutants follow declaration order. The groups, in order:
1. each param with a `domain`: every other value in the domain, in listed order;
2. each message type: `maxDelay + 1` (when the result is at most 4);
3. each message type not in `faults.lose`: add it; then the same for `faults.duplicate`;
4. first every crash mutant (each actor not in `faults.crash`: add it), then every pause mutant (each actor without a pause entry: add one with `maxTicks = 1`);
5. `faults.budget + 1` (when the result is at most 2). Mutants from 3 and 4 raise a budget of 0 to 1.

Each mutant is run through `check`. Result:

```ts
interface AttackResult {
  verdict: 'BROKEN' | 'SURVIVED' | 'UNKNOWN'
  attacks: { id: string; change: Mutation; label: string; verdict: 'HOLDS' | 'VIOLATED' | 'UNKNOWN'; trace?: Trace }[]
  smallest?: string      // id of the VIOLATED attack with the shortest trace; ties go to the earlier mutant
  stats: Stats
}
```

A violated mutant's `trace` is its shortest violating trace over all requirements, ties going to the requirement declared first.

`BROKEN` if any mutant is violated. `SURVIVED` if every mutant holds: the UI must list what was tried and never call this a proof. `UNKNOWN` otherwise. A mutant that fails validation counts as `UNKNOWN`. If no mutant can be built (every weakening above is already in the model), the result is `UNKNOWN` with `unknown.code` `NO_ATTACKS` and an `info` diagnostic `NO_ATTACKS`, never `SURVIVED` with nothing tried (CR-007).

### 5.6 `replay`: regression tests

A schedule is a trace reduced to its choices: `{ kind, actor?, transition?, timer?, message?: { type, fields, sentAt } }[]`. `replay` executes it step by step on the given model under `check` semantics, policies included: a step naming an option the decision's policy would not choose is not enabled.

- `REPRODUCED`: every step was enabled and the named requirement is violated at the final state.
- `NOT_REPRODUCED`: every step was enabled and the requirement is not violated there.
- `DIVERGED` (with the step index): a step was not enabled.

The result also carries `steps`, the steps executed, each a `TraceStep` with its captions and cards exactly as in a trace (5.7): all of them for `REPRODUCED` and `NOT_REPRODUCED`, and for `DIVERGED` those before the step that was not enabled. `final` is as before (CR-012).

### 5.7 Results

```ts
interface Trace {
  requirement: string
  steps: TraceStep[]
  final: State
}
interface TraceStep {
  i: number
  at: number                    // clock before the step
  kind: 'act' | 'env' | 'timeout' | 'expire' | 'deliver' | 'ignore' | 'recover' | 'recovered' | 'resume' | 'lose' | 'duplicate' | 'crash' | 'pause' | 'tick'
  actor?: string
  transition?: string
  decision?: string
  timer?: string
  message?: { type: string; fields: Record<string, Value>; sentAt: number }
  set: { var: string; from: Value; to: Value }[]
  sent: { type: string; fields: Record<string, Value> }[]
  cards: string[]               // ids of every card this step exercised: transition, message type, timer, vars written, decision
  text: string                  // caption built only from card labels and values, e.g. "Checkout service: payment timer fires → Retry"
}
interface Stats { states: number; steps: number; informationSets: number; longestTrace: number; ms: number }
interface CheckResult {
  schema: 'counterplay.result/1'
  engine: string                // engine version
  modelHash: string
  op: 'check'
  verdict: 'HOLDS' | 'VIOLATED' | 'UNKNOWN'
  provisional: boolean          // true when any card is draft
  requirements: { id: string; status: 'HOLDS' | 'VIOLATED' | 'UNKNOWN'; trace?: Trace }[]
  unknown?: { code: UnknownCode; detail: string; trace?: Trace }
  diagnostics: Diagnostic[]
  stats: Stats
  limits: Limits
}
interface SolveResult {          // same envelope, op: 'solve'
  verdict: 'STRATEGY_EXISTS' | 'NO_STRATEGY' | 'UNKNOWN'
  actor: string
  strategy?: { decision: string; observation: ObsEvent[]; trigger: object; choose: string }[]
  policies?: Record<string, Policy[]>   // per decision id
  proof?: Proof
}
interface Diagnostic { severity: 'error' | 'warning' | 'info'; code: string; cards: string[]; message: string }
```

**Typing.** `src/contract/result.ts` is the exact typing of this section. Where the blocks above are looser it decides: an `Execution` is `{ steps, final }` and a `Trace` is an execution plus the violated `requirement`; proof histories and `unknown.trace` are executions, since they violate nothing; `Mutation`, `Schedule`, `ReplayResult` and the information-set identifier are defined there; solve and attack results carry the same envelope as check results.

**`cards`**, each id once, in this order: the transition; its decision, if any; the message received or the timer fired; the variables written, in effect order; the message types sent, in order; the timers started or cancelled, in order. For `lose`, `duplicate` and `ignore`: the message type. For `expire`: the timer. For `crash`, `pause`, `resume` and `recovered`: nothing (the step's `actor` names the card). Params are not listed. A step's `actor` for `ignore` is the message's recipient, and for `expire` the timer's owner (CR-005).

**`text`**, from card labels only:

| Kind | Caption |
|---|---|
| `act`, `env` | `<actor>: <transition>` |
| `timeout` | `<actor>: <timer> fires → <transition>` |
| `expire` | `<actor>: <timer> fires, nothing to do` |
| `deliver` | `<actor>: receives <message> → <transition>` |
| `ignore` | `<actor>: ignores <message>` |
| `recover` | `<actor>: restarts → <transition>` |
| `recovered` | `<actor>: restarts` |
| `crash`, `pause`, `resume` | `<actor>: crashes`, `<actor>: pauses`, `<actor>: resumes` |
| `lose`, `duplicate` | `<message> is lost`, `<message> is duplicated` |
| `tick` | `Clock: <at> → <at + 1>` |

The oracle need not produce captions or `cards`; kill test 1 compares verdicts, statuses and trace lengths.

`ms` is the only field allowed to differ between runs, except that a run cut off by `TIME_LIMIT` may also differ in its counts. `states` counts distinct nodes created; `steps` counts successor computations; trace indices start at 0. `set` lists every variable whose value changed, including those reset by a crash.

## 6. Limits and Unknown

```ts
interface Limits {
  maxStates: number            // default 40,000 in the browser (CR-014), 50,000 in a resolver or action, 200,000 in the consumer
  maxInformationSets: number   // default 10,000 in the browser and in a resolver or action, 40,000 in the consumer
  maxMs: number                // default 5,000 in the browser (CR-015), 20,000 in a resolver or action, 600,000 in the consumer
}
type UnknownCode =
  | 'INVALID_MODEL'        // validation errors
  | 'DRAFT_CARDS'          // exploration finished with no violation, but a card is unconfirmed
  | 'NO_ATTACKS'           // attack could build no mutant: every weakening is already in the model (CR-007)
  | 'STATE_LIMIT' | 'INFORMATION_SET_LIMIT' | 'TIME_LIMIT'
  | 'INFLIGHT_OVERFLOW'    // some execution puts a 5th message in flight
  | 'RANGE_ERROR'          // some execution assigns outside a variable's range
  | 'ZENO'                 // some execution can loop without the clock advancing
  | 'UNSUPPORTED_SOLVE'
```

Rules:
- The time limit is checked between states, never inside one, so a result is either complete or `UNKNOWN`; machine speed can turn an answer into `UNKNOWN` but never change it.
- A step whose successor would overflow or raise a range error still counts when urgency is computed, but its successor is not created; the attempted step is recorded. The run continues, and if it ends without a violation the verdict is `UNKNOWN` with the trace to the offending step. In that trace (`unknown.trace` for `RANGE_ERROR` or `INFLIGHT_OVERFLOW`) the last step is the attempted one, which was not applied, and `final` is the last valid state, the one that step started from (CR-005).
- A guard whose evaluation raises a range error counts as enabled: it holds the clock as an urgent step would, and it suppresses `expire`, `ignore` and `recovered` like any enabled transition. It makes no successor, and the result is `RANGE_ERROR` (CR-005).
- A requirement predicate whose evaluation raises a range error at a state: that state gets no successors and the run reports `RANGE_ERROR`, so no requirement it could affect is reported `HOLDS` (CR-005).
- `and`, `or` and `ite` evaluate their arguments left to right and stop once the result is known, so an argument that is not evaluated raises nothing (CR-005).
- `ZENO` is judged on physical states, ignoring histories: if the graph of explored states has a cycle (every cycle lies within one instant, since the clock only rises), exploration is incomplete with code `ZENO`. An implementation that tracks histories must detect this on the state projection, not wait for the state limit. A standalone env transition that would leave the state unchanged is not a step (section 4, CR-008), so it makes no cycle. Every other cycle is `ZENO`, including one on which the clock could still advance (a message answered at once by the message that caused it; a flag that may flip on and off without limit). The author bounds such a loop with a counter or a guard.
- When exploration is incomplete for any reason, `check` keeps every concrete violation it found and reports the remaining requirements as `UNKNOWN`; `solve` returns `UNKNOWN` whatever it found, because an unexplored branch could hide either a winning option or a losing one.
- When several incomplete-exploration codes apply, report the first in this order: `INVALID_MODEL`, `UNSUPPORTED_SOLVE`, `RANGE_ERROR`, `INFLIGHT_OVERFLOW`, `ZENO`, `STATE_LIMIT`, `INFORMATION_SET_LIMIT`, `TIME_LIMIT`, `DRAFT_CARDS`, `NO_ATTACKS`.
- **No limit, error or unsupported feature ever yields `HOLDS`, `STRATEGY_EXISTS`, `NO_STRATEGY` or `SURVIVED`.**

The defaults were set from task T-004's measurements (CR-010): with them, every seed design answers in the browser well inside its limits, and in the browser the state limit binds before the time limit, so a result does not depend on how fast the machine is.

## 7. What the model deliberately leaves out

Stated so the UI can say it and no verdict overreaches:
- Clocks are perfect and shared. Clock skew is not modelled; pauses are.
- At most 2 faults per execution, at most 12 instants.
- Strategies are deterministic. "Works with high probability" is outside the claim.
- The deciding actor never forgets (it has a durable log) and cannot crash under `solve`.
- A design that can return to the same state within one instant is reported `UNKNOWN` (`ZENO`), even where the clock could still advance.
- A verdict is about the cards. Whether the cards say what the prose means is the author's confirmation, card by card.

## 8. Staleness

For a stored result `r` on page `p`:
- `CURRENT` when `r.modelHash` equals the hash of the stored model and every `SourceRef` of every card resolves on the page's current version.
- `NEEDS_RECONFIRM` otherwise. The cards whose quotes no longer resolve are set to `draft`, which by section 5.2 downgrades any `HOLDS`.

Resolving a quote is exact substring search on the page's plain text after collapsing whitespace runs to one space. Exactly (CR-004; implemented by `src/shared/anchor.ts`, which the UI and the backend both use):
- **Plain text** of a page body in Atlassian Document Format: text nodes in order; a hard break is a newline; a mention or status is its `text` attribute, an emoji its `text` (else `shortName`), an inline card its `url`; dates, extensions and media contribute nothing. Inline content is concatenated; blocks are separated by one newline, and a block with no text adds nothing. A quote may therefore span two blocks.
- **Whitespace** is what a JavaScript `\s` matches, so no-break spaces collapse too. The quote is collapsed the same way and then trimmed; an empty quote never resolves.
- **Occurrences** are counted at every start position of the quote in the collapsed text, overlapping ones included; `occurrence` must be a non-negative integer. Whoever writes a `SourceRef` computes `occurrence` with the same function.
- Matching is case sensitive.

## 9. Worked example (hand-derived; T-001 must reproduce it)

All vars are durable. Every card is `confirmed`.

**payment-retry-v0.** Two actors: `client`, `provider`. Param `retryTimeout = 3` (no domain). Horizon 8.

- Vars: `phase` (client; enum idle, waiting, done, stopped; init idle), `attempts` (client; int 0..2; init 0), `charges` (provider; int 0..2; init 0). No extra readers.
- Messages: `pay` client→provider, `ok` provider→client, both `maxDelay = 1`, no fields.
- Timer: `payTimer` (client).
- Transitions:
  - `start`: client, internal, guard `phase == idle`. Effects: `phase = waiting`, `attempts = 1`, send `pay`, start `payTimer` after `retryTimeout`.
  - `charge`: provider, receive `pay`, guard true. Effects: `charges = charges + 1`, send `ok`.
  - `confirmed`: client, receive `ok`, guard `phase == waiting`. Effects: `phase = done`, cancel `payTimer`.
  - `retry`: client, timeout `payTimer`, guard `phase == waiting and attempts < 2`. Effects: `attempts = attempts + 1`, send `pay`, start `payTimer` after `retryTimeout`.
  - `stop`: client, timeout `payTimer`, guard `phase == waiting`. Effects: `phase = stopped`.
- Decision `onTimeout`: client, options `retry`, `stop`, no policy.
- Faults: budget 1; `lose` = `pay`, `ok`.
- Requirements: `oneCharge` safety `charges <= 1`; `paid` completion `charges >= 1` by 8.

| Operation | Expected |
|---|---|
| `check` | `VIOLATED`. `oneCharge`: 8 steps: `act(start)`, `deliver(pay, charge)`, `lose(ok)`, `tick`, `tick`, `tick`, `timeout(retry)`, `deliver(pay, charge)`. `paid`: violated, 11 steps: `act(start)`, `lose(pay)`, `tick` ×3, `timeout(stop)`, `tick` ×5. |
| `solve(client)` | `NO_STRATEGY`. The proof is one dilemma at `onTimeout`, clock 3, with two histories: `ok` lost (then `retry` violates `oneCharge`) and `pay` lost (then `stop` violates `paid`). The client's observation is identical in both: `start` at clock 0, then the timer. |

**v1, provider deduplicates for at least `keyRetention`.** Add var `seenAt` (provider; int -1..8; init -1) and param `keyRetention = 99` with domain `[99, 2]`. Change `charge`: guard `seenAt < 0`; effects, in this order: `charges = charges + 1`, `seenAt = now`, send `ok`. Add `dedupe`: provider, receive `pay`, guard `seenAt >= 0`, effect send `ok`. Add `forget`: provider, env, guard `seenAt >= 0 and now - seenAt >= keyRetention`, effect `seenAt = -1`. (The provider may drop a key any time after the retention period, which is how Stripe documents it.)

| Operation | Expected |
|---|---|
| `solve(client)` | `STRATEGY_EXISTS`: choose `retry`. |
| `check` with that policy adopted | `HOLDS`. |
| `attack` | `BROKEN`; `smallest` is `keyRetention = 2`, 9 steps. Under the successor order of 5.1 (`env` before `tick`) the trace is: `act(start)`, `deliver(pay, charge)`, `lose(ok)`, `tick`, `tick`, `env(forget)`, `tick`, `timeout(retry)`, `deliver(pay, charge)`. The `budget = 2` mutant is also violated (`paid`, both `pay` messages lost, 13 steps, `stop` at clock 6). The other eight mutants hold. |

**v2, client can look up the charge.** From v1 with `keyRetention = 2`: add `client` to the readers of `charges`.

| Operation | Expected |
|---|---|
| `solve(client)` | `STRATEGY_EXISTS` with a `rules` policy that chooses `stop` when `charges == 1` and `retry` when `charges == 0`. |
| `check` with that policy adopted | `HOLDS`. |

State counts are not predicted here; the engine's counts become the published numbers once the oracle agrees on every verdict above.

**History-merging trap (must be a fixture).** The review's counter-model: horizon 1, no faults. Actor B, at clock 0, sets a visible `phase` and a hidden `bit` to one of a few combinations. Actor A reads `phase`, overwrites it with `ready`, and then must guess `bit`; a wrong guess violates safety. After A's first step the physical state no longer shows which `phase` A saw, but A's history does. An implementation that merges on physical state alone reports `HOLDS`, `STRATEGY_EXISTS` and `SURVIVED` where the truth is `VIOLATED`, `NO_STRATEGY` and `BROKEN`. Since `attack` takes a design whose `check` holds (5.5), the trap comes in two variants, shared by both implementations as `fixtures/models/history-trap-hard.json` and `history-trap-holding.json`: in the hard one B may show red with 1, blue with 0 or blue with 1, and `check` is `VIOLATED`, `solve(A)` `NO_STRATEGY`; in the holding one a param rules out blue with 1 and the table policy `solve` returns for that design is adopted, so `check` `HOLDS`, and `attack` is `BROKEN` by the mutant that allows blue with 1 again, where a state-merging implementation would say `SURVIVED`.

## 10. Change control

After T-001 closes this file changes only by a change request (CR-nnn), approved by the lead lane, with the schema string bumped when a stored model would be read differently.
