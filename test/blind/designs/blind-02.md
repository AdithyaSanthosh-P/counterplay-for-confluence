# Fare updates at a station kiosk

The kiosk quotes a cached fare while the timetable service distributes the next tariff. At tick 0 the service and the kiosk both have revision 4. The kiosk’s minimum acceptable revision is also 4. The tariff change window ends at tick 3.

The service sends the usual refresh carrying revision 4 at tick 0. At tick 1 it adopts revision 5 and sends two messages together, a change notice naming revision 5 and a refresh carrying the new fare. The old refresh takes 0 to 3 ticks. Each of the other two messages takes 0 to 2 ticks. The channels impose no ordering, even on deliveries in the same tick.

On the notice the kiosk raises its minimum to 5 and evicts any entry below that minimum. On a refresh it installs the fare if the revision meets the minimum and is at least as recent as the cached entry, treating an empty slot as older than any fare. Otherwise it discards the refresh. Each handler is atomic. Only a cached fare is available for quotes.

At most one message of any kind can be duplicated. Both copies keep the original deadline. Nothing is lost. Neither process pauses or crashes. There are no other refreshes or timers. Each side sees its own state and incoming messages only.

## Requirements

Once the kiosk processes the change notice it must never offer revision 4 again.

At the end of tick 3 the kiosk must be able to quote revision 5 from its cache.
