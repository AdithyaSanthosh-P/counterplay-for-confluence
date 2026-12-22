# Renewing the morning export slot

At tick 0 a coordinator has leased the empty export slot to the primary builder under ticket 7. The lease expires at the start of tick 3. A standby builder has a second copy ready. Both builders and the coordinator use the same clock. The export window closes at the end of tick 7.

The primary sends one renewal for ticket 7 at tick 1 and one finished file tagged 7 at tick 3, without waiting for confirmation. On a renewal received before tick 3, the coordinator moves the expiry to the start of tick 5. It ignores later renewals. If the slot is still empty at expiry, the coordinator immediately switches the lease to ticket 8 and sends a work order to the standby. Ticket 8 lasts through tick 7. The standby returns its prepared file tagged 8 immediately on receipt.

The coordinator publishes an incoming file in the delivery step only if the slot is empty and the ticket matches the current, unexpired lease. A file arriving exactly at expiry is too late for that lease, even if the handoff has yet to run. Publication closes the slot. Only the coordinator reads the slot and lease records. The builders know their own schedule or work order and have no other feedback.

Each message takes 0 or 1 tick in any order. Allow one incident total, either a lost renewal or a primary pause of up to 2 ticks at any time. A pause leaves the clock running. The primary sends overdue items on resuming, in either order if both are due. There are no other losses, duplicates, crashes, pauses or retries.

## Requirements

Once the standby takes over, the coordinator must never publish the primary’s file.

The export slot must contain a published file by the end of tick 7.
