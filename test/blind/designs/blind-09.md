# Enabling compact frames on the metering stream

The meter starts with a legacy encoder. Its archive reader starts on the old build, which accepts legacy frames only. The new reader accepts both legacy and compact frames. It installs at tick 1 and sends a readiness notice to the meter in that same step. The new build stays installed through tick 6.

The meter switches to compact encoding on the first readiness notice. Repeated notices do nothing. At ticks 0, 2 and 4 it sends one distinct reading in the format selected at send time. A notice and a send in the same tick can run in either order. The meter can see its clock and received notices, with no access to the build number at the archive.

The reader checks each frame on delivery against its installed build. It appends a supported reading to the initially empty archive and records whether it has stored a compact frame. It counts an unsupported frame as a discard. The reader knows its own state and the incoming format. There are no acknowledgements or retries.

Each frame and each readiness notice travels independently for 0 to 2 ticks. At most one notice can be duplicated, with both copies due within the original 2 ticks. No frame can be duplicated. There are no losses, crashes or pauses. Processing on receipt is immediate through tick 6.

## Requirements

The archive reader must never discard a reading for an unsupported format.

By the end of tick 6 the archive must contain all three readings including at least one compact frame.
