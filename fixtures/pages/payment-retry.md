# Payment retry design

The checkout service sends one payment request to the payment provider for each order. The payment provider charges the card when a payment request arrives and replies with a confirmation. The checkout service marks the order as paid when the confirmation arrives.

If no confirmation arrives within 3 ticks, the checkout service may retry the request once or stop. The network may lose one message, and a message that is not lost arrives within 1 tick.

## Requirements

A customer must never be charged more than once. Every order must be charged by tick 8.

## Proposed fix

The payment provider remembers each payment request and does not charge the same request twice. The payment provider may forget a request once the key retention period has passed. The checkout service can look up whether the charge exists before it decides.
