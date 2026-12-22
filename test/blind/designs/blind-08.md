# Publishing map tiles across a lease change

Two renderers take consecutive leases for the same tile. The night renderer holds ticket 1 at tick 0 and submits one compressed tile then. At the start of tick 2 the day renderer takes ticket 2 and immediately submits one display-ready tile. Neither renderer sends again. Each knows only its own scheduled lease and tile. Ticket 2 lasts through tick 5.

The tile server starts with an empty display and a fencing counter of zero. A submission carries its ticket. On receipt the server discards a ticket below the counter. Otherwise it advances the counter to that ticket and admits the tile. It sees its own queue, display and counter, with no lookup of the current lease.

The server installs an admitted display-ready tile in the admission step. For an admitted compressed tile it starts a 2-tick decompression timer. When that timer fires, the server installs the decoded tile using the admission recorded at intake. Each install replaces the displayed tile.

The night submission takes 0 to 3 ticks. The day submission takes 0 or 1 tick. Delivery and timer callbacks in the same tick may run in either order. Nothing is lost or duplicated, and neither renderer nor the server can crash or pause. We’ll observe the display through tick 5.

## Requirements

Once the day tile is on display the night tile must never replace it.

The display must contain a tile by the end of tick 3.
