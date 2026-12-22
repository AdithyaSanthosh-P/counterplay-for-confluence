/**
 * The history-merging trap of contract section 9, written out by the engine lane.
 *
 * Horizon 1, no faults. The setter (B) picks a visible `phase` and a hidden `bit` at clock 0.
 * The guesser (A) reads `phase`, overwrites it with `ready`, then must guess `bit`.
 * In the hard variant B may choose (y, 1), (x, 0) or (x, 1); in the easy variant only the first two.
 * After A's look, (y, 1) and (x, 1) are the same physical state with different histories of A.
 * Declaration order puts setY1 first, so an engine that merges on physical state keeps the
 * y-history for that state and loses the x-history in which the guess must fail.
 */
import type { Model } from '../../src/contract'
import { and, eq, ge, lit, now, or, p, safety, trans, v, variable, decision, model, enm, bool, clone } from './helpers'

export function trapModel(hard: 0 | 1): Model {
  return model({
    id: `history-trap-${hard ? 'hard' : 'easy'}`,
    title: 'History-merging trap',
    horizon: 1,
    params: [{ id: 'hard', label: 'Third combination allowed', status: 'confirmed', value: hard, domain: [0, 1] }],
    actors: [
      { id: 'guesser', label: 'Guesser', status: 'confirmed' },
      { id: 'setter', label: 'Setter', status: 'confirmed' },
    ],
    vars: [
      variable('phase', 'shared', enm('init', 'x', 'y', 'ready'), 'init', { readers: ['guesser', 'setter'], writers: ['guesser', 'setter'] }),
      variable('bit', 'setter', bool, false),
      variable('guess', 'guesser', enm('none', 'zero', 'one'), 'none'),
    ],
    transitions: [
      trans('setY1', 'setter', { on: 'internal' }, eq(v('phase'), lit('init')), [{ set: 'phase', to: lit('y') }, { set: 'bit', to: lit(true) }]),
      trans('setX0', 'setter', { on: 'internal' }, eq(v('phase'), lit('init')), [{ set: 'phase', to: lit('x') }, { set: 'bit', to: lit(false) }]),
      trans('setX1', 'setter', { on: 'internal' }, and(eq(v('phase'), lit('init')), ge(p('hard'), lit(1))), [{ set: 'phase', to: lit('x') }, { set: 'bit', to: lit(true) }]),
      trans('look', 'guesser', { on: 'internal' }, and(or(eq(v('phase'), lit('x')), eq(v('phase'), lit('y'))), eq(now, lit(0))), [{ set: 'phase', to: lit('ready') }]),
      trans('guess0', 'guesser', { on: 'internal' }, and(eq(v('phase'), lit('ready')), eq(v('guess'), lit('none')), eq(now, lit(0))), [{ set: 'guess', to: lit('zero') }]),
      trans('guess1', 'guesser', { on: 'internal' }, and(eq(v('phase'), lit('ready')), eq(v('guess'), lit('none')), eq(now, lit(0))), [{ set: 'guess', to: lit('one') }]),
    ],
    decisions: [decision('guessBit', 'guesser', ['guess0', 'guess1'])],
    requirements: [
      safety(
        'rightGuess',
        or(eq(v('guess'), lit('none')), and(eq(v('guess'), lit('zero')), eq(v('bit'), lit(false))), and(eq(v('guess'), lit('one')), eq(v('bit'), lit(true)))),
      ),
    ],
  })
}

export function withPolicy(m: Model, decisionId: string, policy: NonNullable<Model['decisions'][number]['policy']>): Model {
  const c = clone(m)
  c.decisions.find((d) => d.id === decisionId)!.policy = policy
  return c
}
