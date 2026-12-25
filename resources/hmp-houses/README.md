# hmp-houses

`hmp-houses` is Foundations's character-scoped Hogwarts house and House Cup service. It keeps durable
membership and point history in MySQL, projects membership into `hmp-core` groups, and applies the
selected character's house through the mod's native `player.house` property.

## Membership

```ts
const Houses = Imports.get("hmp-houses");

await Houses.membership.set(player, "gryffindor", {
    resource: "hmp-sorting",
    actor: player,
    reason: "Sorting ceremony",
});

const membership = await Houses.membership.get(player);
await Houses.membership.clear(player, {
    resource: "hmp-admin",
    actor: administrator,
    reason: "Correcting an invalid assignment",
});
```

Membership belongs to the active character, not the account or network player. On character load the
service:

1. reads the authoritative `hmp_house_memberships` row;
2. maintains exactly one projected group such as `house:gryffindor`;
3. assigns native `player.house`, causing Hogwarts Legacy to rebuild house-aware robes and crests.

A character without an assignment is synchronized as native `Unaffiliated`, preventing one character's
house from leaking across a character switch. Clearing membership removes every Foundations-owned
`house:*` projection. Other resources should normally check `hmp-core` groups rather than importing
this resource just for access control.

Every actual transition is written to `hmp_house_membership_audit`. Reassigning the same house is an
idempotent no-op and does not manufacture another audit row.

## House Cup points

Every consequential caller supplies a stable reference:

```ts
const transaction = await Houses.points.award("gryffindor", 25, {
    reference: `quidditch:${match.id}:winner:gryffindor`,
    resource: "hmp-quidditch",
    actor: referee,
    reason: "Won the fixture",
    metadata: { matchId: match.id },
});
```

`award` accepts a positive amount, `deduct` accepts a positive amount and records it as negative, and
`adjust` accepts an explicitly signed amount. The reference is globally unique. Repeating the same
operation returns its completed transaction without changing the standing twice; reusing the reference
for a different house, amount, actor, or resource is rejected.

The ledger records a pending row before applying its standing update. Applying the balance and completing
the transaction occur in one MySQL transaction. A process interruption between those phases leaves a
visible pending row that `points.recover(reference)` can safely finish. Rejected operations are marked
failed rather than remaining capable of applying unexpectedly later.

```ts
await Houses.points.standings();
await Houses.points.get("ravenclaw");
await Houses.points.history("ravenclaw", 50);
await Houses.points.history("ravenclaw", 50, { resource: "hmp-quidditch", since: Date.now() - 3_600_000 });
await Houses.points.total("ravenclaw", { resource: "hmp-quidditch", since: midnight });
await Houses.points.pending(50);
```

`history` returns at most 200 rows, newest first, from every resource unless a filter narrows it. A
filter takes a `resource` and a `since` moment; `since` is sent to MySQL as an age against its own clock,
so the session time zone does not shift the window. `total` sums a house's rows that did not fail
(completed and pending) with no row limit, which is what a cap or quota should read.

`allowNegativePoints` controls whether deductions may take a house below zero. JavaScript safe-integer
limits are enforced even though MySQL can store larger values.

## Common rooms

A character may enter other houses' common rooms besides their own, for staff or guests. The entrance
opens for them as it would for a member of that house, with the game's own animation; their house, robes
and respawn stay as they are. Grants belong to the character, are kept in its `hmp-core` metadata, and are
applied whenever the character loads:

```ts
await Houses.commonRooms.grant(player, "slytherin");   // or a character id
await Houses.commonRooms.revoke(player, "slytherin");
await Houses.commonRooms.list(player);                 // ["ravenclaw"]
await Houses.commonRooms.clear(player);
```

`commonRoomGroups` gives members of any listed `hmp-core` group every common room:

```json
{ "commonRoomGroups": [{ "key": "staff", "minimumGrade": 1 }] }
```

It is empty by default, so nobody enters another house's common room. A change to one of those groups
reaches online players at once. An entrance decides as someone walks up to it, so a player already in the
doorway sees a change the next time they step up. Other players still see that entrance closed. Unloading
the character or stopping `hmp-houses` takes the access back; a restarted `hmp-houses` gives it again to
everyone already playing.

Common-room access needs ArcaneMP `1.11` or newer for `player.commonRooms`. On an older host grants are
still kept, but nobody gets in, and `hmp-houses` logs a warning the first time someone would have.

A common room's entrance can also be barred for one character, their own house's included, for example until
they give the password. It does not open as they walk up, though it still opens for everyone else it admits.
A bar beats a grant and `commonRoomGroups`, and an entrance held open with `World.setCommonRoomEntrance` (see
`hmp-worldstate`) still opens for everyone. Bars are kept in the character's `hmp-core` metadata, applied when
it loads and when `hmp-houses` starts again, and lifted when it unloads or `hmp-houses` stops:

```ts
await Houses.commonRooms.bar(player, "gryffindor");    // or a character id
await Houses.commonRooms.unbar(player, "gryffindor");
await Houses.commonRooms.barred(player);               // ["gryffindor"]
```

Barring needs ArcaneMP `1.18` or newer for `player.commonRoomsBarred`. On an older host bars are still kept,
but every entrance opens as the game decides, and `hmp-houses` logs a warning the first time a bar would apply.

## Great Hall banners

`greatHallBanners` hangs one house's banners at the head of the Great Hall for every player:

- `"game"`, the default, leaves the banners to the game;
- `"none"` takes them down;
- a house, such as `"ravenclaw"`, hangs that house's;
- `"leader"` hangs the House Cup leader's when `hmp-houses` starts and again whenever points change. A tie
  at the top, which includes no house having any points yet, keeps the banners already hanging.

A change unfurls the new house's banners in place. Stopping `hmp-houses` hands the banners back to the
game. The banners need ArcaneMP `1.11` or newer for `World.setGreatHallBanners`; on an older host the
setting does nothing and `hmp-houses` logs a warning at startup.

## Reception Hall hourglasses

The host keeps one set of house standings for every player, and the four hourglasses in the Reception Hall
fill to them. `hourglasses` is off by default, which leaves the hourglasses and the game's own class and
quest awards to the host. With `"hourglasses": true`, or `HMP_HOUSES_HOURGLASSES=true`, `hmp-houses` sets
them to the House Cup ledger when it starts and again after every completed or recovered point transaction,
so `/points`, `points.adjust` and `points.award` show in the hourglasses. A standing beyond the host's range
of `-1000000` to `1000000` is shown at that limit; the ledger keeps the real value.

The game still awards points for classes and quests, and each client reports those awards itself. With the
hourglasses showing the ledger, `hmp-houses` refuses every one of them, so a client cannot fill an hourglass
on its own. A host without `HousePoints` skips the feature without a warning. While the hourglasses are on,
`hmp-houses` owns the standings: a value another resource sets with `HousePoints` lasts until the next point
transaction or restart. Unlike the Great Hall banners, the hourglasses are not handed back when `hmp-houses`
stops; they keep the last ledger standings until something sets them again.

## Events

- `hmp:houses:changed` follows a successful membership transition and includes the online player when
  available, active character, new membership, and previous house.
- `hmp:houses:points` follows a newly completed or recovered point transaction and includes the updated
  standing.
- Projected membership also produces the ordinary `hmp:groups:changed` events from `hmp-core`.

## Exports

- `membership.get/set/clear/members/history/sync`
- `points.get/standings/adjust/award/deduct/transaction/history/pending/recover`
- `commonRooms.list/grant/revoke/clear/sync/barred/bar/unbar`
- `status`

## Closed-testing commands

Everyone may inspect their assignment and current standings:

```text
/house
/house <me|nick|#id>
/points
/points history [house|all] [limit]
```

Members of a configured `adminGroups` entry may mutate them:

```text
/house <me|nick|#id> <gryffindor|hufflepuff|ravenclaw|slytherin|clear>
/points <house> <signedAmount> [reference]
/points recover <reference>
```

The optional reference on the command is useful for intentionally replaying the same closed-test
operation. Production gameplay resources should always construct a deterministic reference from their
own event or match ID.

Sorting ceremonies, house-specific missions, Quidditch rules, dormitory gender, and bespoke House Cup
presentation are intentionally outside this resource. They consume its APIs and projected groups.
