# Architecture: Counterplay for Confluence

> forge-intern architecture phase · 2026-12-15 · based on our platform research notes (research.md, not included here)
> Every module key, manifest field and scope below is copied from a doc page cited in research.md section 1. Anything unverified is marked **unknown**.
> The engine's types and semantics are not repeated here: they are in [engine-contract.md](engine-contract.md), which the lanes treat as frozen once task T-001 closes.

## 1. Summary

Counterplay turns a Confluence design doc into a review you can run. A backend or staff engineer reviewing a design (payment retries, a lease, an outbox, a cache, a rollout) builds **protocol cards** from the page's sentences: actors, state, who can see what, messages, timers, faults and requirements. A deterministic checker then plays every ordering of timeouts, retries, lost and duplicated messages, crashes and pauses within stated bounds. It shows the shortest execution that breaks the design, proves when a service cannot know enough to choose correctly, and attacks a proposed fix by weakening its assumptions one at a time.

It lives where the design lives: a macro on the Confluence page, a home page under Apps, a panel on the Jira issue that carries the saved counterexamples, and a Rovo agent that runs the same checker. No LLM takes part in any verdict, and there is no egress.

## 2. Category and prize targets

| Prize | Target? | How it qualifies (rule text from the skill's `codegeist-2026-reference.md` §5) | What the demo shows |
|---|---|---|---|
| Category: C1 Software Teams | yes | Forge app integrating Confluence, Jira and Rovo | the judge journey in section 11 |
| B1 Best Agents | **yes** | "includes the `rovo:agent` module" | on the design page, the agent is asked "Check this design and show me the shortest failure.", calls `check-design`, and restates the checker's verdict and trace |
| B2 Best Atlassian MCP | **yes** (T-017 passed 18 Dec) | "exposes tools through the Atlassian MCP server using the `rovo:mcp` module" | an outside coding agent lists the reviews, then asks break-fix for the counterexample that breaks the fix |
| B3 Best Teamwork Graph | no | n/a | n/a. Reason: research.md section 2 |
| B4 Best Marketplace app | no | n/a | n/a. Reason: a Jira + Confluence app can only be listed as paid, and a submission wins at most one bonus |

Logic behind each targeted module:
- **B1.** The agent's actions are thin wrappers over the engine, not prompts: `check-design` runs `check`, `find-policy` runs `solve`, `break-fix` runs `attack`, `explain-trace` returns the engine's captions with the sentences each step came from, `draft-cards` validates a proposed card set and stores it as drafts for a person to confirm, `list-reviews` lists the reviews on pages the caller can read (the home list, coord ruling 16 Dec), `read-page` returns the page's title and plain text so the agent can quote it when drafting. The agent can draft and explain; it cannot produce or change a verdict.
- **B2.** T-017 passed on 18 Dec (from an outside client; docs/evidence.md). `rovo:mcp` `counterplay-mcp` exposes six of the agent's actions, all reads (`check-design`, `find-policy`, `break-fix`, `explain-trace`, `list-regressions`, `list-reviews`); `draft-cards` (the one write) and `read-page` are not exposed. No scope was added. What an outside agent gets: `check-design` and `break-fix` return the full failing execution, step by step with the page sentences behind each step; `list-regressions` returns each saved test's title, requirement and status, not its schedule. Widening it to the recorded schedule and model hash is not built.

## 3. Components

```mermaid
flowchart LR
  subgraph Browser["Custom UI (one bundle, static/ui)"]
    HOME[Home: confluence:globalPage]
    MACRO[Review: macro]
    PANEL[Regressions: Jira issue surface]
    WS[Workspace: doc pane, cards, player, proof]
    WK[Web Worker: engine]
  end
  subgraph Forge["Forge functions (src/backend)"]
    RES[resolver]
    ACT[actions]
    CON[consumer: deep check]
    ENG[engine: same module]
  end
  KVS[(Forge KVS)]
  CONF[Confluence REST v2]
  JIRA[Jira REST v3]
  ROVO[Rovo agent]

  HOME --> WS
  MACRO --> WS
  WS --> WK
  WS -- requestConfluence, as user --> CONF
  WS -- invoke --> RES
  PANEL -- invoke --> RES
  RES --> ENG
  RES --> KVS
  RES -- asUser --> CONF
  RES -- asUser --> JIRA
  RES -- queue.push --> CON
  CON --> ENG
  CON --> KVS
  ROVO --> ACT
  ACT --> ENG
  ACT --> KVS
```

| Component | Kind | Responsibility | Code path |
|---|---|---|---|
| Contract | shared types | the model, result and limit types from engine-contract.md; JSON Schema for the model | `src/contract/**` |
| Engine | engine | `validate`, `check`, `solve`, `attack`, `replay`, `hashModel`; pure, runs unchanged in the worker and in Node | `src/engine/**` |
| Resolver | resolver | load and save card sets, recompute and store verdicts, regressions, sample data, settings | `src/backend/resolvers/**` |
| Stores | backend | KVS repositories and the audit log | `src/backend/store/**` |
| Product clients | backend | Confluence and Jira REST calls, permission checks | `src/backend/atlassian/**` |
| Actions | action | the Rovo and MCP tools | `src/backend/actions/**` |
| Deep check | consumer | the same operations with raised limits, progress to KVS | `src/backend/consumer/**` |
| Sample | backend | create and remove the sample design | `src/backend/sample/**`, `models/**` |
| Surfaces | UI surface | home, macro, Jira surface; routing on `view.getContext()` | `static/ui/src/surfaces/**` |
| Workspace | UI | doc pane with sentence highlights, card list and editor, pattern library | `static/ui/src/workspace/**` |
| Player and proof | UI | time-space trace animation with step replay; the "two histories" view; attack list | `static/ui/src/player/**`, `static/ui/src/proof/**` |
| Worker | UI | runs the engine off the main thread, with a main-thread fallback | `static/ui/src/worker/**` |
| Oracle | test | independent brute-force implementation of the contract; model generator; blind designs | `oracle/**`, `test/differential/**`, `test/blind/**` |

## 4. Forge modules (manifest plan)

| Module type | Key | Product | Purpose | Handler | Verified doc URL |
|---|---|---|---|---|---|
| `confluence:globalPage` | `counterplay-home` (route `counterplay`) | Confluence | home: reviewed designs, load and remove sample, settings | resource `ui`, resolver `resolver` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-global-page/ |
| `macro` | `counterplay-review` (layout `block`) | Confluence | status card on the design page; opens the workspace | resource `ui`, resolver `resolver` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/macro/ |
| `jira:issuePanel` | `counterplay-regressions` | Jira | saved counterexamples and their current status; `displayConditions.entityPropertyExists` on property `counterplay`. Ships as `jira:issuePanel`: it shows after one click on the apps button under the issue title (JUDGES.md step 8) | resource `ui`, resolver `resolver` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/ |
| `confluence:contentBylineItem` | `counterplay-byline` | Confluence | status chip in the page byline: 'Counterplay: Violated / Holds / Unknown / not checked', computed at render time by `byline-props` with the finding #1 hash rule; shown only on pages carrying the `counterplay` content property (`displayConditions.entityPropertyExists`, entity `content`), which the first save writes and nothing reads for a verdict (T-207) | resource `ui`, resolver `resolver`, function `byline-props` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-content-byline-item/ |
| `rovo:agent` | `counterplay-reviewer` (name "Counterplay design reviewer", 27 chars) | Rovo | explains and drafts; prompt from `resource:ui;prompts/agent.txt` | actions below | https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/ |
| `action` | `check-design`, `find-policy`, `break-fix`, `explain-trace`, `list-regressions`, `list-reviews`, `read-page` (all `actionVerb: GET`); `draft-cards` (`CREATE`) | Rovo | agent tools | functions `act-check`, `act-policy`, `act-break`, `act-explain`, `act-list`, `act-draft`, `act-reviews`, `act-read` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/ |
| `rovo:mcp` | `counterplay-mcp` | Rovo | shipped (T-017 passed 18 Dec): six read action keys as MCP tools; `draft-cards` and `read-page` are not exposed. Off until a site admin enables the tools | n/a | https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/ |
| `consumer` | `deep-check-consumer` (queue `deep-check`) | n/a | checks with raised limits | function `deep-check` (`timeoutSeconds: 900`, `runtime.memoryMB: 1024`) | https://developer.atlassian.com/platform/forge/manifest-reference/modules/consumer/ |
| `function` | `resolver`, `act-*`, `deep-check` (all keys under 23 chars) | n/a | handlers | `src/backend/index.ts` | https://developer.atlassian.com/platform/forge/manifest-reference/modules/function/ |

`app` block:
- `runtime.name: nodejs24.x` (matches the Node 24.22.3 on the build machine; `nodejs22.x`, `nodejs24.x` and `nodejs26.x` are supported: https://developer.atlassian.com/platform/forge/function-reference/nodejs-runtime/).
- `compatibility: { confluence: { required: true }, jira: { required: false } }`, present from the first deploy because it cannot be changed while installations exist.
- `rovo: { tag, description, keywords }` (tag ≤ 8, description ≤ 100, keywords ≤ 50 characters), present because `rovo:mcp` ships.

`resources`: one, `ui`, path `static/ui/dist`, built with Vite `base: './'`.

## 5. Data flow

### Flow A: review a design

1. **Trigger.** The author opens the macro on the design page, or a design from the home page.
2. **Read.** The front end fetches the page body and version as the user (`requestConfluence`, `GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format`) and asks the resolver for the stored card set, verdicts and regressions. The resolver first confirms the user can read the page (same GET, `asUser`).
3. **Staleness.** The front end resolves every card's quote against the page's current text (contract section 8). Cards whose sentence changed become drafts, and stored verdicts show `NEEDS_RECONFIRM`.
4. **Decide.** The worker runs `check`, and on request `solve` and `attack`, on the current cards. Results appear within the browser limits (40,000 states or 5 seconds) or as `UNKNOWN` with the reason.
5. **Explain.** The player animates the shortest trace one lane per actor; each step highlights its cards and their sentences in the doc pane. For `NO_STRATEGY` the proof view shows the indistinguishable histories side by side. Captions come from the engine's `text` field.
6. **Confirm.** Every card edit is a draft until the author confirms that card. Adopting a policy and saving a regression test each open a dialog that states what will be written and where.
7. **Write and audit.** The resolver stores the card set with the account id and time, appends an audit entry, **recomputes the verdict itself** with the same engine, and stores that. Saving a regression creates or updates the Jira issue, its property and its remote link.

```mermaid
sequenceDiagram
  participant U as Author
  participant UI as Custom UI
  participant W as Worker (engine)
  participant R as Resolver (engine)
  participant K as KVS
  participant J as Jira
  U->>UI: open review
  UI->>R: getReview(pageId)
  R->>K: model, results, regressions
  UI->>W: check(model)
  W-->>UI: VIOLATED + shortest trace
  U->>UI: edit card, confirm
  UI->>W: check / solve / attack
  U->>UI: save as regression test (confirms dialog)
  UI->>R: saveModel + createRegression
  R->>R: recompute check, replay regressions
  R->>K: model, result, regression, audit
  R->>J: create issue, set property, remote link
```

### Flow B: the Rovo agent (and MCP)

1. The user asks the agent on the page. The action handler takes the page id from `payload.context.confluence.contentId` (falling back to a `pageId` input) and the account from `context`.
2. It confirms the user can read the page, loads the stored card set, and runs the engine with a 20-second limit.
3. It returns compact JSON: verdict, per-requirement status, the trace as captions with sentence quotes, the limits used, and whether the result is current. The prompt tells the agent to call an action for every claim, restate the returned verdict, and never turn `UNKNOWN` or `SURVIVED` into "safe".
4. `draft-cards` takes one JSON string, validates it against the model schema, and stores the cards with status `draft` as a proposal (`proposal:{pageId}`, source `agent`; ADR-012), never inside the model. The platform shows its own confirmation card for the `CREATE` verb, and the cards still need confirming in the UI before any `HOLDS`.

### Flow C: deep check and regression recheck

- **Deep check.** When a browser run returns `UNKNOWN` for a state or time limit, the UI offers "Run a deep check". The resolver pushes `{pageId, op, modelHash}`; the consumer runs with a 600-second limit, writes progress and the result to KVS; the UI polls every 2 seconds.
- **Regression recheck.** Whenever a card set is saved, the resolver replays every saved schedule for that page (contract section 5.6) and updates each test's status in KVS and in the Jira issue property, so the issue shows the current status without anyone opening Confluence. Page edits are caught on the next read of any surface (step 3 of Flow A), not by an event.

## 6. Data model and storage

| Entity | Store | Key or schema | Retention | Who can read it | Source for limits |
|---|---|---|---|---|---|
| Card set | KVS | `model:{pageId}` → `{ model, pageVersion, revision, updatedAt, updatedBy }` | until the review is deleted | anyone who can view the page | 240 KiB per value: https://developer.atlassian.com/platform/forge/limits-kvs-ce/ |
| Stored verdict | KVS | `result:{pageId}:{op}` → the engine result computed by the backend | replaced on each save | same | same |
| Regression test | KVS | `reg:{pageId}:{regId}` → `{ title, requirement, schedule, recordedModelHash, recordedPageVersion, issueId?, issueKey?, status, statusDetail?, lastRun, lastRunModelHash }`; a reader shows a stored verdict or status only when its model hash is the stored model's, otherwise UNKNOWN 'not checked since the last save' (review finding #1) | until deleted | same | same |
| Issue index | KVS | `regidx:{issueId}` → `{ pageId, regIds }` | with the tests | internal | same |
| Audit log | KVS | `audit:{pageId}:{isoTime}` → `{ accountId, action, cardIds, hashBefore, hashAfter }` | kept | page editors, on the home page | same |
| Sample ledger | KVS | `sample:meta` → every id the sample created, saved after each step | until the sample is removed | admins | same |
| Job progress | KVS | `job:{jobId}` → `DeepCheckJob` (`src/contract/api.ts`: state queued, running, done or failed; who started it, when; model hash; limits; the result, compact when the full one would not fit, with what was dropped); `job:{jobId}:claim`, written with failIfExists so a redelivered event runs a job once (T-115, CR-013) | kept: no expiry is needed, since a job is small and never re-run | the user who started it, while they can read the page | same |
| Settings | KVS | `settings` → `{ jiraProjectId?, issueTypeId?, limits }` | kept | admins | same |
| Pinned execution | KVS | `pin:{pageId}:{requirement}:{modelHash}` → the inline comment ids one pin created (T-207), so the same execution of the same design is never pinned twice | kept; the comments themselves live on the page and go with it | internal | same |
| Proposal | KVS | `proposal:{pageId}` → `Proposal` (`src/contract/api.ts`): draft cards to add or to replace existing ones, `basedOnRevision`, `source` (`sample` or `agent`) | until confirmed or discarded | anyone who can view the page | same |
| Regression marker | Jira issue entity property `counterplay` (the panel's display condition, `entityPropertyExists`) | `{ pageId, tests: [{ id, title, requirement, status, lastRun }] }`: no page title, so it names nothing that needs the page check; the test title is shown to anyone who can see the issue, and the save dialog says so | with the issue | anyone who can view the issue | 32,768 characters: https://dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json |

The issue property holds only titles and statuses, and it is only the panel's marker (its display condition): anyone who can edit the issue can rewrite it, so the panel never reads tests or statuses from it (review finding #3). The panel looks the issue up as the viewer, takes the page from the issue index `regidx:{issueId}` that only the app writes, and lists the stored tests linked to that issue id with their stored statuses; the schedule and the model stay in KVS, behind the page-permission check. KVS is one store across Confluence and Jira (U1, read on the demo site 17 Dec).

## 7. Permissions, scopes and egress

| Scope | Why it's needed | Used by | asUser / asApp | Source |
|---|---|---|---|---|
| `storage:app` | KVS | resolver, actions, consumer | app | https://developer.atlassian.com/platform/forge/tunneling/ |
| `read:page:confluence` | page body and version; the permission check | front end, resolver, actions | asUser | Confluence v2 OpenAPI |
| `write:page:confluence` | create the sample page | resolver | asUser | same |
| `delete:page:confluence` | remove the sample page | resolver | asUser | same |
| `read:space:confluence` | choose a space for the sample | resolver | asUser | same |
| `read:content-details:confluence` | the settings admin check: the caller's operations from `GET /wiki/rest/api/user/current?expand=operations` (administer on the application) | resolver | asUser | https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-users/#api-wiki-rest-api-user-current-get |
| `write:comment:confluence` | optional "pin this counterexample to the page" inline comments | resolver | asUser | same |
| `read:jira-work` | find a project and issue type; read the issue and its property | resolver (the front end makes no Jira call) | asUser | Jira v3 OpenAPI |
| `write:jira-work` | create the issue, set the property, add the remote link | resolver | asUser | same |

Nine scopes, all granular or product-standard (the ninth, for the settings admin check, coord ruling 17 Dec); no classic Confluence scope, because the page-updated trigger is not used (ADR-006).

**Egress:** none. **Content permissions (decided 18 Dec, A1):** `permissions.content.styles: ['unsafe-inline']`, because `view.theme.enable()` injects `<style>` tags that the default CSP refused (dark theme broke). No `permissions.content.scripts`: the worker runs under `script-src 'self'`. Frozen before the first production install, since changing them later is a major version (https://developer.atlassian.com/platform/forge/versions/). Deploying it to development (3.18.0) needed no install upgrade, and the app stays eligible for Runs on Atlassian.
**Install role:** site admin, on a site with both Confluence and Jira, because both products are selected in Distribution (https://developer.atlassian.com/platform/forge/distribute-your-apps/). Install order: Confluence first, because it is the required product, then Jira from the same link (https://developer.atlassian.com/platform/forge/app-compatibility/); JUDGES.md says so, and the clean-site test (T-015) confirms the exact clicks.

## 8. Trust design

- **Decides vs explains.** The engine sets every verdict. The Rovo agent and every caption only restate engine output. A verdict shown to anyone other than the person who just ran it (the stored result, the Jira status) is recomputed by the backend, never accepted from the browser.
- **Unknown, never a false pass.** Limits, range errors, zero-time loops, unconfirmed cards and unsupported input all return `UNKNOWN` with a reason (contract section 6). A surviving "Break my fix" lists what was tried and is never called a proof.
- **Evidence.** Every trace step names the cards it exercised and each card quotes its sentence. Every verdict states its bounds: actors, fault budget, horizon, states explored.
- **Human confirmation before any write.** Cards are drafts until confirmed one by one. Creating a page, a Jira issue or an inline comment each needs an explicit click on a dialog that says what will be created.
- **Audit trail.** Who changed which cards and when, with the model hash before and after, on the home page.
- **Permission correctness.** Reads go through the user. The resolver and actions return `NOT_VISIBLE` when the user cannot read the page, `NOT_FOUND` when no review exists, and `NEEDS_RECONFIRM` when the page moved on. Card writes require that the user can edit the page, checked with `GET /wiki/api/v2/pages/{id}/operations` (`read:page:confluence`; [Confluence v2 OpenAPI spec](https://dac-static.atlassian.com/cloud/confluence/openapi-v2.v3.json)). The spec does not enumerate the operation strings, so the value that means "may edit" is confirmed on the demo site in T-110; until then the rule is view permission plus the audit entry.

## 9. States per surface

| Surface | Empty | Loading | Error | No permission | Rovo off | Jira not connected | Not configured |
|---|---|---|---|---|---|---|---|
| Home | "No designs reviewed yet" with **Load the sample design** and what it will create | skeleton list | message, retry, error id | lists only pages the user can read | agent tips hidden | "Save to Jira" explained as unavailable | settings show defaults |
| Review macro | "This page has no review yet": **Start from a pattern** (one of five; its cards arrive as drafts with no sentence), and **Ask the reviewer to draft cards** when Rovo is on (the agent's cards arrive as drafts to confirm) | skeleton card | inline message, retry | "You can view this page but not its review" does not occur (same permission); edit controls hidden for viewers | "Ask the reviewer" button hidden (`rovo.isEnabled()`) | regressions kept in Confluence only | first save asks for a Jira project if Jira is connected |
| Workspace | pattern library and blank card set | progress line with states explored | `UNKNOWN` with code and reason; validation errors on the card that caused them | read-only mode | as above | as above | limits at defaults |
| Jira surface | not shown (display condition) | skeleton | message, retry | "You don't have access to the design page" with title and status only | n/a | n/a | n/a |
| Agent | "This page has no review yet; open the Counterplay macro to build one" | n/a | returns `{ error }` with a plain reason | `NOT_VISIBLE` | n/a (everything is also in the UI) | `list-regressions` says so | n/a |

Every operation over about two seconds shows a count that moves (states explored, mutants tried).

## 10. Limits budget

| Function | Expected work | Expected duration | Limit (source) | Mitigation |
|---|---|---|---|---|
| Worker `check` / `solve` | up to 40,000 states (CR-014) | under 0.5 s in Chrome (after the engine speed pass: at least 112 states/ms, so 40,000 states about 360 ms; the slowest seed operation, leases fixed attack, 65 ms) | none from Forge; contract limits 40,000 states, 5 s (CR-015) | `UNKNOWN / STATE_LIMIT`, then deep check |
| Worker `attack` | about 10 to 30 mutants, each a `check` | under 20 s | none | progress per mutant; stop at first violated mutant when the user only wants the smallest |
| Resolver `saveModel` | one `check`, plus a replay per regression | under 5 s typical (T-004: 50,000 states about 1.5 s, 235 to 264 MB peak) | 25 s (https://developer.atlassian.com/platform/forge/limits-invocation/); 512 MB (`app.runtime.memoryMB`) | engine limit 20 s and 50,000 states; on `TIME_LIMIT` store `UNKNOWN` and queue a deep check |
| Actions | one engine operation | under 20 s | 55 s (same) | engine limit 20 s |
| Consumer `deep-check` | up to 200,000 states (CR-010; memory bounds the engine at about 250,000 per GB: T-004 measured 2 to 4 KB per state, 383 to 498 MB peak at 200,000) | about 6 to 7 s at 200,000 states | 900 s, 1,024 MB (https://developer.atlassian.com/platform/forge/manifest-reference/modules/function/) | engine limits 200,000 states, 40,000 information sets, 600 s |
| `invoke` payloads | card set up to about 100 KB | n/a | 500 KB request, 5 MB response (same limits page) | validation caps model size |
| Sample creation | 1 page, 0 to 1 issue | under 10 s | 25 s | ledger saved after each step; visible counter |
| Platform allowance | function time is small because checks run in the browser | n/a | 200,000 GB-s per month (https://developer.atlassian.com/platform/forge/forge-platform-pricing/) | none needed |

## 11. Judge path and seed data

**One-click seed.** "Load the sample design" on the home page creates one Confluence page, "Payment retry design (Counterplay sample)", in the user's personal space or, failing that, the first space they can write to, with the review macro in its body and the card set stored against it. It creates nothing in Jira. Every id goes in the sample ledger, and "Remove the sample" shows exactly what will be deleted before deleting it. No site URL, space key, project key or account id is hardcoded; the Jira project and issue type are discovered when the judge first saves a regression.

**Judge path** (the same journey as the video; order changed 17 Dec after the T-202 dry run, coord ruling: a test can only be saved while a requirement is violated, so it is saved before the fix and turns Guarded after it):
1. Apps → Counterplay → **Load the sample design** → **Open the sample review**.
2. Press play. The animation stops at the client's timeout and asks: Retry or Stop?
3. Either answer reveals the two histories the client cannot tell apart, with the sentences responsible highlighted. Verdict: no correct choice exists.
4. **Save as test** on "At most one charge", in a new Jira issue: the test reads Still failing, and the issue has the scenario in its description and a link back.
5. The page has a "Proposed fix" paragraph whose cards are drafted but unconfirmed. Confirm them (Confirm all); ask "Is there any correct choice?": the policy "retry" is found; adopt it; the check holds, with its bounds and state count, and the saved test reads Guarded.
6. **Break my fix.** The smallest attack: the provider forgets the key before a late retry arrives.
7. **Unscripted.** Let the client see whether the charge exists (add it as a reader of that card), or add any guard, message or requirement of the judge's own. The solver finds the new policy or the new counterexample.
8. Open the Jira issue: the apps button under its title → **Counterplay regressions** (one click; U5) shows the test as Guarded and the design's verdict. Edit the page sentence a card quotes; the review asks for reconfirmation.

Expected numbers for every step are published in the README and the testing instructions so the judge can check them.

**Rovo-off path.** Nothing in the journey needs Rovo. Every agent action except drafting cards from the page's text is also a button in the workspace.

The four other families (leases, outbox, cache, rollout) load from the pattern library, each with its failing design, its fix and its published numbers.

## 12. Architecture decision records

> History: each ADR records a decision as it was made (15 to 17 Dec 2026), and a status may lag. Sections 4 and 7 and `manifest.yml` hold the current state.

### ADR-001: Custom UI for every surface

- **Status:** accepted
- **Context:** the trace animation, the card editor and off-thread checking need a full browser context.
- **Options considered:** UI Kit (native look, no workers, limited drawing); Custom UI (full control, CSP to manage); UI Kit with a `Frame`.
- **Decision:** Custom UI, one bundle for all three surfaces, routed on `view.getContext()`, styled with the Atlassian design system.
- **Consequences:** native look is our job; the worker needs a spike (T-012). One resource keeps the bundle and its cache shared.
- **Sources:** https://developer.atlassian.com/platform/forge/manifest-reference/resources/ ; research.md section 4 (Secure Notes pattern).

### ADR-002: a purpose-built TypeScript checker with discrete time and eager actors

- **Status:** accepted, semantics in engine-contract.md
- **Context:** payments and leases need time (key retention, lease expiry); a bounded "completes by the deadline" claim needs an assumption about how fast actors act.
- **Options considered:** (A) untimed asynchronous model: simplest, but cannot express expiry and makes completion meaningless; (B) discrete clock, eager actors, bounded message delay, faults drawn from a budget; (C) an existing checker compiled to WebAssembly: rejected in the decision record.
- **Decision:** B. Actors act as soon as they can; messages take 0 to `maxDelay` instants; loss, duplication, crash and pause cost the fault budget; reordering is free because channels are unordered.
- **Consequences:** every execution reaches the horizon, so completion is checkable. Zero-time loops must be detected and reported as `UNKNOWN / ZENO`. Clock skew is out of scope and said so.
- **Changes from the locked spec, stated openly:** the "twelve events" bound is replaced by a 12-instant horizon plus state and time limits; reordering is not a budgeted fault; "Break my fix" is defined as single-change attacks on the fix's assumptions; the safe rollout order is found by `solve` with the deployer as the deciding actor.
- **Sources:** research.md section 4 (stateright, pnueli); our notes on formal verification mechanisms (not included here).

### ADR-003: the browser answers instantly, the backend owns anything stored

- **Status:** accepted
- **Context:** in-browser checking gives the edit-and-recheck loop judges should feel, but a stored `HOLDS` computed by a client could be wrong or forged.
- **Options considered:** trust the client; backend only (slow, 25 s cap on every edit); both.
- **Decision:** both. The worker gives immediate results; on save the resolver recomputes with the same module and stores its own result.
- **Consequences:** one engine, two hosts; results are bit-identical apart from `ms`, which the contract requires.
- **Sources:** https://developer.atlassian.com/platform/forge/limits-invocation/

### ADR-004: KVS only, with a small Jira issue property as the cross-product marker

- **Status:** accepted
- **Context:** data is a handful of JSON documents per page; the Jira surface needs a display condition and a status that survives without Confluence open.
- **Options considered:** Forge SQL (query power not needed; adding it later is a major version); Custom Entity Store (indexes not needed); Confluence content properties as the primary store (travels with the page, but ties storage to page write permission).
- **Decision:** KVS with key prefixes; an `counterplay` issue property carrying titles and statuses only.
- **Consequences:** listing uses `beginsWith` queries, at most 100 per page. Depends on shared storage (U1); the fallback in section 6 keeps the feature.
- **Sources:** https://developer.atlassian.com/platform/forge/storage-reference/kvs-api-query/ ; https://community.developer.atlassian.com/t/104127

### ADR-005: one app, Confluence required, Jira optional

- **Status:** accepted
- **Context:** the design lives in Confluence; the regression lives on a Jira issue.
- **Options considered:** Confluence only (loses the Jira close of the loop); two apps (two install links, no shared storage); one app with Jira required (the only entrant with this shape did that, but the design page is the product).
- **Decision:** `app.compatibility` with Confluence required, which is also the official example.
- **Consequences:** single site only; Marketplace listing would have to be paid; cross-product REST is a spike (U2); the compatibility block ships in the first deploy.
- **Sources:** https://developer.atlassian.com/platform/forge/app-compatibility/

### ADR-006: detect page edits on read, not by event

- **Status:** accepted
- **Context:** "prose edits invalidate affected verdicts".
- **Options considered:** `avi:confluence:updated:page` trigger (up to 3 minutes late, needs a classic scope, mixing scope styles is unverified); compare the stored page version with the current one whenever a surface loads.
- **Decision:** on read. It is immediate in front of a judge and needs no extra scope.
- **Consequences:** the Jira issue property is only as fresh as the last save or view; the panel re-reads the page version when it opens.
- **Sources:** https://developer.atlassian.com/platform/forge/events-reference/confluence/

### ADR-007: no Forge LLM; cards come from patterns, hand editing and the Rovo agent

- **Status:** accepted (Forge LLM drafting is unapproved under the cost rule)
- **Context:** the spec used Forge LLMs to draft cards; they have no free allowance and bill the developer for every judge click.
- **Options considered:** Forge LLM with a per-install cap; Rovo agent drafting through `draft-cards` (site's Rovo credits); pattern library plus editor.
- **Decision:** pattern library and editor as the guaranteed path; agent drafting as the assisted path. No `llm` module in the manifest.
- **Consequences:** drafting a brand-new design is slower without the agent. Ambiguous wording is handled by keeping two readings of a card and checking both, showing where the verdicts part.
- **Sources:** https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/ ; research.md section 8.

### ADR-008: no Teamwork Graph

- **Status:** accepted
- **Decision and reason:** research.md section 2. The page-to-issue link is the app's own data, written over REST.

### ADR-009: Jira surface chosen by spike

- **Status:** proposed, closes with T-014
- **Context:** `jira:issuePanel` is hidden until a user adds it from a button.
- **Options considered:** issue panel with `entityPropertyExists`; `jira:issueContext`; `jira:issueActivity`.
- **Decision:** whichever shows on a marked issue with the fewest clicks; the scenario is also written into the issue description, so the regression is readable with no app surface at all.
- **Sources:** https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/

### ADR-010: sentences are anchored by exact quote and highlighted in the app's own doc pane

- **Status:** accepted
- **Context:** a Custom UI iframe cannot touch the host page.
- **Options considered:** inline comments on the page (a real write, exact-match only); a bodied macro wrapping the text (intrusive); the workspace rendering the page text itself.
- **Decision:** the workspace renders the page's text and highlights there. "Pin to page" inline comments are an optional, confirmed write.
- **Sources:** https://developer.atlassian.com/platform/forge/custom-ui/iframe/ ; Confluence v2 OpenAPI (`POST /wiki/api/v2/inline-comments`).

### ADR-011: same-origin Web Worker with a main-thread fallback

- **Status:** accepted pending T-012
- **Decision:** bundle the worker as a same-origin module; if it fails to start, run the engine on the main thread in slices that yield. `blob:` is declared only if the spike needs it.
- **Sources:** https://developer.atlassian.com/platform/forge/manifest-reference/permissions/ ; research.md section 4.

### ADR-012: proposed cards live beside the model, not in it

- **Status:** accepted (coord, 16 Dec 2026)
- **Context:** the judge path needs `solve` on the sample to answer `NO_STRATEGY` (step 3) while the page's "Proposed fix" cards wait, unconfirmed (step 4). A draft card inside the model makes `solve` `UNKNOWN` and `check` provisional, and the fix also changes an existing card (`charge` gets a new guard and effect), which a draft status on a new card cannot express. The agent's `draft-cards` has the same need.
- **Options considered:** (A) a separate proposal per page; (B) a contract change letting `solve` and `check` skip draft additions (rejected: it cannot express a changed card, and it weakens "Unknown, never a false pass").
- **Decision:** A. `proposal:{pageId}` holds draft cards, each an addition or a whole-card replacement, with the model revision it was made against and its source. The stored model stays as confirmed as its author made it. Proposal cards are stored as drafts. Confirming a card means merging it into the model with status `confirmed`, one card at a time, through the normal save (validation, audit, recheck, regression replay); a card merged without the user's confirm stays `draft`, so `check` stays provisional. A proposal made against another revision is shown for rebasing, never merged silently.
- **Sources:** contract sections 5.2 and 5.3 (draft cards); architecture section 11, judge path steps 3 and 4.

## 13. Hard-rule compliance (R1–R13)

| Rule | How the architecture satisfies it | Risk |
|---|---|---|
| R1 Forge | Forge manifest, nine module types, Forge storage | none |
| R2 Atlassian integration | Confluence (macro, global page, REST), Jira (issue surface, REST), Rovo (agent, actions) | none |
| R3 Category | C1 Software Teams | none |
| R4 Installation link | production deploy, Distribution → Sharing, both products selected; tested on a second site in T-015 and again at freeze | install order: Confluence first, then Jira (app-compatibility page); clicks confirmed in T-015 |
| R5 Works as shown | the video is recorded on a provisioned demo site following section 11; expected numbers published | the unscripted step must stay unscripted |
| R6 New after 27 Oct 2026 | first commit 15 Dec 2026 | none |
| R7 Third-party terms | React, Atlassian design system packages, Vite: permissive licences, listed in `THIRD_PARTY.md` | none |
| R8 Original work | own engine and UI; other checkers read for design only, no code copied; Secure Notes (BUSL-1.1) patterns only | none |
| R9 Third-party help | AI coding tools only; disclosed in the form's AI-tools field | none |
| R10 Open-source licences | as R7 | none |
| R11 No Atlassian or Devpost support | none received | none |
| R12 Developer Terms | zero egress; data stays in Forge storage | none |
| R13 English | all materials in English | none |

## 14. Cost

| Resource | Paid? | Decision | Approval |
|---|---|---|---|
| Forge LLM API | yes, no free quota, no Codegeist credits | not used; no `llm` module | not requested |
| Rovo credits | paid by the customer's organisation (https://developer.atlassian.com/platform/forge/forge-platform-pricing/) | used by the agent | n/a |
| Forge compute, KVS, logs | free allowance per app per month | expected well inside it; checks run in the browser | n/a |
| External hosting | none | none | n/a |
| Marketplace paid listing | would be required for B4 | not pursued | not requested |
