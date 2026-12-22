# Kill test 2 · Blind design review (T-203)

Can a reviewer turn a backend design page into cards that preserve its verdict?
The independent test lane wrote 15 pages, three each on payment retries, leases,
transactional outboxes, cache invalidation and rollouts. Ten contain a failure
within the stated bounds and five meet their requirements. This test measures
the complete path from prose to an engine verdict.

## Translation

**L1 reads only `test/blind/designs/**` as input. L1 must never open
`test/blind/sealed/**`.** Write one independent `counterplay.model/1` card set
per page under `test/blind/translations/`, keeping the same base name
(`blind-01.md` becomes `blind-01.json`). Record the time spent on each design.
Finish and freeze all 15 translations before the reveal.

## Seal and reveal

Keep a copy of `seal.json` from before translation. Each key is a design ID.
Its value is the lowercase SHA-256 digest of the exact bytes of
`sealed/<id>.json`, including whitespace and the final newline. Verify against
that original manifest before scoring. Do not reformat the answers or regenerate
the seal during translation or scoring.

Each sealed answer contains an independent card set, its verdict, a reason and
a `noStrategy` flag. The `requirement` field quotes the failing sentence
verbatim and is empty when all requirements hold. The test in `sealed.test.ts`
checks the seal, runs the oracle, replays violations and checks decision
dilemmas with `solve`.

L1 will add `npm run killtest:2` for the reveal. The script will check the
translations with the engine, compare the verdicts by ID with the sealed answers
and print a confusion table. Keep `UNKNOWN` visible and count it as a miss.
T-203 needs at least 12 correct verdicts and zero planted failures reported as
`HOLDS`. Report any such false pass the same day.
