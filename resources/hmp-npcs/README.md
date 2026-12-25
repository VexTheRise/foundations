# hmp-npcs

`hmp-npcs` is the Foundation-owned NPC boundary. It exposes the enemy identifiers verified against
the Framework catalog, validates spawn requests, tracks ownership by resource, and destroys a
resource's NPCs automatically when that resource stops.

## Configuration

Copy `examples/config/data/hmp-npcs.json` to `<server-root>/data/hmp-npcs.json` to override the
default limits. `maximumPerResource` may not exceed `maximumManagedNpcs`.

```json
{
  "maximumManagedNpcs": 512,
  "maximumPerResource": 256,
  "moddedEnemies": [
    "/GhoulMod/Enemies/BP_Ghoul.BP_Ghoul_C",
    { "id": "/GhoulMod/Enemies/BP_Ghoul_Elder.BP_Ghoul_Elder_C", "label": "Elder ghoul" }
  ]
}
```

### Modded enemies

`moddedEnemies` (default `[]`) lists enemies a mod adds, which `spawn` then takes besides the verified
catalog. Each is the mod's Blueprint enemy class path, rooted at the mod's own folder (not `/Game`,
`/Script` or `/Engine`) and naming the class of its asset, `/<Mod>/<Dir>/BP_X.BP_X_C`, either bare or
as `{ "id", "label" }`; a bare one takes the asset name (`BP_X`) as its label. At most 128, each once. A
malformed entry stops the resource at startup.

They join the catalog after the verified enemies, marked `modded: true`, so `catalog.get`, `has` and
`list` see them, and `spawn` takes the class path as its `enemyId`. A class path that is not listed is
refused like any unknown id. `status().moddedEnemies` counts them; `catalogSize` stays the verified
count. Every player needs the mod installed to see the enemy; that is the server's mod list, not
`hmp-npcs`.

`NPC.create` takes a mod's enemy class from ArcaneMP `1.16`, which `hmp-npcs` reads from the host's own release
(`ExecutionEnvironment.modVersion`), since the contract has no member to test for it. On an older or unknown
host the list is left out with
one warning at startup: the catalog is the verified one, `status().moddedEnemies` is 0, and `spawn`
refuses the class paths as unknown ids without reaching the host.

## Server API

```ts
const npcs = Imports.get("hmp-npcs");

const enemy = npcs.spawn({
  resource: "my-gamemode",
  enemyId: "Goblin_Grunt",
  position: { x: 100, y: 200, z: 300 },
  yaw: 90,
  disposition: "hostile",
  ownerId: player.id,
  maxHealth: 250,
  health: 120,
  scale: 1.1
});

npcs.catalog.list();
npcs.get(enemy.id);
npcs.setVirtualWorld(enemy.id, "my-gamemode", instance, player.location().areaId);
npcs.setOwner(enemy.id, "my-gamemode", player);
npcs.destroy(enemy.id, "my-gamemode");
npcs.clear("my-gamemode");
```

`yaw` is the heading in degrees the NPC spawns facing, -360 to 360: 0 faces +X and 90 faces +Y. It
needs ArcaneMP `1.11` or newer for `NPC.create`'s options form. An older host refuses that form, so
`spawn` falls back to the positional one and the NPC faces 0, as before.

`setVirtualWorld(id, resource, world, map?)` moves an NPC the resource spawned into a virtual world
within a map, where it meets the players in that world of that map, so world 7 of a dungeon is one
instance of it. `map` is a `player.location().areaId` (`"Overland"` or `""` for the shared map); left
out, the NPC keeps its map. It is false for an NPC another resource spawned. An NPC spawned with an
`ownerId` starts in that player's world and map by itself on a host that combines them.

Placing an NPC in a map's world needs ArcaneMP `1.10` or newer, whose `setVirtualWorld` takes a map. An
older host ignores `map` and keeps the bare world number, so outside Overland the NPC never reaches
the players in that world.

`health` (1 to 100000000) is the health it spawns with, set after `maxHealth`; the game clamps it to the
maximum. Without it an NPC given a `maxHealth` spawns full, as before. ArcaneMP `1.18` keeps it on an NPC
nobody is near; before `1.18` it is lost there and the NPC starts at full.

`setOwner(id, resource, player)` has that player's client run the AI of an NPC the resource spawned, as
`ownerId` does at spawn, so its attacks land natively on their screen. The host holds it while they stay
in the NPC's world within 400 m; `null` gives it back to the host's own choice. It is false for an NPC
another resource spawned, a dead NPC, a player who is not in its world within 300 m (the host's refusal),
and on a host before ArcaneMP `1.18`, which has no `npc.setOwner` and keeps its own owner. The contract
declares `NPC.setOwner` static, but it is a call on the NPC, which `hmp-npcs` checks for when it runs: an
NPC handle without it answers false. Only the host's explicit `false` is a refusal; a call it answers with
nothing counts as taken, so a caller does not go on to hand the AI to the next player as well.

A hand-off keeps the NPC's current health. Whether the new owner's client refills an NPC with a
`maxHealth` is not documented, so after a hand-off `hmp-npcs` compares its health with what it had, at
once and 1 and 3 seconds later, and sets any more back with `setHealth`. Damage dealt within those
seconds of a refill is lost with it. An NPC whose health no owner has reported yet (0) is left as it is.

Wave composition, encounter behavior, rewards, and boss rules belong to the consuming gamemode.
The catalog documents inert or encounter-dependent entries but does not hide them.

## Movement

A resource walks the NPCs it spawned along paths, with the game's own pathfinding and locomotion on
the client that runs each NPC:

```ts
const guard = npcs.spawn({ resource: "my-gamemode", enemyId: "Poacher_Grunt", position: gate, disposition: "friendly" });

npcs.movement.along(guard.id, "my-gamemode", [
  { x: 100, y: 200, z: 300, wait: 5 },
  { x: 900, y: 200, z: 300, wait: 5, gait: "jog" }
], { loop: "pingpong" });

npcs.movement.to(guard.id, "my-gamemode", { x: 100, y: 200, z: 300 }, { then: "stand" });
npcs.movement.pause(guard.id, "my-gamemode");
npcs.movement.resume(guard.id, "my-gamemode");
npcs.movement.stop(guard.id, "my-gamemode");
npcs.movement.setIdle(guard.id, "my-gamemode", "wander", { x: 100, y: 200, z: 300 });
npcs.movement.follow(guard.id, "my-gamemode", player, { gait: "jog", distanceCm: 300 });
npcs.movement.get(guard.id); // { state, waypoints, idle, home }; state.targetId names whom it follows
```

- Points are at a player's origin height, as `player.position`. A path has 1 to 64 points, each with
  an optional `wait` in seconds and the `gait` of the leg that arrives there. `loop` is `"once"` (the
  default), `"loop"` or `"pingpong"`; `radius` and `speedScale` tune arrival and speed.
- A new path replaces the running one. A fight the NPC gets into holds the path, which continues once
  it is calm again.
- A `"once"` path ends in its `then` idle (default `"stand"`) at its last point, which becomes its
  home. `setIdle` sets what it does while no path runs: `"native"` (the game's own wander where it
  spawned), `"stand"` (hold at its home) or `"wander"` (roam around it).
- `follow` walks the NPC after a player, beast, NPC or Character (any other than itself) until `stop`
  or a new command. It rests inside `distanceCm` (100 to 3000, default 200) and walks again once the
  target pulls 100 cm past it; `teleportBeyond` (metres, default 60, `0` never) puts it beside a
  target it falls that far behind. `gait`, `speedScale` and `then` work as for a path, and `then` is
  taken up where it stands once the follow ends. A fight holds it as it holds a path, and it ends
  `"targetGone"` when the target leaves. The followed player's own client runs the NPC.
- Every call takes the resource that spawned the NPC and is false for any other, for a gone or dead
  NPC, and on a host without NPC movement, where `get` is null. Malformed input throws a `TypeError`,
  and `follow` throws when the host finds no live target.

Movement needs ArcaneMP `1.10` or newer for `NPC.moveAlong`. On an older host every call is false and
the NPC keeps the game's own behaviour. `follow` needs ArcaneMP `1.11` or newer for `npc.follow`; on
an older host it is false and `state.targetId` is 0.

## Events

```ts
Events.on("hmp:npcs:waypoint", ({ npc, index, lap }) => {
  if (npc.resource !== "my-gamemode") return;
  // reached waypoints[index], before its wait; lap counts completed laps
});
Events.on("hmp:npcs:moveEnded", ({ npc, reason }) => {
  // reason: "arrived", "stopped", "replaced", "unreachable" or "targetGone"
});
```

They forward the host's `npcWaypoint` and `npcMoveEnded` for NPCs this service manages, each with the
NPC's snapshot, whose `resource` is its owner. `"replaced"` comes before the new path's events. A path
a death ends may not be forwarded, because `npcDied` removes the NPC from `hmp-npcs`; watch `npcDied`
for deaths.

### Combat claims

ArcaneMP `1.18` reports NPC combat from the players' clients. `hmp-npcs` relays it for the NPCs it
manages:

```ts
Events.on("hmp:npcs:spellHit", ({ npc, casterId, spell, damage }) => {});
Events.on("hmp:npcs:playerDamaged", ({ npc, playerId, amount }) => {});
Events.on("hmp:npcs:playerKilled", ({ npc, playerId }) => {});
```

- `spellHit` relays `npcSpellHit`: the caster's spell struck the NPC. `spell` is a defined spell's id or
  its record's path (at most 256 characters), `damage` what the caster's game priced the hit at.
- `playerDamaged` relays `playerDamaged`: the NPC's hit cost the player `amount` health.
- `playerKilled` relays `playerDied` with a `killerNpcId`: the NPC's hit within the last 10 seconds
  killed them. A death with no NPC to name (a fall included) is not relayed.

Each is the client's claim. It is relayed only when `verifyClaim` passes: the NPC is managed (one
`npcDied` already removed is not) and alive, the player is connected, both are in the same virtual
world and map and within 150 m of each other. The NPC's world is the host's readback, else the one
`setVirtualWorld` last gave it, else 0. The host reports no NPC map, so `hmp-npcs` keeps one: Overland
for an NPC spawned without an `ownerId` (where `NPC.create` puts it), its `ownerId`'s `location().areaId`
for one spawned with it, then the `map` `setVirtualWorld` gives it (`""` is Overland). An owner who was
loading a world at spawn has no map yet. Theirs is taken when it becomes known (their next
`playerLocationChanged`, else a claim), only within 60 seconds of the spawn, while they stay connected
and in the world they spawned it in; otherwise the NPC's map stays unknown.
A map known on one side must match the other's, which must be known too, so a player in a world load
claims nothing against a known map. A claim that cannot be checked is dropped. Each player may make 20 `spellHit` and 20 `playerDamaged` claims a second and
3 `playerKilled` claims in 10 seconds; the rest are dropped. A relayed claim says what could have
happened, not that it did: use it for feeds and effects, never to pay rewards or to override `pvpHit`
and `pvpDefeat`.

`verifyClaim(npcId, playerId)` runs the same check for a gamemode that reads the host's events itself
and returns the NPC's snapshot, or null. A host before `1.18` raises none of these events, so nothing is
relayed.
