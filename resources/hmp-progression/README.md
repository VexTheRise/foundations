# hmp-progression

`hmp-progression` owns character-scoped experience, the level it gives, talent points,
Foundations-managed talents, and a replay-safe reward ledger. MySQL is authoritative; the client
reconciler applies an absolute snapshot through Hogwarts Legacy's native progression and talent APIs.

The resource does not accept unsolicited client XP. A modified client can still alter its local
single-player simulation, but it cannot award itself durable Foundations XP or invent a managed talent.
The level is worked out from the stored XP with the game's own level table, and each level from 5 up
adds one talent point, once. A native report only confirms that the exact character, revision, and XP
snapshot the server issued was applied. Server gameplay should use this resource's profile for gates.

### Known limitation: kill experience does not persist

The host pays NPC kill rewards on the killer's client (the NPC `rewardPolicy`: the game's own kill reward
and any flat `experience`). The server is not told the amount, so nothing reaches this resource's ledger:
the experience appears in game, and the next synchronization (reconnect, character switch, or any
progression change) sets it back to the stored total. Field Guide knowledge and kill-challenge progress
from the same kills are unaffected. Award durable kill experience from a server resource with
`progression.add` on `npcDied` until the host reports kill rewards to scripts.

## Exports

`Imports.get("hmp-progression")` exposes:

- `progression.get(target)` — get or initialize a character profile.
- `progression.add(target, signedPoints, options)` — atomically adjust XP.
- `progression.set(target, points, options)` — atomically set absolute XP.
- `progression.setLevel(onlinePlayer, level, options)` — set XP to the start of that level in the game's
  level table.
- `progression.history(characterId, limit?, ageSeconds?)` returns the newest rewards (default 50, maximum 200). An optional age keeps only rows in that page younger than the given number of seconds on the database clock.
- `progression.transaction(reference)`, `pending`, and `recover` — inspect/recover rewards. After a database error, check the original reference. A pending reward can be recovered or retried with that same reference. A committed reward replays without another adjustment. An out-of-range balance is a terminal failure.
- `progression.sync(player)` — resend the complete native snapshot.
- `talents.list(target, includeRevoked?)` — list Foundations-managed talent state.
- `talents.grant`, `purchase`, `revoke`, and `reset` — manage durable talent entitlements.
- `talents.setPoints(target, points, options)` — set the canonical unspent point pool.
- `flooFlames.list(target)` — a character's saved Floo flames, by FastTravelLocations id.
- `flooFlames.set(target, ids, lit?)` — light Floo flames for a character, or dim them with `false`; saved,
  and applied in game at once while the character is online. Resolves to its lit flames. Both reject
  while `flooFlames` is off.
- `status()` — readiness and reconciliation diagnostics.

Every XP mutation requires a stable `reference` and `resource`. Repeating the same operation with the
same reference returns its original transaction; reusing it for different input is rejected.

```ts
const { progression } = Imports.get("hmp-progression");

await progression.add(player, 250, {
    reference: `dungeon:${runId}:character:${characterId}`,
    resource: "rp-dungeons",
    reason: "completed dungeon",
    metadata: { dungeonId },
});
```

`talents.purchase` checks the level of all 48 built-in tree talents and, when `hmp-spells` is
running, the required spell. The game handles Room of Requirement tool-wheel locks and IDs added
by mods. The eight built-in General and ChallengeReward entries are unavailable for purchase.
The transaction checks level where applicable and spends one point. A later sync failure is logged
and the purchase stands. `talents.grant` remains available to administrators without spending a point.
A purchase that times out spends no server point. The server requests a point sync and asks the
client to undo only the native purchase made by that request. Recovery depends on the client
receiving the cancellation and the game accepting the removal.
Revocations are retained as tombstones so a talent cannot return from the local save on reconnect.

## Floo flames

`flooFlames` (default `true`) keeps the Floo flames each character lights. Every connection starts from
the game's own flames, so a fresh character has none lit. A flame the player finds by standing at it is
saved for the selected character (`hmp_progression_floo_flames`), and when that character loads, its saved
flames are lit again once the player's world settles. Choosing another character in the same connection
dims the flames lit for the earlier one, so they never cross characters. A flame found with no character
selected is not saved. It needs ArcaneMP `1.11` or newer for `player.setFastTravelUnlocked`; an older
host logs a warning once and keeps no flames.

## Field Guide

`fieldGuide` (default `true`) keeps each character's Field Guide: its collections (pages, traits, beasts
and the rest), challenge progress and locks, and the world state that keeps a collected page collected.
The game holds it on the client, so the server keeps one snapshot per character
(`hmp_progression_field_guides`):

- When a character loads, the client waits for the game's Field Guide and restores the saved snapshot
  the way a save load does: nothing is collected, counted, paid or granted again.
- A character with nothing saved keeps what the game holds if it is the first one loaded in the
  connection. A later one starts with a clean Field Guide, so progress never passes between characters.
- Once the client confirms the restore, it gathers changes for two seconds and sends one snapshot, which
  the server stores for the selected character only. The snapshot is client input: the server checks its
  shape and refuses one over 512 KiB.
- A restore that fails keeps the saved snapshot, and nothing is saved until the character loads again.

The restore lands in a world that is already loaded: the Field Guide is right at once, but Revelio pages
and map icons show the restored state after the next map load, such as entering or leaving a dungeon.
Changes from the last two seconds before a disconnect or character switch are not saved. It needs
ArcaneMP `1.11` or newer for `FieldGuide` on the client; an older host logs a warning once and keeps no
Field Guide progress.

## Game save data

`gameSave` (default `false`) keeps each character's puzzle and story progress the game holds in its own
save: the misc save data rows (Arithmancy doors, flying-key cabinets, moth frames, the Room of Admittance
door and other story beats) and the completed beacons (Merlin trials, Levioso statues, Incendio braziers
and the like). A join loads without the player's save, so without it these come up unsolved every connection.

- The game reports a row it writes (`playerSaveDataWritten`) and a beacon it completes
  (`playerBeaconCompleted`); the server keeps them for the selected character
  (`hmp_progression_save_rows`, `hmp_progression_beacons`). When that character loads, it writes them
  back into the player's game with `player.setSaveData` and `player.setBeaconComplete`, held for the
  rest of the connection. What the game reports for a character while its kept rows and beacons are
  still being read and given back is dropped: the game may report stale values before it has them.
- Choosing another character in the same connection stops holding the earlier one's rows and beacons.
  What the game itself already did for the earlier character stays in that game until reconnect, so a
  row or beacon another character had in this connection is never kept for the next. One the game
  reported before any character was selected is kept only once the selected character's game changes
  its value; a beacon never does.
- These are client claims, so the option is off by default and nothing is rewarded from them. Names are
  printable ASCII (owner up to 64 characters, row and beacon names up to 128), values up to 255
  characters without control characters; anything else is dropped. Each connection may report 256 at
  once and 8 a second after that; the rest is not kept, with one warning. `gameSaveLimit` (default
  `2000`, 1-20000) caps the rows, and the beacons, kept per character; new ones past it are dropped, with
  one warning per character and kind until the resource restarts.

It needs ArcaneMP `1.18` or newer for `player.setSaveData`, `player.setBeaconComplete` and their events; an
older host logs a warning once and keeps nothing. The two tables are created by the resource's migrations
on every host, whether `gameSave` is on or not, and stay empty while it is off.

## Events

- `hmp:progression:changed` after a canonical XP or talent-point mutation.
- `hmp:progression:synchronized` after the game acknowledges the current absolute snapshot.
- `hmp:progression:talentChanged` after a managed grant, purchase, or revocation.
- `hmp:progression:talentsReset` after managed talents are reset.

## Closed-test command

`/progression status|talents|buy|add|set|level|grant|revoke|points|reset`

Status, managed talents, and buying for oneself are player-accessible. All other mutations require a
configured admin group. Disable the command after testing and use resource exports from gameplay and
administration resources in production.
