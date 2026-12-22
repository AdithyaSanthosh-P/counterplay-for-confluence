# Counterplay: the evidence

Unless a section names another commit, every number below comes from a command run on 17 Dec 2026 (finished 00:04 IST on 18 Dec) on `main` at `c6fd71d`, Node 24.22.3, Windows 11, Intel i7-1165G7 (8 threads). The raw output of each command is in [`evidence/2026-12-17/`](evidence/2026-12-17/), and [`meta.txt`](evidence/2026-12-17/meta.txt) has each command's exit status and duration. The machine was shared with other development sessions while these ran, so the times are upper bounds; the counts and verdicts do not depend on the machine, given the same limits and as long as no run reaches its time limit.

It is the source for the README's evidence section.

## Why trust a verdict: four kill tests

The checker (`src/engine`) is tested against an **independent oracle** (`oracle/`), written by another lane that never read the engine's code. Both read the same contract ([`project/engine-contract.md`](../project/engine-contract.md)); they share nothing else. A kill test fails on any difference: a verdict, an unknown code, a requirement's status, the length of the shortest failing execution, the chosen strategy, or a state count.

### Kill test 1: 100 generated designs

`npx vite-node oracle/cli.ts killtest --seed 1 --count 100 --out <dir>` · exit 0 · [report](evidence/2026-12-17/killtest1-report.md) · first passed in `2210f31`

- **0 disagreements** on 100 generated designs, at the browser limits (40,000 states, 10,000 information sets, 5,000 ms).
- check: 13 HOLDS and 87 VIOLATED on both sides; solve: 25 STRATEGY_EXISTS and 25 NO_STRATEGY on both; attack: 13 BROKEN on both.

### Kill test 1b: 1,000 designs, every outcome

`npx vite-node oracle/cli.ts killtest1b --seed 1 --seed 2 --seed 3 --seed 4 --seed 5 --count 200 --out <dir>` · exit 0 · [report](evidence/2026-12-17/killtest1b-report.md) · first passed in `b486ca1`

- **0 disagreements** on 1,000 designs over five seeds, including the state-limit and information-set-limit cases.
- check: 166 HOLDS, 484 VIOLATED, 350 UNKNOWN; solve: 84 STRATEGY_EXISTS, 167 NO_STRATEGY, 299 UNKNOWN; attack: 16 BROKEN, 50 SURVIVED, 100 UNKNOWN. Identical on both sides.
- The oracle also checked the engine's work, not only its answers: **167 NO_STRATEGY proofs** (109 unavoidable, 158 dilemmas including nested ones, 100 later outcomes), **316 option histories** and **325 failing executions** replayed, and **84 strategies** re-checked to hold with no gap. **0 failed.**

### Kill test 1c: large designs and the edges

`npx vite-node oracle/cli.ts killtest1c --seed 1` · exit 0 · [output](evidence/2026-12-17/kt1c.out) · introduced in `72a6487`

- **0 disagreements in 38 operations** on 18 designs (the valid ones from 6,007 to 40,001 states), at the deep check's limits (200,000 states, 40,000 information sets, 600,000 ms).
- The browser boundary: the design with 39,999 states answers VIOLATED in the browser; the one with 40,001 answers **UNKNOWN / STATE_LIMIT** there and VIOLATED in the deep check. Those are the only two answers that change between the limits.
- Arithmetic overflow: all four overflow designs answer **UNKNOWN / RANGE_ERROR** on both sides (the class that differed when 1c was first run, now fixed).
- Two designs over the fault budget are refused as **UNKNOWN / INVALID_MODEL** on both sides.
- 5 NO_STRATEGY proofs and 7 strategies certified by the oracle, 0 failures.

### Kill test 2: 15 design pages written blind

`npm run killtest:2` · exit 0 · [output](evidence/2026-12-17/kt2.out) · pages `a40cf5a`, translations frozen `43f0cfa`, answers revealed `30b621a`

The test lane wrote 15 backend design pages in plain prose (payment retries, leases, transactional outboxes, cache invalidation, rollouts), decided each verdict with the oracle, and sealed the answers by SHA-256 before anyone translated a page. The pages were turned into cards from the prose alone, and frozen, before the engine ran or the seal was opened.

- **15 of 15 verdicts correct** (pass mark 12): 10 VIOLATED and 5 HOLDS, matching the sealed answers; every violated requirement is the same sentence the answer names.
- **No false safes**: no failing design was reported as holding.
- Both designs whose sealed answer says no correct choice exists (`blind-07`, `blind-15`) answer NO_STRATEGY.
- `Seal verified: every sealed answer matches its digest.`
- **Authoring time, as recorded by the test lane:** the 15 pages were turned into cards in 11.4 minutes in all (0.6 to 1.2 minutes each), with 2 fixes after validation. An agent did the translating, not an engineer new to the cards. No human authoring time has been measured.

## How fast: the limits benchmark

`npm run bench` · exit 0 · [report](evidence/2026-12-18/bench-report.md) · run 01:28 IST on 18 Dec, engine as on `main` (commit `410644c`, whose only changes are in the backend) · CPU load 91% before and 76% after ([meta](evidence/2026-12-18/meta.txt)), from other sessions on the machine

- **17 of 17 seed operations answer** inside the browser limits (40,000 states, 5,000 ms), in Node and in headless Chrome 159. The slowest in Chrome, attacking the fixed payment design over 10 mutants, takes 21 ms median.
- The sample design in the journey, in Chrome: the check takes 52 states (8.1 ms median), the choice 76 states (6.7 ms); the fixed design holds over 76 states (3.1 ms), and Break my fix tries 10 changes over 1,356 states in 21 ms.
- A 40,000-state check takes 763 ms in Chrome and a solve 681 ms, under a sixth of the 5 s budget. The state limit, not the clock, ends a large browser check.
- Server side: 50,000 states take 839 ms to check and 759 ms to solve, at a 183 MB peak, inside a resolver's 20 s and the app's 512 MB. The deep check handles 200,000 states in 3,047 ms (check) and 2,723 ms (solve), peaking at 422 MB.
- On 17 Dec, with the machine busier, the same benchmark measured 1,213 ms for the 40,000-state check ([report](evidence/2026-12-17/bench-report.md)). Coord kept the limits at 40,000 states and 5,000 ms (CR-014, CR-015); the report's own suggestion of 20,000 states and 2,000 ms still reasons from the retired 2,000 ms budget.

## Same output, one command: the engine fingerprint

`npm run engine:fingerprint -- --compare` · [output](evidence/2026-12-17/fingerprint.out) · introduced in `864c28a`

It runs check, solve, attack and the replay of every returned execution over 103 results (the fixtures, every model and the seed designs opened up), with the clock frozen so the output does not depend on the machine, and hashes each result.

- **`same output`** on `main` at `8632a25`: `a5f5a2e72d744d24` over 103 results, equal to the committed reference ([output](evidence/2026-12-17/fingerprint-after-reference.out)).
- Before the reference was regenerated, the same command on `c6fd71d` reported 56 of 103 results different, each with the same summary ([output](evidence/2026-12-17/fingerprint.out)). The cause was the stored limits, not the engine: each result records the limits it ran under, and CR-015 raised the browser time limit from 2,000 to 5,000 ms. Recomputed with 2,000 ms, 0 of 103 differed; the reference was then rewritten (`11f1110`) with no verdict, count or trace changed.

## On the demo site: the judge journey

From [`JUDGES.md`](../JUDGES.md), measured on 17 Dec on the development install, driven by browser automation (each step waits a few seconds, so a person is usually faster):

| Pass | Load the sample → Jira issue created | Load the sample → Break my fix result |
|---|---|---|
| 1 | 149 s | not timed |
| 2 | 81 s | 201 s |
| 3 | 70 s | 129 s |

Every pass showed the numbers JUDGES.md lists (52 states, the stop at step 6, no correct choice, 94 then 76 states, Key retention (ticks) is 2 instead of 99 breaking the fix in 9 steps).

## From outside Atlassian: the MCP test (T-017)

Run by the developer on 18 Dec 2026 at about 13:15 IST against the development install, from Claude Code started outside the repository, after turning on the app's tools in Atlassian Administration (Connected apps, Counterplay, Tools) and signing in through OAuth in the client:

- `list-reviews` returned the sample page, HOLDS.
- `break-fix` returned BROKEN on `oneCharge`: key retention 2 instead of 99, with the run and the page sentence it rests on, and the changes it tried, 2 of which break the fix. The client retold the result in its own words, as 6 numbered lines and 6 rows; the tool itself returns the 9-step run and 10 changes tried (2 break, 8 hold), the same as JUDGES.md step 6. The raw tool output is to be pasted here from the production run.

That is a counterexample an outside agent can act on, not only a tool list, so the `rovo:mcp` module ships with six of the agent's actions, all reads; `draft-cards` (the one write) and `read-page` are not exposed.

## The agent drafts cards from a page it has not seen (T-016)

18 Dec 2026, development 3.13.0 (main `1b0d7f8`), on a throwaway page in the developer's personal space with a short lease design written for this test (not the sample, not one of the patterns):

> A worker holds a lease on a job. The worker sends a renew request to the lock service every 2 ticks. The lock service extends the lease when a renew request arrives and replies with an acknowledgement. If the lock service receives no renew request for 4 ticks, it gives the job to a second worker. The network may lose one message, and a message that is not lost arrives within 1 tick. Requirements: Two workers must never hold the job at the same time.

Each run started from the review macro's **Ask the reviewer to draft cards** (prompt "Draft cards for this page from its text."), in a fresh chat; Rovo asks the person to confirm each `draft-cards` call, and each was confirmed. The proposal was discarded between runs.

| Run | Calls | Cards stored | With a page quote | Actors | Messages | Requirement |
|---|---|---|---|---|---|---|
| 1 | read-page, then draft-cards twice (the first refused, the second accepted) | 13 | 13 | Worker 1, Worker 2, Lock service | Renew request, Acknowledgement | Mutual exclusion: `not (w1_has_lease and w2_has_lease)` |
| 2 | read-page, then draft-cards twice (the first refused) | 13 | 13 | Worker 1, Lock service, Worker 2 | Renew request, Acknowledgement | Mutual exclusion: `not (worker1Holds and worker2Holds)` |
| 3 | read-page, then draft-cards twice (the first refused) | 13 | 13 | Worker 1, Worker 2, Lock service | Renew request, Acknowledgement | Mutual exclusion: `not (w1_has_lease and w2_has_lease)` |

Every run also drafted two lease variables, a renewal timer and an expiry timer, and three transitions (send a renew request on the timer, extend the lease on a renew request, give the job to the second worker on expiry). Each answer ended as the prompt asks: the cards are drafts until a person confirms each one, and message losses, crashes and the horizon are set under What can go wrong. The draft screen showed the cards with their quotes ("From the page: ...") and "No message losses enabled".

Before read-page existed (run 0, development 3.12.0, same page), the agent drafted a generic client and server with no quotes: it had no way to see the page's text. The agent does not show why its first `draft-cards` call in each run was refused; the second call, after the server's error, was accepted every time.

## The deep check on the site (F9)

18 Dec 2026, development 3.13.0. Settings set "States the browser check may explore" to 1,000. On a throwaway page, **Start from a pattern** → Lease-protected writes, then 2 faults per execution and a client that may crash, saved as revision 2. The browser check stopped: `STATE_LIMIT: Stopped after 1000 states. Raise the limit or run a deep check.`, with "A write is accepted by the deadline" Unknown. **Run a deep check on the server** went through the Forge queue to the consumer and came back in under 10 seconds:

> Deep check: Violated. Run on the server with up to 200,000 states and 600 s; it explored 1,757 states. The browser's own answer above is unchanged.

Both requirements read Violated in the deep result, each with an execution to play. Settings were set back to 40,000 states and the page was moved to the trash.

## Runs on Atlassian: forge eligibility

`forge eligibility -e development --non-interactive` · [output](evidence/2026-12-18/forge-eligibility.out) · 18 Dec, main `e6535ac` deployed as development 3.11.0: eligible for the Runs on Atlassian program. Every rule Forge checks reads false: no remotes, no Connect modules, no egress (defined, configurable or through a web trigger), no exposed credentials, no personal API tokens.

Re-run after adding `permissions.content.styles: ["unsafe-inline"]` (A1: the theme's style tags were refused by the default CSP): 18 Dec, `cee0cb1` deployed as development 3.18.0, still eligible, every rule false · [output](evidence/2026-12-18/forge-eligibility-3.18.0.out).

Production: 19 Dec, main `f30cdc3` deployed as production 2.0.0 and installed for Confluence and Jira with the 9 scopes and the inline-styles content permission. `forge eligibility -e production --verbose`: eligible, every rule false · [output](evidence/2026-12-19/forge-eligibility-production-2.0.0.out).

## Run it yourself

From a clone, with Node 24 (24.22.1 or later) and `npm install`:

| Evidence | Command | Takes | Pass means |
|---|---|---|---|
| Kill test 1 | `npx vite-node oracle/cli.ts killtest --seed 1 --count 100 --out out1` | about 30 s | `0 disagreements`, exit 0 |
| Kill test 1b | `npx vite-node oracle/cli.ts killtest1b --seed 1 --seed 2 --seed 3 --seed 4 --seed 5 --count 200 --out out1b` | about 90 s | `## Disagreements (0)`, exit 0 |
| Kill test 1c | `npx vite-node oracle/cli.ts killtest1c --seed 1` | about 2.5 min | `Consumer disagreements (0 of 38 operations)`, exit 0 |
| Kill test 2 | `npm run killtest:2` | seconds | `KILL TEST 2: PASSED` |
| Benchmark | `npm run bench` (finds Chrome, or set `CHROME_PATH`; `--node-only` without it) | about 3 min | `17 of 17 ops non-UNKNOWN` |
| Fingerprint | `npm run engine:fingerprint -- --compare` | seconds | `same output` |
| Everything else | `npm test` | about 20 s | every test passes |

Any seed works for the kill tests (`--seed 7`); the numbers above are for the seeds shown. A different machine changes the times, never the verdicts or the state counts, unless a run reaches its time limit (then it answers Unknown, TIME_LIMIT).
