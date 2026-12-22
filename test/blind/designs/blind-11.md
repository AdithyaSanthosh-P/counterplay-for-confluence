# Settling a two-author royalty batch

The publisher owes one share each to a staff author and a guest author. Both balances start at zero. At tick 0 the batch runner sends one instruction to payroll and one queued instruction to the guest payout gateway, starts a 3-tick timer and begins counting receipts from zero.

Payroll credits the staff share on first delivery and returns a receipt. It checks the batch on repeats and replies without crediting again. The gateway handles both queued and direct instructions for the guest. It posts the share only if the batch has no guest posting yet and returns a receipt in either case. Each handler posts and replies in one step. Each payment system sees only its own ledger and incoming instructions.

The runner adds one to its count for each receipt until the count reaches two, then closes the batch and cancels the timer. If the timer fires with fewer than two receipts, it resends both instructions once over direct connections and sets no further timer. The runner retains only the receipt count and its dispatch state. It has no balance lookup.

All instructions and receipts take 0 or 1 tick, in any order. Allow up to two faults total. Each fault either drops the initial queued guest instruction or makes one extra copy of an in-flight payroll receipt, with the original deadline. No other messages can be lost or copied. Neither a crash nor a pause is in scope. We’ll follow both postings through tick 5.

## Requirements

Neither author may receive more than one share from this batch.

Both authors must have their share by the end of tick 5.
