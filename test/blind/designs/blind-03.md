# Closing the hold on a bike rental

A rider has returned a bike. At tick 0 the acquirer has an unused authorization for the full fare. The hold is valid through tick 3 and expires at the start of tick 4. We’ll track settlement through tick 5. Both systems use the same clock.

The dock sends a capture against that authorization at tick 0 and starts a 3-tick timer. A receipt closes the rental and cancels the timer. If the timer fires first, the dock resubmits the same capture once and waits for a receipt without another timer. The first receipt closes the rental even after resubmission. Further receipts have no effect.

On delivery the acquirer settles an unused hold if it is still valid and immediately sends a receipt. It records settlement in that same step. A request for an already settled hold gets another receipt even after expiry. An expired, unused hold is declined without a receipt.

Each capture and each receipt takes 0 or 1 tick. At most one message in total can be lost, in either direction. There are no duplicates, pauses or crashes. The dock sees only its own rental state, timer and receipts. Only the acquirer can read its settlement records.

## Requirements

A ride must never generate a second settlement.

The acquirer must have settled the fare against the original hold by the end of tick 5.
