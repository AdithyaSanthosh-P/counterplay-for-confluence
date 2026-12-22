# Indexing a podcast transcript

Search builds a separate index for each podcast episode. The indexing window runs from tick 0 through tick 2. At the start there is no transcript or index for this episode and the outbox is empty.

At tick 0 the transcription service commits the text and a pending outbox row in one transaction. The feeder watches the table. As soon as the row is there, it runs DELETE RETURNING and keeps the returned job in memory. It immediately takes a second step to send a build request and clear its in-memory job. The search worker builds the index on each delivery, in the same step as receipt.

The feeder can crash once, even between two steps in the same tick. It restarts in that tick with empty memory and resumes watching the durable table. A crash leaves sent requests in transit. Each request arrives within 2 ticks, including the possibility of immediate delivery. There is no loss, duplication, pause or other failure.

The feeder sees only the outbox and its local job. Search sees requests and its own index, and sends no acknowledgement. The transcription service does no further work after commit. There are no timers or retries.

## Requirements

Search must build the episode index at most once.

The episode must be searchable by the end of tick 2.
