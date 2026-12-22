# Kill test 2: translation notes (T-203)

Translator: a helper agent working in L1's place, in its own worktree (`lane/L1/T-203-translate`). Input was
`test/blind/designs/*.md` only. No sealed file, the seal manifest, `oracle/**` or `test/differential/**` was opened.

How the card sets were made: one TypeScript file per design in `src/` (cards built with `src/kit.ts`, which throws if a
quote is not on the page), written to `blind-NN.json` by `npm run translations:build`, which also validates. Every
card is `confirmed` and quotes its page sentence exactly (occurrence 0). The translations were committed (frozen) in
43f0cfa before the engine's check or solve ran on any of them. Verdicts are in `verdicts.json`.

Conventions used in every design:
- The horizon is the last tick the page names. A completion deadline is the tick the requirement names.
- "At tick N, X does Y" is an internal transition guarded by `now >= N` (internal transitions are urgent, so they fire at N).
- A var that exists only to state a requirement (for example "the day tile has been shown") carries a note that says so.
- A message that the page says nothing more about is not losable or duplicable; the fault budget is the page's count of incidents.
- A receipt that "has no effect" is an explicit no-op receive transition where the page says so; elsewhere the engine's `ignore` covers it.

## Minutes

Times from `date` at the start and end of each design (reading, writing the cards, validating).

| Design | Start | End | Minutes |
|---|---|---|---|
| blind-01 | 11:47:06 | 11:48:20 | 1.2 (includes writing the translation kit and build script) |
| blind-02 | 11:48:20 | 11:49:04 | 0.7 |
| blind-03 | 11:49:04 | 11:49:40 | 0.6 |
| blind-04 | 11:49:40 | 11:50:28 | 0.8 |
| blind-05 | 11:50:28 | 11:51:11 | 0.7 |
| blind-06 | 11:51:11 | 11:51:49 | 0.6 |
| blind-07 | 11:51:49 | 11:52:29 | 0.7 |
| blind-08 | 11:52:29 | 11:53:14 | 0.8 |
| blind-09 | 11:53:14 | 11:53:51 | 0.6 |
| blind-10 | 11:53:51 | 11:54:25 | 0.6 |
| blind-11 | 11:54:25 | 11:55:10 | 0.8 |
| blind-12 | 11:55:10 | 11:55:47 | 0.6 |
| blind-13 | 11:55:47 | 11:56:54 | 1.1 (includes one validation fix) |
| blind-14 | 11:56:54 | 11:57:40 | 0.8 |
| blind-15 | 11:57:40 | 11:58:30 | 0.8 (includes one validation fix) |
| **Total** | 11:47:06 | 11:58:30 | **11.4** |

## Edits after validation (before any check or solve ran)

- blind-13: `validate` gave TYPE_ERROR, because the cache enum (`empty`, `found`, `missing`) and the answer enum (`none`, `found`, `missing`) differed. The cache now uses the answer enum, with `none` meaning the cache holds no entry.
- blind-15: `validate` gave TYPE_ERROR, because the tag's field type (`classic`, `packed`) differed from the stored-tag slot (`none`, `classic`, `packed`). The field now uses the slot type. The publisher only ever sends `classic` or `packed`.

No card set was edited after the engine ran.

## Per design: sentences hard to express, ambiguities, resolutions

**blind-01 (podcast index outbox).** "Searchable" is read as "the index has been built at least once". The restart needs no restart card. The crash resets the in-memory job (a non-durable var), and the feeder's normal "take the row" transition is what "resumes watching the durable table". The outbox row is a shared var: the feeder reads and writes it, and the transcription service writes it.

**blind-02 (kiosk fare).** The old refresh (0 to 3 ticks) and the new refresh (0 to 2 ticks) are separate message types, because `maxDelay` cannot depend on a field. "Never offer revision 4 again" is read as "after the notice, the cached revision is not 4", because only a cached fare can be quoted. An empty slot is revision 0, older than any fare. "Raises its minimum to 5" sets the minimum to the notice's revision, which is always 5.

**blind-03 (bike hold).** "Valid through tick 3 and expires at the start of tick 4" becomes: settle only if `now <= 3`. "A second settlement" is tracked with a settlement counter. "Further receipts have no effect" is an explicit no-op.

**blind-04 (export slot lease).** Ambiguous: "Once the standby takes over". I read it as the coordinator switching the lease to ticket 8, not as the standby receiving the work order. The safety predicate is "not (ticket 8 and the published tag is 7)". The renewal carries ticket 7 as a field, but the coordinator does not check it, because the page states no check. Expiry is stored as the start-of-tick instant (3, then 5 after a renewal, 8 for ticket 8, which "lasts through tick 7"). "A file arriving exactly at expiry is too late" becomes `now < expiry`. The single incident is fault budget 1, covering a lost renewal and a primary pause of up to 2 ticks. "Overdue items in either order" is two internal transitions, both enabled on resume.

**blind-05 (canary ramp).** The probe's report "at tick 1" is internal with `now >= 1`. The review state adds `notStarted` so the controller's tick-0 start is one transition. "While the timer is running" is the review state `open`.

**blind-06 (studio deposit).** "Restarts the timer only after the second send" becomes two timeout transitions with disjoint guards: send 2 restarts the timer, send 3 does not. Credit vars range 0 to 16, so an over-refund shows as a violation and not as a range error.

**blind-07 (festival stall).** "Either renews or lapses" becomes two internal registry transitions at tick 1, and the adversary picks one. The horizon is 4 ("That status stands through tick 4"). The printing deadline is 3. The open policy is the decision `previousEntryPrice` (honor the entry, or charge standard), with no policy set. With a refreshed entry the price is deterministic.

**blind-08 (map tiles).** The night and day submissions are separate message types (different senders and delays). `dayShown` records "once the day tile is on display" for the requirement. The decode timer's install uses the admission recorded at intake, with no new counter check, as written.

**blind-09 (compact frames).** Readings carry a reading number field ("one distinct reading"). The send schedule at ticks 0, 2 and 4 is `now >= 2 × readings sent`.

**blind-10 (parcel board).** The parcel ID is a field with one possible value. "Sends in scan order" becomes: the Collected row is not forwarded while the Ready row is pending.

**blind-11 (royalty batch).** "Drops the initial queued guest instruction" becomes: only the queued-guest message type is losable (only one is ever sent; the resend is the direct type). "Makes one extra copy of an in-flight payroll receipt" becomes: payroll receipts are duplicable. The fault budget is 2. The runner counts every receipt, duplicates included, as written.

**blind-12 (video encoder).** The live stream is an actor with no transitions ("sends no release"). "The preview booking must have ended" becomes "the reservation is no longer the preview's". "From assignment … without interruption" is a safety predicate: once assigned, the reservation is the stream's.

**blind-13 (negative cache).** The organizer and the directory are one actor, because the publish is a directory transaction. Requests are scheduled internal transitions of the link service at ticks 0, 2 and 4, not messages, because no sender is described. The answers given are recorded in `lastAnswer` and `guestAnswer`, which the page asks for ("records the guest's response"). The guest's requirement is checked at tick 4 (horizon 5).

**blind-14 (statement drawer).** The drawer is an enum of filing orders (empty, S, A, SA, AS, other), where `other` is any repeated or longer sequence. The worker's mode is in memory, and the restart card sets it to draining ("resumes in draining mode regardless"). The scan's done flag is durable ("survives a restart"). "Both documents filed" means SA or AS.

**blind-15 (format rollout).** "Upgrades or leaves it on classic" becomes two internal publisher transitions at tick 1. The routing choice without a tag is the decision `routeWithoutTag`, with no policy. The publisher's build var is never read by a transition (a validation warning). It is kept because the page states it.
