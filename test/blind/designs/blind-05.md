# Traffic ramp for the ranking canary

At tick 0 the gateway routes five percent of searches to the new ranker. The release controller starts a 3-tick rollback timer and sends a ramp command to route all searches to the new ranker. The gateway applies each routing command on receipt. A rollback command directs all searches to the old ranker.

The probe service sends a passing report at tick 1 from its scheduled canary sample. If the controller receives it while the timer is running, it approves the release and cancels the timer. If the timer fires first, the controller records a rollback, sends the rollback command and closes the review. A later report has no effect.

The ramp travels through the configuration queue in 0 to 4 ticks. The report takes 0 to 3 ticks and the rollback uses a channel that takes 0 or 1 tick. Any order is possible, including either order for events due together. There is no loss, duplication, crash or pause.

The controller sees the report and its own review state. The gateway sees its current split and arriving commands, with no review status or sequence number. The probe has no input from the controller. There are no retries or further routing changes through tick 4.

## Requirements

At the end of tick 4 an approved release must have all searches on the new ranker.

At the end of tick 4 a release marked for rollback must have all searches on the old ranker.
