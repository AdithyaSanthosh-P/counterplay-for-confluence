# Member pricing at a festival stall

The stall keeps a local cache of festival memberships so it can print prices without a round trip. At tick 0 both the registry and the stall list one shopper as a member. The stall has yet to receive today’s refresh. No sale has been priced.

At tick 1 the registry processes the renewal batch. The shopper either renews or lapses in that batch. The registry records the outcome and sends one refresh containing the resulting membership status, all in one step. That status stands through tick 4. The refresh takes 0 or 1 tick and may be lost. This single loss is the only permitted failure. There are no duplicates, crashes or pauses.

The stall replaces its cache entry on receipt and records that today’s refresh arrived. At tick 3 it must print exactly one price. With a refreshed entry it prints the member price for an active membership and the standard price otherwise. With only the previous entry the stall must choose between honoring the entry and charging the standard price. We have left that policy open.

The stall remembers its own actions, clock and incoming refreshes. It cannot look up the batch result or see network status. The registry cannot see the sale. There are no retries, timers or later corrections.

## Requirements

The printed price must agree with the registry, with the member rate for a member and the standard rate for a nonmember.

The stall must have printed a price by the end of tick 3.
