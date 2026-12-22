# Dispatching preview jobs during a format rollout

The publishing fleet is moving from the classic bundle format to a packed format. Each renderer pool supports just its own format. We’ll follow one preview through tick 4. The publisher starts on the classic build. At tick 1 the deployment either upgrades this publisher or leaves it on classic for the rest of the run.

In that same tick, as part of applying the deployment outcome, the publisher writes an immutable bundle using the resulting build. It sends a job reference on the work queue and a format tag on the metadata stream. The reference takes 0 or 1 tick and the tag takes 0 to 2 ticks. Delivery order is unrestricted, including within a tick.

The dispatcher stores the tag on arrival. On receiving the reference it must immediately send it to one pool. With the tag it uses the matching pool. Otherwise it has a routing choice between classic and packed. The reference is opaque. The dispatcher remembers its own events and their times but cannot inspect the bundle or the publisher’s build. A later tag cannot change a dispatch.

Routing to either pool takes 0 or 1 tick. On receipt the selected pool reads the stored bundle directly and renders it immediately if compatible. It rejects any other format. No job has run initially. There is no retry, fallback, timer, message loss, duplication, crash or pause.

## Requirements

A renderer must never reject the preview for a format mismatch.

The dispatcher must have routed the job by the end of tick 2.
