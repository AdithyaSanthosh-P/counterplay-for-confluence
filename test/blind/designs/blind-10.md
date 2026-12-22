# Parcel status on the collection board

The board shows the last status it has received for a parcel. We’ll follow one parcel from tick 0 through tick 4. Initially the counter and board both show In transit, and the counter’s outbox is empty.

At tick 0 the clerk scans the parcel onto the shelf. At tick 1 the clerk scans it again at handover to the recipient. Each scan commits the new counter status and a separate outbox row in one transaction. The rows carry Ready and Collected respectively.

The dispatcher can read and mark the rows but cannot read the parcel record or the board. As soon as a row is pending it sends that row’s status and marks the row forwarded in one step. It sends in scan order. The board replaces its display immediately on each delivery. Only the status and parcel ID are in the payload. The board cannot query the counter.

Each update can take 0 to 3 ticks on the delivery network, in any order. Updates at the same tick are also unordered. No message is lost or duplicated. No process crashes or pauses. There are no timers, acknowledgements or repeat scans.

## Requirements

The board must never show Collected before the handover scan commits.

At the end of tick 4 the collection board must show the parcel as Collected.
