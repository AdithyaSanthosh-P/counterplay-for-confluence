# Filing account statements from an outbox

We’re adding a statement drawer to the account portal. The billing database starts with an empty outbox and an empty drawer. At tick 0 billing commits a monthly statement and its outbox row together. At tick 1 it commits an adjustment and a second row in the same way. Each transaction also sends a wake-up to the filing worker.

The worker has access to the outbox and the drawer. Only the worker can read or write the drawer. On a wake-up the worker enters draining mode. A clock-driven scan at tick 3 also puts it in draining mode, even if it is already working. The scan runs once. In this mode it immediately takes the oldest pending row, appends the named document to the drawer and removes that row in a single database transaction. It repeats without delay until a check finds no rows, then goes idle. It starts idle.

A wake-up takes 0 to 2 ticks. The two can arrive in either order. There can be at most one incident in total, either a lost wake-up or a worker crash. No messages are duplicated. A crash leaves both tables and messages in transit intact. The worker restarts in the same tick and resumes in draining mode regardless of its previous state. The scan schedule survives a restart. Billing cannot crash and there are no pauses or other retries. We’ll review the drawer through tick 4.

## Requirements

At all times the drawer must be empty, contain only the monthly statement, or contain exactly the statement followed by the adjustment.

Both documents must be filed by the end of tick 4.
