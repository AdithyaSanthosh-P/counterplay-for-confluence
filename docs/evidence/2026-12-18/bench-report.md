# T-004 limits benchmark

Written by `npm run bench` (test/engine/bench/run.ts). Do not edit by hand; run it again.

- Engine: counterplay-engine/0.1.0. CPU: 11th Gen Intel(R) Core(TM) i7-1165G7 @ 2.80GHz (8 threads), win32.
- node: Node v24.22.3
- chrome: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36
- Each op runs once in a fresh process (`first`), then 5 more times (`median`), then once under the current browser limits (40,000 states, 10,000 information sets, 5,000 ms) with the real clock.
- The same esbuild bundle (no keepNames, as a production bundle) runs in both environments, on the main thread. `ms` comes from the engine's own stats (performance.now).

## Acceptance: every seed model answers inside the browser limit

- node: pass, 17 of 17 ops non-UNKNOWN. Slowest: leases/fixed attack, first 136 ms, median 121 ms (3% of 5,000 ms).
- chrome: pass, 17 of 17 ops non-UNKNOWN. Slowest: payment/fixed attack, first 95 ms, median 21 ms (2% of 5,000 ms).

## Proposed default limits

| Where | maxStates | maxInformationSets | maxMs |
|---|---|---|---|
| browser | 40,000 → **20,000** | 10,000 | 5,000 → **2,000** |
| resolver | 50,000 | 10,000 | 20,000 |
| consumer | 200,000 | 40,000 | 600,000 |

Measured reasons:

- node: the slowest seed op (leases/fixed attack) takes 136 ms, 7% of 2,000 ms. At the grid rate, 40,000 states take 728 ms of check and 626 ms of solve; 20,000 states take 364 and 313 ms.
- chrome: the slowest seed op (payment/fixed attack) takes 95 ms, 5% of 2,000 ms. At the grid rate, 40,000 states take 763 ms of check and 681 ms of solve; 20,000 states take 381 and 340 ms.
- Browser maxStates: at 40,000 the time limit is reached first, so a large design ends in TIME_LIMIT at a count that depends on the machine and on what else it is running (the calibration table shows the same grid model ending in STATE_LIMIT in one environment and TIME_LIMIT in the other). At 20,000 the state limit is reached first with room for a machine about half as fast, and STATE_LIMIT is the same on every machine. The largest seed model with every knob turned up (leases/failing+ check) has 8,079 states, so 20,000 leaves 2.5x room. Attack keeps its per-mutant state limit and one shared time budget.
- maxInformationSets: no seed model, opened or not, has more than 10. It stays a backstop; in the consumer it rises with the state limit, because at 200,000 nodes the grid's solve already has 17,506 information sets, so 10,000 would stop the run first.
- Resolver and actions (20 s, Node): 50,000 states take 839 ms (check), 759 ms (solve) and peak at 154 MB / 183 MB resident. The time fits; **the memory needs a Forge function with at least 512 MB** (research.md does not give the default; L1 to check `runtime.memoryMB` against the function module docs and set it, or lower this limit).
- Consumer (600 s, 1,024 MB): 200,000 states take 3,047 ms (check), 2,723 ms (solve) and peak at 311 MB / 422 MB, under half the 1,024 MB. Memory, not time, bounds the deep check: at 2 to 4 KB per state about 250,000 states fit in 1 GB, so architecture section 10's "up to several million states" cannot happen with this engine.

## Seed models (models/index.ts)

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing | check | VIOLATED | 52 | 61 | 0 |  | 3.8 | 3.8 | VIOLATED (4.8 ms) | 8.9 | 8.1 | VIOLATED (6.3 ms) |
| payment/failing | solve(client) | NO_STRATEGY | 76 | 81 | 1 |  | 9.5 | 2.5 | NO_STRATEGY (3.4 ms) | 12 | 6.7 | NO_STRATEGY (8.3 ms) |
| payment/fixed | check | HOLDS | 76 | 88 | 0 |  | 4.2 | 2.8 | HOLDS (2.1 ms) | 13 | 3.1 | HOLDS (2.1 ms) |
| payment/fixed | solve(client) | STRATEGY_EXISTS | 136 | 140 | 1 |  | 6.1 | 3.7 | STRATEGY_EXISTS (3.4 ms) | 4.9 | 3.0 | STRATEGY_EXISTS (1.7 ms) |
| payment/fixed | attack | BROKEN | 1,356 | 1,802 | 0 | 10 | 60 | 41 | BROKEN (54 ms) | 95 | 21 | BROKEN (19 ms) |
| leases/failing | check | VIOLATED | 433 | 740 | 0 |  | 15 | 7.5 | VIOLATED (10 ms) | 12 | 5.4 | VIOLATED (5.0 ms) |
| leases/fixed | check | HOLDS | 427 | 740 | 0 |  | 12 | 8.7 | HOLDS (9.9 ms) | 6.1 | 5.0 | HOLDS (5.7 ms) |
| leases/fixed | attack | BROKEN | 6,976 | 12,596 | 0 | 12 | 136 | 121 | BROKEN (96 ms) | 76 | 80 | BROKEN (85 ms) |
| outbox/failing | check | VIOLATED | 38 | 54 | 0 |  | 1.3 | 1.1 | VIOLATED (0.9 ms) | 2.1 | 0.7 | VIOLATED (0.5 ms) |
| outbox/fixed | check | HOLDS | 35 | 54 | 0 |  | 1.1 | 0.9 | HOLDS (0.7 ms) | 0.7 | 0.6 | HOLDS (0.4 ms) |
| outbox/fixed | attack | BROKEN | 376 | 639 | 0 | 7 | 10 | 9.0 | BROKEN (7.3 ms) | 16 | 6.8 | BROKEN (6.9 ms) |
| cache/failing | check | VIOLATED | 24 | 28 | 0 |  | 0.6 | 0.7 | VIOLATED (0.5 ms) | 1.1 | 0.6 | VIOLATED (0.7 ms) |
| cache/fixed | check | HOLDS | 24 | 29 | 0 |  | 0.8 | 0.8 | HOLDS (0.8 ms) | 0.6 | 0.7 | HOLDS (0.9 ms) |
| cache/fixed | attack | BROKEN | 374 | 603 | 0 | 5 | 8.4 | 7.3 | BROKEN (9.0 ms) | 7.8 | 7.7 | BROKEN (4.7 ms) |
| rollout/failing | check | VIOLATED | 11 | 10 | 0 |  | 1.4 | 0.4 | VIOLATED (0.5 ms) | 0.2 | 0.2 | VIOLATED (0.9 ms) |
| rollout/fixed | check | HOLDS | 8 | 10 | 0 |  | 0.4 | 0.4 | HOLDS (0.4 ms) | 0.2 | 0.2 | HOLDS (0.2 ms) |
| rollout/fixed | attack | SURVIVED | 124 | 202 | 0 | 5 | 3.7 | 3.7 | SURVIVED (4.1 ms) | 2.1 | 2.2 | SURVIVED (2.8 ms) |

## Opened seed models (horizon 12, two faults, every message losable and duplicable, every actor pausable 2 ticks)

The largest these designs get when an author turns every knob up; requirements kept.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| payment/failing+ | check | VIOLATED | 1,595 | 3,201 | 0 |  | 22 | 22 | VIOLATED (18 ms) | 14 | 15 | VIOLATED (16 ms) |
| payment/failing+ | solve(client) | NO_STRATEGY | 3,388 | 6,179 | 10 |  | 55 | 47 | NO_STRATEGY (43 ms) | 47 | 30 | NO_STRATEGY (23 ms) |
| payment/fixed+ | check | VIOLATED | 2,741 | 5,581 | 0 |  | 23 | 32 | VIOLATED (28 ms) | 22 | 25 | VIOLATED (23 ms) |
| payment/fixed+ | solve(client) | NO_STRATEGY | 6,458 | 11,478 | 10 |  | 70 | 69 | NO_STRATEGY (74 ms) | 62 | 73 | NO_STRATEGY (79 ms) |
| leases/failing+ | check | VIOLATED | 8,079 | 19,493 | 0 |  | 99 | 100 | VIOLATED (80 ms) | 102 | 99 | VIOLATED (107 ms) |
| leases/fixed+ | check | VIOLATED / RANGE_ERROR | 8,017 | 19,493 | 0 |  | 91 | 82 | VIOLATED / RANGE_ERROR (89 ms) | 88 | 105 | VIOLATED / RANGE_ERROR (97 ms) |
| outbox/failing+ | check | VIOLATED | 756 | 1,743 | 0 |  | 5.5 | 5.8 | VIOLATED (7.1 ms) | 10 | 11 | VIOLATED (7.9 ms) |
| outbox/fixed+ | check | VIOLATED | 734 | 1,743 | 0 |  | 6.0 | 6.7 | VIOLATED (5.9 ms) | 8.6 | 6.2 | VIOLATED (4.3 ms) |
| cache/failing+ | check | VIOLATED | 1,923 | 4,434 | 0 |  | 14 | 14 | VIOLATED (12 ms) | 15 | 13 | VIOLATED (16 ms) |
| cache/fixed+ | check | VIOLATED | 1,889 | 4,410 | 0 |  | 9.8 | 13 | VIOLATED (9.4 ms) | 18 | 14 | VIOLATED (13 ms) |
| rollout/failing+ | check | VIOLATED | 753 | 1,570 | 0 |  | 6.9 | 3.8 | VIOLATED (6.0 ms) | 3.2 | 4.9 | VIOLATED (5.9 ms) |
| rollout/fixed+ | check | HOLDS | 642 | 1,570 | 0 |  | 5.4 | 4.7 | HOLDS (4.3 ms) | 3.5 | 4.9 | HOLDS (5.4 ms) |
| rollout/fixed+ | attack | SURVIVED | 2,350 | 5,901 | 0 | 2 | 18 | 17 | SURVIVED (16 ms) | 19 | 19 | SURVIVED (21 ms) |

## Calibration: how long the count limits take to reach

A synthetic grid (cases.ts), run with the default counts (40,000 states, 10,000 information sets) and no time limit. `UNKNOWN / STATE_LIMIT` there means the state limit was reached, and the ms is how long that took.

| Model | Op | Answer (unlimited) | States | Steps | Info sets | Mutants | node first ms | node median ms | node answer at browser limits | chrome first ms | chrome median ms | chrome answer at browser limits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| grid-6 | check | HOLDS | 7,203 | 35,672 | 0 |  | 209 | 170 | HOLDS (139 ms) | 210 | 156 | HOLDS (145 ms) |
| grid-6 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 114,941 | 293 |  | 883 | 684 | UNKNOWN / STATE_LIMIT (591 ms) | 764 | 584 | UNKNOWN / STATE_LIMIT (681 ms) |
| grid-8 | check | HOLDS | 19,683 | 100,602 | 0 |  | 331 | 441 | HOLDS (479 ms) | 372 | 382 | HOLDS (290 ms) |
| grid-8 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 98,875 | 1,214 |  | 588 | 494 | UNKNOWN / STATE_LIMIT (443 ms) | 695 | 643 | UNKNOWN / STATE_LIMIT (522 ms) |
| grid-10 | check | UNKNOWN / STATE_LIMIT | 40,000 | 205,013 | 0 |  | 575 | 737 | UNKNOWN / STATE_LIMIT (698 ms) | 764 | 691 | UNKNOWN / STATE_LIMIT (749 ms) |
| grid-10 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 89,213 | 2,709 |  | 545 | 775 | UNKNOWN / STATE_LIMIT (713 ms) | 662 | 806 | UNKNOWN / STATE_LIMIT (620 ms) |
| grid-12 | check | UNKNOWN / STATE_LIMIT | 40,000 | 195,622 | 0 |  | 688 | 597 | UNKNOWN / STATE_LIMIT (714 ms) | 771 | 810 | UNKNOWN / STATE_LIMIT (700 ms) |
| grid-12 | solve(a0) | UNKNOWN / STATE_LIMIT | 40,000 | 85,903 | 3,457 |  | 553 | 552 | UNKNOWN / STATE_LIMIT (739 ms) | 726 | 689 | UNKNOWN / STATE_LIMIT (686 ms) |

### Throughput

- node: check 55 states/ms on the grid, 92 states/ms on the opened seed models; solve 64 nodes/ms on the grid. At the grid rate, 40,000 states take about 728 ms of check and 626 ms of solve.
- chrome: check 52 states/ms on the grid, 89 states/ms on the opened seed models; solve 59 nodes/ms on the grid. At the grid rate, 40,000 states take about 763 ms of check and 681 ms of solve.

## Memory (Node, one fresh process per row)

Peak resident set size of the process (`process.resourceUsage().maxRSS`), including Node itself (`start`). The grid's states are small (four ints); a seed model's states carry more, so the per-state figure for `leases/failing+` is the one to plan with.

| Model | Op | maxStates | Answer | States | Info sets | ms | start MB | peak MB | KB per state above start |
|---|---|---|---|---|---|---|---|---|---|
| leases/failing+ | check | 10,000,000 | VIOLATED | 8,079 | 0 | 212 | 57 | 86 | 3.7 |
| grid-16 | check | 20,000 | UNKNOWN / STATE_LIMIT | 20,000 | 0 | 433 | 57 | 103 | 2.3 |
| grid-16 | check | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 0 | 839 | 57 | 154 | 2.0 |
| grid-16 | check | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 0 | 3,047 | 57 | 311 | 1.3 |
| grid-16 | solve | 50,000 | UNKNOWN / STATE_LIMIT | 50,000 | 4,542 | 759 | 57 | 183 | 2.6 |
| grid-16 | solve | 200,000 | UNKNOWN / STATE_LIMIT | 200,000 | 17,506 | 2,723 | 57 | 422 | 1.9 |

