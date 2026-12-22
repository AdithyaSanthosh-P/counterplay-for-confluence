# T-004 limits benchmark

Written by `npm run bench` (test/engine/bench/run.ts). Do not edit by hand; run it again.

- Engine: counterplay-engine/0.1.0. CPU: 11th Gen Intel(R) Core(TM) i7-1165G7 @ 2.80GHz (8 threads), win32.
- node: Node v24.22.3
- chrome: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36
- Each op runs once in a fresh process (`first`), then 5 more times (`median`), then once under the current browser limits (20,000 states, 10,000 information sets, 2,000 ms) with the real clock.
- The same esbuild bundle (no keepNames, as a production bundle) runs in both environments, on the main thread. `ms` comes from the engine's own stats (performance.now).

## Acceptance: every seed model answers inside the browser limit

- node: pass, 17 of 17 ops non-UNKNOWN. Slowest: leases/fixed attack, first 99 ms, median 71 ms (5% of 2,000 ms).
- chrome: pass, 17 of 17 ops non-UNKNOWN. Slowest: leases/fixed attack, first 93 ms, median 65 ms (5% of 2,000 ms).

## Proposed default limits

| Where | maxStates | maxInformationSets | maxMs |
|---|---|---|---|
| browser | 20,000 | 10,000 | 2,000 |
| resolver | 50,000 | 10,000 | 20,000 |
| consumer | 200,000 | 40,000 | 600,000 |

Measured reasons:

- node: the slowest seed op (leases/fixed attack) takes 99 ms, 5% of 2,000 ms. At the grid rate, 20,000 states take 223 ms of check and 215 ms of solve; 20,000 states take 223 and 215 ms.
- chrome: the slowest seed op (leases/fixed attack) takes 93 ms, 5% of 2,000 ms. At the grid rate, 20,000 states take 179 ms of check and 147 ms of solve; 20,000 states take 179 and 147 ms.
- Browser maxStates: at 20,000 the time limit is reached first, so a large design ends in TIME_LIMIT at a count that depends on the machine and on what else it is running (the calibration table shows the same grid model ending in STATE_LIMIT in one environment and TIME_LIMIT in the other). At 20,000 the state limit is reached first with room for a machine about half as fast, and STATE_LIMIT is the same on every machine. The largest seed model with every knob turned up (leases/failing+ check) has 8,079 states, so 20,000 leaves 2.5x room. Attack keeps its per-mutant state limit and one shared time budget.
- maxInformationSets: no seed model, opened or not, has more than 10. It stays a backstop; in the consumer it rises with the state limit, because at 200,000 nodes the grid's solve already has 17,506 information sets, so 10,000 would stop the run first.
- Resolver and actions (20 s, Node): 50,000 states take 893 ms (check), 636 ms (solve) and peak at 160 MB / 189 MB resident. The time fits; **the memory needs a Forge function with at least 512 MB** (research.md does not give the default; L1 to check `runtime.memoryMB` against the function module docs and set it, or lower this limit).
- Consumer (600 s, 1,024 MB): 200,000 states take 2,093 ms (check), 2,230 ms (solve) and peak at 316 MB / 423 MB, under half the 1,024 MB. Memory, not time, bounds the deep check: at 2 to 4 KB per state about 250,000 states fit in 1 GB, so architecture section 10's "up to several million states" cannot happen with this engine.

## Seed models (models/index.ts)

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing | check | VIOLATED | 52 | 61 | 0 |  | 3.1 | 2.9 | VIOLATED (3.0 ms) | 4.4 | 2.6 | VIOLATED (2.4 ms) |
| payment/failing | solve(client) | NO_STRATEGY | 76 | 81 | 1 |  | 6.8 | 2.2 | NO_STRATEGY (2.0 ms) | 6.5 | 2.5 | NO_STRATEGY (2.3 ms) |
| payment/fixed | check | HOLDS | 76 | 88 | 0 |  | 2.9 | 2.7 | HOLDS (1.8 ms) | 2.3 | 2.4 | HOLDS (1.8 ms) |
| payment/fixed | solve(client) | STRATEGY_EXISTS | 136 | 140 | 1 |  | 4.6 | 2.7 | STRATEGY_EXISTS (2.0 ms) | 3.7 | 2.8 | STRATEGY_EXISTS (2.2 ms) |
| payment/fixed | attack | BROKEN | 1,356 | 1,802 | 0 | 10 | 35 | 25 | BROKEN (27 ms) | 42 | 20 | BROKEN (26 ms) |
| leases/failing | check | VIOLATED | 433 | 740 | 0 |  | 12 | 6.2 | VIOLATED (5.3 ms) | 9.6 | 6.0 | VIOLATED (9.5 ms) |
| leases/fixed | check | HOLDS | 427 | 740 | 0 |  | 9.0 | 6.5 | HOLDS (6.7 ms) | 6.5 | 7.2 | HOLDS (5.4 ms) |
| leases/fixed | attack | BROKEN | 6,976 | 12,596 | 0 | 12 | 99 | 71 | BROKEN (58 ms) | 93 | 65 | BROKEN (51 ms) |
| outbox/failing | check | VIOLATED | 38 | 54 | 0 |  | 0.7 | 0.7 | VIOLATED (0.8 ms) | 1.1 | 0.8 | VIOLATED (0.8 ms) |
| outbox/fixed | check | HOLDS | 35 | 54 | 0 |  | 0.9 | 0.3 | HOLDS (0.5 ms) | 1.4 | 0.9 | HOLDS (0.6 ms) |
| outbox/fixed | attack | BROKEN | 376 | 639 | 0 | 7 | 7.6 | 6.1 | BROKEN (3.5 ms) | 7.1 | 6.0 | BROKEN (4.5 ms) |
| cache/failing | check | VIOLATED | 24 | 28 | 0 |  | 0.3 | 0.3 | VIOLATED (0.3 ms) | 0.2 | 0.5 | VIOLATED (0.6 ms) |
| cache/fixed | check | HOLDS | 24 | 29 | 0 |  | 0.3 | 0.5 | HOLDS (0.3 ms) | 0.5 | 0.6 | HOLDS (0.6 ms) |
| cache/fixed | attack | BROKEN | 374 | 603 | 0 | 5 | 3.8 | 3.9 | BROKEN (3.9 ms) | 6.2 | 5.5 | BROKEN (6.6 ms) |
| rollout/failing | check | VIOLATED | 11 | 10 | 0 |  | 0.2 | 0.2 | VIOLATED (0.1 ms) | 0.3 | 0.4 | VIOLATED (0.3 ms) |
| rollout/fixed | check | HOLDS | 8 | 10 | 0 |  | 0.1 | 0.1 | HOLDS (0.1 ms) | 0.3 | 0.3 | HOLDS (0.3 ms) |
| rollout/fixed | attack | SURVIVED | 124 | 202 | 0 | 5 | 1.8 | 2.6 | SURVIVED (2.7 ms) | 3.3 | 1.7 | SURVIVED (1.5 ms) |

## Opened seed models (horizon 12, two faults, every message losable and duplicable, every actor pausable 2 ticks)

The largest these designs get when an author turns every knob up; requirements kept.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing+ | check | VIOLATED | 1,595 | 3,201 | 0 |  | 12 | 12 | VIOLATED (14 ms) | 16 | 14 | VIOLATED (12 ms) |
| payment/failing+ | solve(client) | NO_STRATEGY | 3,388 | 6,179 | 10 |  | 23 | 28 | NO_STRATEGY (26 ms) | 26 | 23 | NO_STRATEGY (25 ms) |
| payment/fixed+ | check | VIOLATED | 2,741 | 5,581 | 0 |  | 15 | 22 | VIOLATED (18 ms) | 14 | 18 | VIOLATED (18 ms) |
| payment/fixed+ | solve(client) | NO_STRATEGY | 6,458 | 11,478 | 10 |  | 56 | 43 | NO_STRATEGY (49 ms) | 35 | 44 | NO_STRATEGY (45 ms) |
| leases/failing+ | check | VIOLATED | 8,079 | 19,493 | 0 |  | 72 | 61 | VIOLATED (70 ms) | 53 | 56 | VIOLATED (51 ms) |
| leases/fixed+ | check | VIOLATED / RANGE_ERROR | 8,017 | 19,493 | 0 |  | 71 | 62 | VIOLATED / RANGE_ERROR (45 ms) | 52 | 51 | VIOLATED / RANGE_ERROR (64 ms) |
| outbox/failing+ | check | VIOLATED | 756 | 1,743 | 0 |  | 4.7 | 3.6 | VIOLATED (3.8 ms) | 4.7 | 3.6 | VIOLATED (2.8 ms) |
| outbox/fixed+ | check | VIOLATED | 734 | 1,743 | 0 |  | 5.4 | 5.8 | VIOLATED (6.2 ms) | 4.7 | 5.4 | VIOLATED (5.6 ms) |
| cache/failing+ | check | VIOLATED | 1,923 | 4,434 | 0 |  | 18 | 17 | VIOLATED (11 ms) | 11 | 10 | VIOLATED (8.6 ms) |
| cache/fixed+ | check | VIOLATED | 1,889 | 4,410 | 0 |  | 18 | 17 | VIOLATED (20 ms) | 7.6 | 10 | VIOLATED (11 ms) |
| rollout/failing+ | check | VIOLATED | 753 | 1,570 | 0 |  | 5.3 | 5.8 | VIOLATED (5.8 ms) | 3.8 | 3.5 | VIOLATED (4.2 ms) |
| rollout/fixed+ | check | HOLDS | 642 | 1,570 | 0 |  | 4.8 | 4.7 | HOLDS (4.7 ms) | 3.7 | 4.1 | HOLDS (2.3 ms) |
| rollout/fixed+ | attack | SURVIVED | 2,350 | 5,901 | 0 | 2 | 21 | 18 | SURVIVED (20 ms) | 8.9 | 9.3 | SURVIVED (10 ms) |

## Calibration: how long the count limits take to reach

A synthetic grid (cases.ts), run with the default counts (20,000 states, 10,000 information sets) and no time limit. `UNKNOWN / STATE_LIMIT` there means the state limit was reached, and the ms is how long that took.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| grid-6 | check | HOLDS | 7,203 | 35,672 | 0 |  | 202 | 130 | HOLDS (137 ms) | 129 | 76 | HOLDS (61 ms) |
| grid-6 | solve(a0) | UNKNOWN / STATE_LIMIT | 20,000 | 52,642 | 293 |  | 356 | 244 | UNKNOWN / STATE_LIMIT (204 ms) | 155 | 143 | UNKNOWN / STATE_LIMIT (150 ms) |
| grid-8 | check | HOLDS | 19,683 | 100,602 | 0 |  | 258 | 198 | HOLDS (216 ms) | 173 | 187 | HOLDS (171 ms) |
| grid-8 | solve(a0) | UNKNOWN / STATE_LIMIT | 20,000 | 45,892 | 1,046 |  | 182 | 214 | UNKNOWN / STATE_LIMIT (188 ms) | 133 | 132 | UNKNOWN / STATE_LIMIT (134 ms) |
| grid-10 | check | UNKNOWN / STATE_LIMIT | 20,000 | 94,987 | 0 |  | 195 | 211 | UNKNOWN / STATE_LIMIT (214 ms) | 182 | 178 | UNKNOWN / STATE_LIMIT (178 ms) |
| grid-10 | solve(a0) | UNKNOWN / STATE_LIMIT | 20,000 | 43,034 | 1,516 |  | 211 | 203 | UNKNOWN / STATE_LIMIT (203 ms) | 154 | 140 | UNKNOWN / STATE_LIMIT (130 ms) |
| grid-12 | check | UNKNOWN / STATE_LIMIT | 20,000 | 92,415 | 0 |  | 181 | 208 | UNKNOWN / STATE_LIMIT (202 ms) | 152 | 158 | UNKNOWN / STATE_LIMIT (217 ms) |
| grid-12 | solve(a0) | UNKNOWN / STATE_LIMIT | 20,000 | 42,308 | 1,755 |  | 203 | 198 | UNKNOWN / STATE_LIMIT (342 ms) | 192 | 172 | UNKNOWN / STATE_LIMIT (198 ms) |

### Throughput

- node: check 90 states/ms on the grid, 127 states/ms on the opened seed models; solve 93 nodes/ms on the grid. At the grid rate, 20,000 states take about 223 ms of check and 215 ms of solve.
- chrome: check 112 states/ms on the grid, 152 states/ms on the opened seed models; solve 136 nodes/ms on the grid. At the grid rate, 20,000 states take about 179 ms of check and 147 ms of solve.

## Memory (Node, one fresh process per row)

Peak resident set size of the process (`process.resourceUsage().maxRSS`), including Node itself (`start`). The grid's states are small (four ints); a seed model's states carry more, so the per-state figure for `leases/failing+` is the one to plan with.

| Model | Op | maxStates | Answer | States | Info sets | ms | start MB | peak MB | KB per state above start |
|---|---|---|---|---|---|---|---|---|---|
| leases/failing+ | check | 10,000,000 | VIOLATED | 8,079 | 0 | 217 | 63 | 90 | 3.5 |
| grid-16 | check | 20,000 | UNKNOWN / STATE_LIMIT | 20,000 | 0 | 389 | 63 | 109 | 2.3 |
| grid-16 | check | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 0 | 893 | 63 | 160 | 2.0 |
| grid-16 | check | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 0 | 2,093 | 63 | 316 | 1.3 |
| grid-16 | solve | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 4,542 | 636 | 63 | 189 | 2.6 |
| grid-16 | solve | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 17,506 | 2,230 | 63 | 423 | 1.8 |

