# Returning the balance of a studio deposit

A studio booking with a ten-credit deposit got a partial refund before cancellation. At tick 0 the wallet’s booking record shows three credits refunded and the customer has received those three credits. The cancellation desk now has through tick 6 to return the balance.

At tick 0 the desk sends a target of ten refunded credits and starts a 2-tick timer. On each timeout without a receipt it sends the same target again, up to three sends in all. It restarts the timer only after the second send. The first receipt marks the cancellation complete and cancels any timer. Later receipts are ignored. A timeout and a receipt due together can run in either order.

The wallet serializes updates for the booking. In one transaction on delivery it credits the customer with the positive difference between the target and the recorded total, advances the recorded total by that amount and sends a receipt. If the total already meets the target, it just sends a receipt. Only the wallet reads these balances. The desk knows its send count, timer and receipts.

Requests and receipts each take 0 or 1 tick. Up to two messages in total may be lost in either direction, including both on the same channel. Messages may arrive out of order. There are no duplicates, crashes or pauses.

## Requirements

The customer must never receive more than ten credits in refunds for this booking.

By the end of tick 6 the customer must have received all ten credits.
