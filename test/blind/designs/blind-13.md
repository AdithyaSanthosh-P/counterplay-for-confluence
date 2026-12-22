# Negative lookups for invitation links

Before an organizer publishes a link, previews often request it several times. The link service caches both Found and Missing answers. At tick 0 its cache is empty and the directory has no entry. The organizer publishes the link at tick 1. In one transaction the directory creates the permanent entry and sends a purge to the link service.

Preview requests arrive at ticks 0 and 2. A guest opens the same link at tick 4. The link service handles each request atomically. On a hit it uses the cached answer. On a miss it reads the directory synchronously, caches the result and uses it. After either kind of lookup it sets the entry’s expiry timer to 3 ticks from that lookup, replacing the previous timer.

Expiry or receipt of a purge drops the entry and cancels any running timer. A purge takes 0 or 1 tick and may be lost once. A request, purge and expiry in the same tick can run in any order. The scheduled requests always happen. No message is duplicated and there are no crashes, pauses, retries or other losses.

The directory cannot see the cache. The link service consults the directory only on a miss and records the guest’s response when it serves the request. We’ll track the link through tick 5.

## Requirements

A preview or guest must never receive Found before publication.

The guest opening the link at tick 4 must receive Found.
