# Kill test 1c

Seed 1 on `bf85100` took **202.465 seconds** on Node 24.22.3. All 38 comparisons completed on 18 models. The only disagreements were in the **range-error class**. The command exited with status 1.

| Class | Models | Checks | Solves | Attacks | Verdict disagreements | Count-only disagreements |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Timed delivery | 10 | 10 | 10 | 2 | 0 | 0 |
| Browser boundary | 2 | 2 | 2 | 0 | 0 | 0 |
| Range-error class | 4 | 4 | 4 | 0 | 4 | 4 |
| Budget 3 | 2 | 2 | 2 | 0 | 0 | 0 |

The 16 valid models had three or four actors, three message types, two timers, horizons of 7 to 12 and a fault budget of 2. They reached 6,007 to 40,001 distinct nodes. Both implementations rejected the two budget-3 controls with `UNKNOWN / INVALID_MODEL`.

The oracle certified **all 5 NO_STRATEGY proofs and 7 strategies**. Replay covered one unavoidable proof, six dilemmas including nested ones and two later outcomes. Every adopted table held without a policy gap.

Both implementations broke `deadline` and reported `SURVIVED` for `durable`. All 19 mutant results agreed. In each case the difference in aggregate attack counts equals the original check's state count.

| Attack | Mutants | Original check | Oracle mutant total | Engine total |
| --- | ---: | ---: | ---: | ---: |
| deadline | 10 | 6,007 | 66,528 | 72,535 |
| durable | 9 | 6,907 | 68,429 | 75,336 |

## Browser limit

| Model | Consumer states | Browser check | Consumer check | Browser solve | Consumer solve |
| --- | ---: | --- | --- | --- | --- |
| below | 39,999 | VIOLATED | VIOLATED | STRATEGY_EXISTS | STRATEGY_EXISTS |
| above | 40,001 | UNKNOWN / STATE_LIMIT | VIOLATED | UNKNOWN / STATE_LIMIT | STRATEGY_EXISTS |

The largest model was `above`. Both browser operations stopped at 40,000 states. With only the state cap changed, these were also the only two changes. No conclusive answer changed at either set of limits.

## Range-error class

On each check the oracle returned `UNKNOWN / RANGE_ERROR` for both requirements. The engine reported `RANGE_ERROR` but reached a later violation, giving `VIOLATED` overall and requirement statuses `UNKNOWN` and `VIOLATED`. Both solves returned `UNKNOWN / RANGE_ERROR` on each model. The same excess states appeared in check and solve.

| Model | Predicate | First error at tick | Oracle nodes | Engine nodes |
| --- | --- | ---: | ---: | ---: |
| overflow-0 | Safety, addition | 7 | 7,629 | 10,649 |
| overflow-1 | Completion, subtraction | 7 | 13,229 | 17,689 |
| overflow-2 | Safety, addition | 8 | 10,149 | 12,825 |
| overflow-3 | Completion, subtraction | 8 | 17,689 | 22,005 |

## Reproduce

Run from the repository root on Node 24 with the project dependencies available.

```sh
npm exec --offline -- vite-node oracle/cli.ts killtest1c --seed 1
```

The command prints the comparison after every model has run. It exits with status 1 on a disagreement, including the range-error class. The seed controls the generated models. Timing and the browser's two-second deadline depend on the machine.

## What the run measures

- The oracle unfolds every execution. It counts distinct states and tracked histories for the limits. The consumer comparison uses 200,000 states, 40,000 information sets and 600,000 ms on both sides.
- Check compares the verdict, unknown code and each requirement's status, shortest trace length and step kinds. Solve compares the verdict, code and chosen strategy for each deciding actor. Both also compare node and information-set counts.
- Each distinct engine proof is replayed against the oracle. Each winning table must pass a fresh oracle check without a policy gap. Identical results across limits count once per model.
- Both sides attack when either check holds. The comparison covers mutant order, verdicts, shortest witnesses and the selected mutant. Aggregate state counts are shown separately because the oracle sums the mutant checks.
- One engine comparison changes only the state cap to 40,000. Another uses all browser defaults, including the 10,000 information sets and 2,000 ms.
- The two boundary models put the only failing state last in breadth-first order. This excludes an earlier concrete violation, which section 5.2 would preserve on an incomplete search.
- The valid models use two faults. The two budget-3 controls should return `UNKNOWN / INVALID_MODEL` under section 2.
- In the **range-error class**, safety predicates add the clock near the maximum safe integer and completion predicates subtract it near the minimum. Every path to the next instant must pass through an overflowing state. Section 6 stops the path there, so the later false completion predicate cannot supply a witness.
