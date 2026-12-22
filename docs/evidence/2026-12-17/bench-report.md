# T-004 limits benchmark

Written by `npm run bench` (test/engine/bench/run.ts). Do not edit by hand; run it again.

- Engine: counterplay-engine/0.1.0. CPU: 11th Gen Intel(R) Core(TM) i7-1165G7 @ 2.80GHz (8 threads), win32.
- node: Node v24.22.3
- chrome: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36
- Each op runs once in a fresh process (`first`), then 5 more times (`median`), then once under the current browser limits (40,000 states, 10,000 information sets, 5,000 ms) with the real clock.
- The same esbuild bundle (no keepNames, as a production bundle) runs in both environments, on the main thread. `ms` comes from the engine's own stats (performance.now).

## Acceptance: every seed model answers inside the browser limit

- node: pass, 17 of 17 ops non-UNKNOWN. Slowest: leases/fixed attack, first 353 ms, median 274 ms (7% of 5,000 ms).
- chrome: pass, 17 of 17 ops non-UNKNOWN. Slowest: leases/fixed attack, first 228 ms, median 180 ms (5% of 5,000 ms).

## Proposed default limits

| Where | maxStates | maxInformationSets | maxMs |
|---|---|---|---|
| browser | 40,000 → **20,000** | 10,000 | 5,000 → **2,000** |
| resolver | 50,000 | 10,000 | 20,000 |
| consumer | 200,000 | 40,000 | 600,000 |

Measured reasons:

- node: the slowest seed op (leases/fixed attack) takes 353 ms, 18% of 2,000 ms. At the grid rate, 40,000 states take 2,007 ms of check and 1,678 ms of solve; 20,000 states take 1,004 and 839 ms.
- chrome: the slowest seed op (leases/fixed attack) takes 228 ms, 11% of 2,000 ms. At the grid rate, 40,000 states take 1,213 ms of check and 977 ms of solve; 20,000 states take 607 and 489 ms.
- Browser maxStates: at 40,000 the time limit is reached first, so a large design ends in TIME_LIMIT at a count that depends on the machine and on what else it is running (the calibration table shows the same grid model ending in STATE_LIMIT in one environment and TIME_LIMIT in the other). At 20,000 the state limit is reached first with room for a machine about half as fast, and STATE_LIMIT is the same on every machine. The largest seed model with every knob turned up (leases/failing+ check) has 8,079 states, so 20,000 leaves 2.5x room. Attack keeps its per-mutant state limit and one shared time budget.
- maxInformationSets: no seed model, opened or not, has more than 10. It stays a backstop; in the consumer it rises with the state limit, because at 200,000 nodes the grid's solve already has 17,506 information sets, so 10,000 would stop the run first.
- Resolver and actions (20 s, Node): 50,000 states take 2,374 ms (check), 2,503 ms (solve) and peak at 154 MB / 183 MB resident. The time fits; **the memory needs a Forge function with at least 512 MB** (research.md does not give the default; L1 to check `runtime.memoryMB` against the function module docs and set it, or lower this limit).
- Consumer (600 s, 1,024 MB): 200,000 states take 7,193 ms (check), 8,627 ms (solve) and peak at 311 MB / 422 MB, under half the 1,024 MB. Memory, not time, bounds the deep check: at 2 to 4 KB per state about 250,000 states fit in 1 GB, so architecture section 10's "up to several million states" cannot happen with this engine.

## Seed models (models/index.ts)

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing | check | VIOLATED | 52 | 61 | 0 |  | 33 | 13 | VIOLATED (5.3 ms) | 6.4 | 5.2 | VIOLATED (5.3 ms) |
| payment/failing | solve(client) | NO_STRATEGY | 76 | 81 | 1 |  | 43 | 18 | NO_STRATEGY (6.6 ms) | 13 | 5.2 | NO_STRATEGY (5.8 ms) |
| payment/fixed | check | HOLDS | 76 | 88 | 0 |  | 15 | 9.7 | HOLDS (3.6 ms) | 3.5 | 3.2 | HOLDS (3.2 ms) |
| payment/fixed | solve(client) | STRATEGY_EXISTS | 136 | 140 | 1 |  | 11 | 13 | STRATEGY_EXISTS (6.6 ms) | 7.1 | 5.4 | STRATEGY_EXISTS (4.7 ms) |
| payment/fixed | attack | BROKEN | 1,356 | 1,802 | 0 | 10 | 300 | 113 | BROKEN (113 ms) | 81 | 47 | BROKEN (48 ms) |
| leases/failing | check | VIOLATED | 433 | 740 | 0 |  | 33 | 22 | VIOLATED (23 ms) | 23 | 13 | VIOLATED (14 ms) |
| leases/fixed | check | HOLDS | 427 | 740 | 0 |  | 27 | 21 | HOLDS (15 ms) | 14 | 13 | HOLDS (18 ms) |
| leases/fixed | attack | BROKEN | 6,976 | 12,596 | 0 | 12 | 353 | 274 | BROKEN (241 ms) | 228 | 180 | BROKEN (151 ms) |
| outbox/failing | check | VIOLATED | 38 | 54 | 0 |  | 1.1 | 2.6 | VIOLATED (1.3 ms) | 2.2 | 1.4 | VIOLATED (1.9 ms) |
| outbox/fixed | check | HOLDS | 35 | 54 | 0 |  | 2.3 | 2.8 | HOLDS (3.8 ms) | 2.1 | 1.8 | HOLDS (1.3 ms) |
| outbox/fixed | attack | BROKEN | 376 | 639 | 0 | 7 | 38 | 24 | BROKEN (18 ms) | 23 | 18 | BROKEN (15 ms) |
| cache/failing | check | VIOLATED | 24 | 28 | 0 |  | 3.2 | 1.0 | VIOLATED (1.2 ms) | 1.0 | 0.6 | VIOLATED (1.2 ms) |
| cache/fixed | check | HOLDS | 24 | 29 | 0 |  | 2.7 | 1.9 | HOLDS (1.9 ms) | 0.8 | 1.3 | HOLDS (0.7 ms) |
| cache/fixed | attack | BROKEN | 374 | 603 | 0 | 5 | 17 | 20 | BROKEN (20 ms) | 16 | 15 | BROKEN (11 ms) |
| rollout/failing | check | VIOLATED | 11 | 10 | 0 |  | 1.2 | 1.0 | VIOLATED (0.8 ms) | 0.8 | 0.7 | VIOLATED (0.8 ms) |
| rollout/fixed | check | HOLDS | 8 | 10 | 0 |  | 0.9 | 0.8 | HOLDS (0.9 ms) | 0.6 | 0.6 | HOLDS (0.6 ms) |
| rollout/fixed | attack | SURVIVED | 124 | 202 | 0 | 5 | 13 | 7.8 | SURVIVED (9.2 ms) | 7.1 | 5.1 | SURVIVED (6.6 ms) |

## Opened seed models (horizon 12, two faults, every message losable and duplicable, every actor pausable 2 ticks)

The largest these designs get when an author turns every knob up; requirements kept.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing+ | check | VIOLATED | 1,595 | 3,201 | 0 |  | 44 | 49 | VIOLATED (42 ms) | 37 | 37 | VIOLATED (32 ms) |
| payment/failing+ | solve(client) | NO_STRATEGY | 3,388 | 6,179 | 10 |  | 105 | 180 | NO_STRATEGY (123 ms) | 77 | 77 | NO_STRATEGY (67 ms) |
| payment/fixed+ | check | VIOLATED | 2,741 | 5,581 | 0 |  | 146 | 81 | VIOLATED (97 ms) | 60 | 50 | VIOLATED (42 ms) |
| payment/fixed+ | solve(client) | NO_STRATEGY | 6,458 | 11,478 | 10 |  | 167 | 181 | NO_STRATEGY (225 ms) | 111 | 108 | NO_STRATEGY (114 ms) |
| leases/failing+ | check | VIOLATED | 8,079 | 19,493 | 0 |  | 295 | 323 | VIOLATED (453 ms) | 168 | 174 | VIOLATED (156 ms) |
| leases/fixed+ | check | VIOLATED / RANGE_ERROR | 8,017 | 19,493 | 0 |  | 269 | 239 | VIOLATED / RANGE_ERROR (372 ms) | 164 | 166 | VIOLATED / RANGE_ERROR (155 ms) |
| outbox/failing+ | check | VIOLATED | 756 | 1,743 | 0 |  | 39 | 24 | VIOLATED (28 ms) | 13 | 9.9 | VIOLATED (8.8 ms) |
| outbox/fixed+ | check | VIOLATED | 734 | 1,743 | 0 |  | 14 | 21 | VIOLATED (17 ms) | 12 | 12 | VIOLATED (11 ms) |
| cache/failing+ | check | VIOLATED | 1,923 | 4,434 | 0 |  | 39 | 44 | VIOLATED (46 ms) | 26 | 30 | VIOLATED (29 ms) |
| cache/fixed+ | check | VIOLATED | 1,889 | 4,410 | 0 |  | 75 | 51 | VIOLATED (85 ms) | 30 | 28 | VIOLATED (27 ms) |
| rollout/failing+ | check | VIOLATED | 753 | 1,570 | 0 |  | 13 | 15 | VIOLATED (12 ms) | 8.9 | 5.8 | VIOLATED (11 ms) |
| rollout/fixed+ | check | HOLDS | 642 | 1,570 | 0 |  | 13 | 14 | HOLDS (12 ms) | 7.7 | 8.9 | HOLDS (7.9 ms) |
| rollout/fixed+ | attack | SURVIVED | 2,350 | 5,901 | 0 | 2 | 60 | 55 | SURVIVED (63 ms) | 36 | 34 | SURVIVED (31 ms) |

## Calibration: how long the count limits take to reach

A synthetic grid (cases.ts), run with the default counts (40,000 states, 10,000 information sets) and no time limit. `UNKNOWN / STATE_LIMIT` there means the state limit was reached, and the ms is how long that took.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| grid-6 | check | HOLDS | 7,203 | 35,672 | 0 |  | 656 | 466 | HOLDS (405 ms) | 295 | 211 | HOLDS (187 ms) |
| grid-6 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 114,941 | 293 |  | 2,005 | 1,833 | UNKNOWN / STATE_LIMIT (1,528 ms) | 982 | 967 | UNKNOWN / STATE_LIMIT (1,005 ms) |
| grid-8 | check | HOLDS | 19,683 | 100,602 | 0 |  | 1,191 | 957 | HOLDS (708 ms) | 779 | 617 | HOLDS (575 ms) |
| grid-8 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 98,875 | 1,214 |  | 1,188 | 1,419 | UNKNOWN / STATE_LIMIT (1,229 ms) | 1,031 | 939 | UNKNOWN / STATE_LIMIT (931 ms) |
| grid-10 | check | UNKNOWN / STATE_LIMIT | 40,000 | 205,013 | 0 |  | 1,626 | 2,112 | UNKNOWN / STATE_LIMIT (1,465 ms) | 1,323 | 1,273 | UNKNOWN / STATE_LIMIT (1,131 ms) |
| grid-10 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 89,213 | 2,709 |  | 1,351 | 1,659 | UNKNOWN / STATE_LIMIT (1,401 ms) | 937 | 933 | UNKNOWN / STATE_LIMIT (1,109 ms) |
| grid-12 | check | UNKNOWN / STATE_LIMIT | 40,000 | 195,622 | 0 |  | 1,468 | 1,829 | UNKNOWN / STATE_LIMIT (2,093 ms) | 1,322 | 1,142 | UNKNOWN / STATE_LIMIT (1,157 ms) |
| grid-12 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 85,903 | 3,457 |  | 2,164 | 1,800 | UNKNOWN / STATE_LIMIT (1,577 ms) | 925 | 1,069 | UNKNOWN / STATE_LIMIT (1,049 ms) |

### Throughput

- node: check 20 states/ms on the grid, 31 states/ms on the opened seed models; solve 24 nodes/ms on the grid. At the grid rate, 40,000 states take about 2,007 ms of check and 1,678 ms of solve.
- chrome: check 33 states/ms on the grid, 50 states/ms on the opened seed models; solve 41 nodes/ms on the grid. At the grid rate, 40,000 states take about 1,213 ms of check and 977 ms of solve.

## Memory (Node, one fresh process per row)

Peak resident set size of the process (`process.resourceUsage().maxRSS`), including Node itself (`start`). The grid's states are small (four ints); a seed model's states carry more, so the per-state figure for `leases/failing+` is the one to plan with.

| Model | Op | maxStates | Answer | States | Info sets | ms | start MB | peak MB | KB per state above start |
|---|---|---|---|---|---|---|---|---|---|
| leases/failing+ | check | 10,000,000 | VIOLATED | 8,079 | 0 | 584 | 57 | 86 | 3.7 |
| grid-16 | check | 20,000 | UNKNOWN / STATE_LIMIT | 20,000 | 0 | 1,047 | 57 | 102 | 2.3 |
| grid-16 | check | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 0 | 2,374 | 57 | 154 | 2.0 |
| grid-16 | check | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 0 | 7,193 | 57 | 311 | 1.3 |
| grid-16 | solve | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 4,542 | 2,503 | 57 | 183 | 2.6 |
| grid-16 | solve | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 17,506 | 8,627 | 57 | 422 | 1.9 |

