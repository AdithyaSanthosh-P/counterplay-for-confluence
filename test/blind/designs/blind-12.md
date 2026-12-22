# Releasing a reserved video encoder

The reservations service leases an encoder to the preview job from tick 0 until the start of tick 3. The live stream has the next booking, from tick 3 through tick 5. At tick 3 the service assigns the encoder to the stream in one step, whether the preview booking is still on the books or has been released.

The preview worker finishes its clip and issues one early release at tick 1. It addresses the release by encoder ID. The service handles it by clearing the reservation for that encoder if there is one. The stream needs the encoder for the whole broadcast and sends no release.

Only the service can see the current reservation. The preview worker knows its schedule and has no booking lookup or reply. It can pause once for up to 2 ticks at any time. If it misses its scheduled callback it runs it immediately on resuming. The service clock continues during a pause.

The release takes 0 or 1 tick to arrive. A delivery and assignment due in the same tick can run in either order. No message is lost or duplicated, no other pauses occur and neither process crashes. There are no retries. We’ll review the booking through tick 5.

## Requirements

The preview booking must have ended by the end of tick 3.

From assignment through tick 5 the live stream must retain its reservation without interruption.
