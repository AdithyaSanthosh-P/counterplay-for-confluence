# Kill test 1b

Seeds 1, 2, 3, 4, 5 with 200 models each (1000 total).
Both sides used limits of 40000 states, 10000 information sets and 5000 ms.
State limit cases used maxStates = 1. Information set limit cases used maxInformationSets = 1.
Each decision owner gets one solve, including actors in faults.crash. Both sides attack when either check returns HOLDS.

## Verdicts

| Operation | Verdict | Oracle | Engine |
| --- | --- | ---: | ---: |
| check | HOLDS | 166 | 166 |
| check | VIOLATED | 484 | 484 |
| check | UNKNOWN | 350 | 350 |
| solve | STRATEGY_EXISTS | 84 | 84 |
| solve | NO_STRATEGY | 167 | 167 |
| solve | UNKNOWN | 299 | 299 |
| attack | BROKEN | 16 | 16 |
| attack | SURVIVED | 50 | 50 |
| attack | UNKNOWN | 100 | 100 |

## Coverage

Each step or env case counts once per original oracle check that reached it. Mutants are excluded.

| Step or case | Models |
| --- | ---: |
| act | 835 |
| env | 243 |
| timeout | 237 |
| expire | 47 |
| deliver | 815 |
| ignore | 80 |
| recover | 49 |
| recovered | 151 |
| resume | 129 |
| lose | 78 |
| duplicate | 83 |
| crash | 200 |
| pause | 130 |
| tick | 863 |
| Standalone env changed, then suppressed | 9 |
| Standalone env flag toggle with ZENO | 50 |
| Env decision self-loop with ZENO | 50 |

Codes count operations with an overall UNKNOWN verdict. Mixed checks count separately.
TIME_LIMIT is excluded from required coverage because it depends on machine speed.

| Outcome | Oracle | Engine |
| --- | ---: | ---: |
| INVALID_MODEL | 50 | 50 |
| UNSUPPORTED_SOLVE | 50 | 50 |
| RANGE_ERROR | 149 | 149 |
| INFLIGHT_OVERFLOW | 50 | 50 |
| ZENO | 150 | 150 |
| STATE_LIMIT | 100 | 100 |
| INFORMATION_SET_LIMIT | 50 | 50 |
| TIME_LIMIT | 0 | 0 |
| DRAFT_CARDS | 100 | 100 |
| NO_ATTACKS | 50 | 50 |
| VIOLATED and UNKNOWN requirements together | 59 | 59 |
| SURVIVED | 50 | 50 |

## Independent proof checks

| Engine result or replay | Count |
| --- | ---: |
| NO_STRATEGY proofs checked | 167 |
| Unavoidable proofs | 109 |
| Dilemmas including nested ones | 158 |
| Later outcomes | 100 |
| Option histories replayed | 316 |
| Violation traces replayed | 325 |
| STRATEGY_EXISTS results checked for HOLDS and no POLICY_GAP | 84 |
| Failed proof or policy checks | 0 |

## Disagreements (0)

Each file contains the model and both results. Counts are per operation and exclude the CR-008 section.

None.

## CR-008 pending in the engine

0 differing operations where the oracle suppressed a reachable standalone env step and the engine reported ZENO.

None.
