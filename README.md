# Counterplay for Confluence

**Find the failure while it's still a sentence.**

A customer clicks Pay. Checkout sends the request. Nothing comes back. **Do you retry, or do you stop?**

In the design we ship as the sample, both are wrong. Retry can charge the customer twice. Stop can leave the order unpaid. Checkout cannot tell which case it is in, so no amount of careful coding will save it. The design has to change, and Counterplay proves it before anyone writes the code.

[![Watch the 4-minute demo](docs/images/demo.png)](https://youtu.be/chifZEmO104)

**[Watch the 4-minute demo](https://youtu.be/chifZEmO104)** · **[Install it from the Devpost page](https://devpost.com/software/counterplay-for-confluence)** · **[Follow the judge walkthrough](JUDGES.md)**

## What it does

Counterplay turns a Confluence design page into a review you can run. It is for the backend or staff engineer who has to approve a design before it is built.

| | |
|---|---|
| **Finds the shortest failure** | Plays every ordering of timeouts, retries, lost and duplicated messages, crashes and pauses your design allows within the limits you set, then replays the shortest one that breaks it, step by step, beside the sentences it came from |
| **Proves when no choice is right** | Shows two histories your service cannot tell apart, and how each option fails in one of them |
| **Finds the rule that works** | When a correct decision exists, it tells you what it is, and you can adopt it |
| **Attacks your fix** | **Break my fix** changes one assumption at a time and looks for the one that breaks the design again |
| **Keeps the failure as a test** | Saves the failing run to a Jira issue, where it turns Guarded once the design holds |
| **Knows when it's out of date** | Edit a sentence the review relies on, and the result becomes Unknown until you confirm it again |

**Every verdict comes from a deterministic checker, never from an AI model.** A Rovo agent drafts and explains; it cannot decide.

![No correct choice exists: two histories the Checkout service cannot tell apart](docs/images/no-correct-choice.jpg)
*The proof. Checkout sees the same thing in both histories, and each option fails in one of them.*

![Break my fix: a late retry charges the card twice](docs/images/break-my-fix.jpg)
*Break my fix. The design held until the provider forgot the payment key one tick before the retry.*

![The Jira panel reads Unknown after the page changed](docs/images/jira-unknown.jpg)
*One digit changed on the Confluence page, so the saved test in Jira reads Unknown, never a stale pass.*

(The status chip, subtitles, pen marks and timeline in these frames are from the demo video. The screens behind them are the production app.)

## By the numbers

| | |
|---|---|
| **0 disagreements** | with an independent second checker, on 1,000 generated designs |
| **15 of 15** | design pages written blind in plain prose got the right verdict, and none of the 10 failing designs was called safe |
| **1,064** | automated tests passing (648 for the app and checker, 416 for the interface) |
| **468 commits** | on the main branch of the private repository this was built in ([why there is only one here](#development-history)) |
| **0** | outside calls, servers to run, or language models called by the app |

The evidence numbers link to the command that produced them and its raw output in [**docs/evidence.md**](docs/evidence.md), so you can run them yourself.

## Try it (about 5 minutes)

You need a site with Confluence and Jira, and a site admin to install the app from the link on the [Devpost page](https://devpost.com/software/counterplay-for-confluence). Then follow [**JUDGES.md**](JUDGES.md): load the sample, play the execution, choose, save the failing execution as a test in Jira, fix the design, break the fix, and see the test turn Guarded on the Jira issue. JUDGES.md lists the numbers you should see at each step.

To review a design of your own, add the **Counterplay review** macro to its page. A new review starts from one of five patterns (payment retry, lease, outbox, cache, rollout), which you then fit to your page, or from cards the agent proposes for review. Either way, the cards stay drafts until you confirm each one, and nothing reads Holds before that.

## How it differs

- AI document reviewers read the page and give an opinion. Here a deterministic checker plays out every execution within stated bounds, then shows the shortest one that fails, says the design holds within those bounds, or says Unknown with the reason.
- Model checkers (TLA+-style) need a separate specification language and an expert, and live outside the page. Here the cards quote the page's own sentences, each step of an execution shows the sentences it rests on, and the review lives on the page and on the Jira issue.
- Neither shows why no choice is right. When a service cannot know enough to choose, Counterplay shows two histories it cannot tell apart, and the choice that fails in each.
- Then it attacks the fix, and keeps the failing execution as a test on a Jira issue that turns Guarded once the design holds.

## Why trust a verdict

The checker is tested against an independent second implementation, written separately from the same contract without reading the checker's code. From [**docs/evidence.md**](docs/evidence.md), every number re-run on 17 and 18 Dec 2026:

- **0 disagreements** with the independent oracle on 100, then 1,000 generated designs, and on 18 large and edge-case designs. 167 proofs that no correct choice exists, 325 failing executions and 84 strategies were checked independently, with 0 failures.
- **15 of 15** design pages written blind in plain prose got the right verdict once turned into cards, and none of the 10 failing designs was called safe.
- Every seed design answers in the browser well inside the time limit; the sample's check takes 52 states and a few milliseconds.

Each number links to the command that produced it and its raw output, so you can run them yourself.

## What a verdict means

- **Holds** is bounded: no execution within the stated actors, faults and ticks breaks a requirement. The review always shows those bounds.
- **Unknown is never a pass.** When a check reaches a limit, meets an arithmetic overflow, or would pass only on a card not yet confirmed, the answer is Unknown with the reason; a failure already found still reads Violated, marked provisional until every card is confirmed. The browser checks up to 40,000 states or 5 seconds; a deep check on the server goes to 200,000 states.
- **A verdict is about the cards.** Cards quote the sentences they came from; a card with a quote goes stale when that sentence changes. When it does, the review and the page's byline say **needs reconfirming** and show no Holds until the author reconfirms the card.
- Deliberately not modelled: clock skew (pauses are), more than 2 faults or 12 instants per execution, and randomised strategies. The deciding service keeps a durable log. A design that can loop within one instant is reported Unknown.
- Keyboard: re-quoting a card (when its sentence changed on the page) means selecting the new sentence in the page text, which needs a mouse or the browser's caret browsing (F7 in most browsers).

## What it touches

Counterplay asks for 9 scopes, each for a named feature: reading and writing the design page and its byline marker, creating and removing the sample page, posting the pinned comments, checking whether you are a Confluence admin for the settings, creating the Jira issue and its marker for a saved test, and deleting the sample's own Jira issue when you remove the sample. Every call runs as the signed-in user, so it can do only what that user can. Reviews, tests and results live in the app's own Forge storage. The app makes no outside calls and calls no language model. Results leave Atlassian only if a site admin turns on the app's tools for outside AI clients (off by default).

The optional **Counterplay design reviewer** agent in Rovo lists your reviews, runs the checker and explains an execution; it only restates what the checker found. Every check and every result is also a button in the review; only drafting cards from a page's text needs the agent.

**From outside Atlassian (MCP).** The app also offers six read tools to AI clients outside Atlassian, through the Atlassian MCP server: check a design, find a correct choice, break the fix, explain an execution, list saved tests, list reviews. Drafting cards (the one write) and reading a page's text are not exposed. The tools are off until a site admin enables them for the site; each call then runs as the person who signed in from the client. JUDGES.md has the steps.

## Development history

This repository is a clean snapshot, published as a single commit for the Codegeist 2026 judges. Counterplay was built in a private repository between 15 and 19 December 2026: **468 commits on its main branch** (261 commits of work and 207 merges of reviewed branches). That repository stays private because it also holds our planning notes and internal messages. The source here matches its final commit, `f38322f`, which is what runs in production 2.1.0; only planning documents and agent tooling were left out. Commit ids quoted in [docs/evidence.md](docs/evidence.md) refer to that private history.

## For developers

| Path | What it holds |
|---|---|
| [`src/engine/`](src/engine/) | The checker: pure TypeScript, no I/O, the same module in a Web Worker and in Node |
| [`oracle/`](oracle/) | The independent implementation the kill tests compare against |
| [`src/backend/`](src/backend/), [`static/ui/`](static/ui/), [`manifest.yml`](manifest.yml) | The Forge app: resolvers, the Rovo actions, the deep-check consumer, and the Custom UI |
| [`project/engine-contract.md`](project/engine-contract.md) | The card language and the checker's semantics, shared by every part |
| [`project/`](project/) | Architecture and design decisions |

```
npm install
npm test                    # the backend, contract and engine suites
npm run typecheck
npm --prefix static/ui install
npm --prefix static/ui test # the UI suite
```

The kill tests, the benchmark and the engine fingerprint each run with one command; see the table at the end of [docs/evidence.md](docs/evidence.md).
