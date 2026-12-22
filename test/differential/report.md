# Kill test 1

Seed 1, 100 generated models, 2309 ms for generation and comparison.
Both implementations used the browser limits of 50000 states, 10000 information sets and 2000 ms.
Each eligible decision owner gets one solve. Both sides run attack when either check returns HOLDS.

## Verdicts

| Operation | Verdict | Oracle | Engine |
| --- | --- | ---: | ---: |
| check | HOLDS | 13 | 13 |
| check | VIOLATED | 87 | 87 |
| check | UNKNOWN | 0 | 0 |
| solve | STRATEGY_EXISTS | 25 | 25 |
| solve | NO_STRATEGY | 25 | 25 |
| solve | UNKNOWN | 0 | 0 |
| attack | BROKEN | 13 | 13 |
| attack | SURVIVED | 0 | 0 |
| attack | UNKNOWN | 0 | 0 |

## Coverage

Each model counts once per step kind taken on any path of its original oracle check. Mutants are excluded.

| Step kind | Fault | Models |
| --- | --- | ---: |
| act |  | 92 |
| env |  | 14 |
| timeout |  | 28 |
| expire |  | 0 |
| deliver |  | 88 |
| ignore |  | 8 |
| recover |  | 0 |
| recovered |  | 15 |
| resume |  | 15 |
| lose | yes | 18 |
| duplicate | yes | 8 |
| crash | yes | 15 |
| pause | yes | 15 |
| tick |  | 86 |

## Disagreements (0)

| File | Classification | Contract and finding |
| --- | --- | --- |
| None | — | — |
