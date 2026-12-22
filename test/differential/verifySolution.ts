import assert from 'node:assert/strict'
import type { Execution, Limits, Model, Proof, ScheduleStep, SolveResult, State, Trace } from '../../src/contract'
import { check } from '../../oracle'
import { advance, enabled, information, initial, options, permitted, traceStep, type Move } from '../../oracle/steps'
import { canonical } from '../../oracle/values'

function schedule({ kind, actor, transition, timer, message }: ScheduleStep) {
  return canonical({ kind, actor, transition, timer, message })
}

function physical(s: State) {
  return canonical({ ...s, inflight: s.inflight.map(canonical).sort() })
}

interface Choice {
  point: string
  option: string
}

// Reconstruct every execution from scratch. In solve only the other actors'
// policies apply. Never take the decision id, observations or deltas on trust.
export function verifySolution(model: Model, result: SolveResult, limits?: Partial<Limits>) {
  const { actor } = result
  const counts = { unavoidable: 0, dilemmas: 0, histories: 0, traces: 0, later: 0 }

  function replay(execution: Execution) {
    let pos = initial(model, actor)
    const choices: Choice[] = []
    const path: string[] = []
    for (const [i, step] of execution.steps.entries()) {
      const moves = permitted(model, pos, enabled(model, pos.state).moves, actor)
      const key = schedule(step)
      const move = moves.find(m => schedule(m) === key)
      assert(move, 'Disabled step ' + i)
      if (move.actor === actor && move.decision) {
        choices.push({ point: canonical(information(model, pos, move)), option: move.transition! })
      }
      const actual = traceStep(move, pos.state.now, i)
      pos = advance(model, pos, actual)
      assert(pos.state.inflight.length <= 4, 'Overflow at step ' + i)
      assert(step.i === i && step.at === actual.at && step.decision === move.decision,
        'Wrong index, clock or decision at step ' + i)
      assert(canonical(step.set) === canonical(actual.set) && canonical(step.sent) === canonical(actual.sent),
        'Wrong changes at step ' + i)
      path.push(key)
    }
    assert(physical(execution.final) === physical(pos.state), 'Wrong final state')
    return { pos, choices, path }
  }

  function violation(trace: Trace) {
    const run = replay(trace)
    counts.traces++
    assert(enabled(model, run.pos.state).violations.some(q => q.id === trace.requirement),
      'Trace does not violate ' + trace.requirement)
    return run
  }

  function verify(proof: Proof, parents: Choice[]) {
    if (proof.kind === 'unavoidable') {
      assert(!parents.length, 'A later outcome must be a dilemma')
      assert(!violation(proof.trace).choices.length, 'Unavoidable trace contains a solved decision')
      counts.unavoidable++
      return
    }
    counts.dilemmas++
    const decision = model.decisions.find(d => d.id === proof.decision && d.actor === actor)
    assert(decision && proof.options.length, 'Missing decision or options')
    const point = canonical({ history: proof.observation, decision: proof.decision, ...proof.trigger, before: proof.before })
    const listed = proof.options.map(o => o.option).sort()
    for (const { option, history, outcome } of proof.options) {
      const { pos, choices, path } = replay(history)
      counts.histories++
      // The hidden steps can differ across histories. The sequence of the
      // actor's earlier information sets and choices must match exactly.
      assert.deepEqual(choices, parents, 'Wrong parent information set or choice')
      const moves = permitted(model, pos, enabled(model, pos.state).moves, actor)
      const move: Move | undefined = moves.find(m => m.decision === decision.id && m.transition === option &&
        canonical(information(model, pos, m)) === point)
      assert(move, 'History does not enable ' + option + ' at the stated information set')
      assert.deepEqual(listed, options(decision, move, moves).sort(), 'Proof must cover all enabled options once')
      const prefix = [...parents, { point, option }]
      if (outcome.kind === 'later') {
        counts.later++
        verify(outcome.proof, prefix)
      } else {
        const loss = violation(outcome.trace)
        assert.deepEqual(loss.path.slice(0, path.length), path, 'Violation does not extend its history')
        assert.equal(outcome.trace.steps[path.length]?.transition, option, 'Wrong option after history')
        // Adversary steps can follow the option. Another solved choice would
        // require its own dilemma, even if it also leads to a violation.
        assert.deepEqual(loss.choices, prefix, 'Wrong information set or extra decision after option')
      }
    }
  }

  if (result.verdict === 'NO_STRATEGY') {
    assert(result.proof, 'Missing proof')
    verify(result.proof, [])
  } else {
    assert.equal(result.verdict, 'STRATEGY_EXISTS')
    const adopted = structuredClone(model)
    for (const d of adopted.decisions.filter(d => d.actor === actor)) {
      const table = result.policies?.[d.id]?.find(p => p.kind === 'table')
      assert(table, 'Missing table for ' + d.id)
      d.policy = table
    }
    const checked = check(adopted, limits)
    assert(!checked.diagnostics.some(d => d.code === 'POLICY_GAP'), 'Adopted table has a POLICY_GAP')
    assert.equal(checked.verdict, 'HOLDS', 'Adopted strategy failed oracle check')
  }
  return counts
}
