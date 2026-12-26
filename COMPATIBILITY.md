# HMP Foundations compatibility

This matrix describes Foundations `0.17.0`. “Supported” means the combination is an intended release
target.

| Component | Supported baseline | Status | Notes |
|---|---|---|---|
| HMP Foundations | `0.17.0` pack and resources | Supported | All thirty resources must use the same version. |
| HMP Gamemodes | `0.17.0` | Supported | Optional; each gamemode must match the core pack's version. |
| ArcaneMP scripting host, minimum | `1.11` or newer | Supported | Provides the scripting capabilities listed below. ArcaneMP was called HogwartsMP in older releases. |
| ArcaneMP scripting host, recommended | `1.18` (`@hogwartsmp/types` `1.18.0`) | Supported | Every call Foundations makes is in the `1.18.0` contract and feature-detected, so `1.16` and `1.17` hosts keep their behaviour. `1.16` removed `World.suppressLoot`; see [ArcaneMP 1.16](#arcanemp-116) and [ArcaneMP 1.17 and 1.18](#arcanemp-117-and-118) for what changes and what an older host still gets. |
| MafiaHub Framework | `16.2.0` or newer | Supported | Required for the `fw://` local resource scheme. On `16.1.x` and older every resource-served page, font, and icon fails to load. |
| Hogwarts Legacy client data | Steam build ID `20773316` | Supported baseline | The native inventory catalog declares this game-data build. Other builds require revalidation. |
| Hogwarts Legacy, Epic Games copy | Epic Games account ID | Experimental | `hmp-core` picks the account by the host's proven `player.accountId` (`host-account`, verified) where the host supplies it, and links the client-reported Epic Games account ID (`client-epic`) below `hardwareId`. Whether a client runs on an Epic Games copy is up to the ArcaneMP launcher, and its game data needs the same revalidation as any other build. |
| Dedicated-server JavaScript | Embedded Node.js 22 runtime | Supported | Release resources contain bundled dependencies. |
| Source build | Node.js 22 or newer and npm | Supported | `npm ci` followed by `npm run verify`. |
| Database | MySQL 8.x | Supported | `utf8mb4`, UTC, transactional InnoDB tables recommended. |
| Database | MariaDB 10.6 or newer | Supported | Validate a production replica before changing database families. |
| Dedicated server OS | Windows x64 | Supported | Use the Windows server archive and `ArcaneMPServer.exe`. |
| Dedicated server OS | Linux x86-64 | Supported | Use the native Linux server archive and `ArcaneMPServer`; do not use the Windows binary through Wine. |
| Client OS | Windows x64 | Supported | Matches the current Hogwarts Legacy/ArcaneMP client. |

## Required scripting capabilities

ArcaneMP `1.11` provides the required scripting capabilities below. Compatible newer releases must
preserve them:

- manifest resource dependencies, priorities, exports, and `Imports.get()`;
- ordered `serverScripts`, `clientScripts`, and `sharedScripts` manifest roles, explicit `files`
  asset selection, and resource-container streaming and mounting;
- the `fw://resources/<resource>/<file>` local resource scheme, and client asset streaming of the
  pages, fonts, and icons that resource web views load from it;
- server and client events, player connect/disconnect, UI messaging, and correlated teleport completion;
- `Player.location()` and `playerLocationChanged` for coordinate-space-safe spawns, interactions, and administrative teleports;
- player appearance capture/apply completion for character switching;
- client `Portrait` capture/result/image access and the packaged off-screen avatar proxy used by the
  default character-card renderer;
- server-owned hold/release and player visibility primitives used by administration;
- `InventoryCatalog` schema version 1 and the server-authoritative player inventory surface, including
  replace, grant/remove, use, persistence control, revision acknowledgement, and each worn gear row's
  `appearanceOverride` (a host without it still works; gear then restores in its own look) and each gear
  row's `stats` roll (a host without it still works; gear the client recreates then comes back blank);
- the current native Galleons definition (with `native:knuts` retained only as a Foundations alias);
- the server-authoritative `player.house` property, including deferred world-ready application and the
  native robe/crest character rebuild;
- client `Doors` logical-lock, Alohomora, physical-door diagnostic, and streaming-aware policy builtins;
- client `Breakables` repairable-object watch, listing, and streaming-aware state apply builtins with the native `breakableState` event (ArcaneMP `1.9` or newer);
- server `World.setEncounterPolicy` (`"suppressed"` or `"server"`), the server-owned enemy encounter policy used by `hmp-world` (ArcaneMP `1.9` or newer);
- synchronized `LocalPlayer.playClip`, ability playback/cancellation, emote preview/placement, and
  prop/sound animation-notify replay;
- client key binding, controls, position, browser UI, and resource HTTP assets.
- server/client Wwise playback with automatic required-bank loading, authored stop-event discovery,
  positional range, player-attached/private/global scopes, sound handles, and bank load/unload.
- client `Blips` marker/circle creation, removal, replay clearing, circle pulse, remote-player tracking,
  per-player colors, house tint, scale, and base-icon controls.
- client `Spells` streaming-aware lock policy, exact bonus-loadout management, four-diamond loadout
  read/write, production slot casting, and native `spellCast` events.
- client `Progression` absolute point reconciliation and level-bound lookup, plus native `Talents`
  availability, point, purchase, grant, level, removal, refund, and reset operations.
- server-owned `Pvp` relations: rules (`configure`, `getRules`, `pvpRulesChanged`), pair overrides
  (`setPair`) and the `pvpDefeat` event; the hit policy with live-health `minHp` floors and the vitals
  view; `Player.setHealthRecovery`; and the client opponent meter (ArcaneMP `1.9` or newer).
- server `NPC.create`, NPC mutation/destruction, `NPCManager`, and `npcDied` events using the verified
  enemy identifiers documented by `hmp-npcs`, and from ArcaneMP `1.16` the mod enemy class paths its
  `moddedEnemies` lists; an older host leaves those out.
- server `Lootables` placement, contents, per-player views and the `lootableTaken` event, used by
  `hmp-loot`; a build without them leaves `hmp-loot` degraded with nothing placed. To switch the game's
  own loot off it uses `World.setLootPolicy` for moonstones and foragables (ArcaneMP `1.11` or newer),
  and for chests and coin pouches `World.suppressLoot` up to ArcaneMP `1.15` or the client
  `worldLootRequest` event and `WorldLoot.refresh` from ArcaneMP `1.16`.
- server beast capture: `Beast.bagOf`, `Beast.giveCaptured`, `Beast.takeCaptured` and the
  `beastCaptured` / `beastReleased` events (ArcaneMP `1.9` or newer), used by `hmp-beasts`; a
  build without them leaves `hmp-beasts` degraded with no bags kept.
- server `WandLink` (`start`, `of`, `push`, `end`, `ratio`, `connected`, `active`) and the
  `wandLinkEnded` event (ArcaneMP `1.9` or newer), with `player.setHealth`, `player.hold` and client
  `LocalPlayer.stopPlayerInput` and `Key.getLabel`, used by the `hmp-duels` wand clash; a build without
  `WandLink` keeps the clash mode off with one warning, and duels work as before.

The current PvP host has one presentation caveat: relayed Killing Curse hits do not reproduce the
victim-side green-bolt cosmetic. It does not weaken server arbitration or the duel health floor.

Asynchronous resource lifecycle is not a requirement for Foundations `0.17.0`. The current pack still
uses the existing synchronous lifecycle and will adopt the asynchronous contract after upstream
support lands.

## ArcaneMP 1.16

Foundations is checked against the ArcaneMP `1.16.2` contract: no resource calls a builtin it does not
declare. The debug builtins `1.16` renamed with a `_` prefix and left out of the contract (in `Blips`,
`Races`, `Portrait`, `Spells` and `World`) were never used.

Every call new in `1.16` is feature-detected, so an ArcaneMP `1.11` to `1.15` host runs the same pack
and keeps the behaviour it had. What each resource uses on `1.16`, and what an older host keeps:

- `hmp-loot`: `1.16` removed `World.suppressLoot` and `World.lootSuppressed`. Moonstones and foragables
  go off through `World.setLootPolicy` as before. The game's chests and coin pouches can no longer be
  taken out of the world: the `hmp-loot` client refuses them on `worldLootRequest`, so they stay visible
  but offer no prompt. Loose Knut stacks stay collectable unless `suppressGameLoot.coins` is set. An older
  host hides chests and pouches with `World.suppressLoot`, its client refuses nothing, and `coins`
  changes nothing there.
- `hmp-admin`: silence mode mutes the configured ambience events with the server's
  `Audio.setMutedEvents`, so `/silence off` plays them again at once, and the server scope of `/silence`
  calls `Audio.stopAll()` (the new name of `stopAllSounds()`). On an older host silence mode stops every
  sound on each client in each room it enters with the client's `Audio.stopAll()`, and the server scope
  calls `Audio.stopAllSounds()`.
- `hmp-blips`: player blips are sized with `Blips.setPlayerBlipScale`, `1.16`'s name for the deprecated
  `setBlipScale`. Markers are sent unchanged, and `1.16` shows them on the game's Overland, castle and
  Hogsmeade maps with their labels. An older host sizes player blips with `setBlipScale`.
- `hmp-interact`: moving interactions draw their prompt over the followed body with the client's
  `Hud.showPromptOn`; the server finds the entities through `PlayerManager`, `NPCManager`,
  `BeastManager`, `WorldObjectManager` and `CharacterManager`, which ArcaneMP `1.15` already has.
  While one of its prompts shows, the client takes F from the game with `Game.setKeySwallowed`, and seats
  anchor with `LocalPlayer.anchor`'s `seated: true`. An older client shows no prompt for moving
  interactions and shares F with the game, so one press near a game chair can still run both, and its
  seated players can cast.
- `hmp-spells`: the casting lock holds casting and aim off with `LocalPlayer.setCastingEnabled` and
  `setAimEnabled`, `castTargets` (off by default) checks a defined spell's target from `cast.target` of
  `playerSpellCast`, a refused cast fizzles with `Spells.fizzle()`, and spoken incantations (off by
  default) listen through `Speech.listen` and the client `incantation` event. On an older host the server
  keeps its casting locks and refuses casts reported under one, but the client holds nothing and plays no
  fizzle, no cast target is checked, and no incantation is heard.
- `hmp-worldstate`: `/worldstate commonroom` holds the house common-room entrances open or closed with
  `World.setCommonRoomEntrance`, and stored holds are applied at every start. An older host leaves every
  entrance to the game and keeps any stored hold for a later host.
- `hmp-world`: `policy.sanctuaryStations` takes the game's own prompt off the Room of Requirement's
  potting tables, potion stations or looms with `Sanctuary.setNativeStations`. An older host leaves every
  station to the game.
- `hmp-npcs`: `moddedEnemies` lists a mod's enemy classes, which `1.16`'s `NPC.create` takes as an
  `enemyId`. An older host leaves the list out with one warning, and the catalog and `spawn` stay as
  before.
- `hmp-characters`: saved cosmetics are worn with `player.setCosmetic`, and the `props` export holds
  keyed props with `player.equipProp`'s `key` and reads them with `player.getProps`. An older host wears
  no cosmetics (the cosmetics API resolves `false` and keeps what is saved) and holds the keyless prop
  only.

## ArcaneMP 1.17 and 1.18

Foundations is checked against the ArcaneMP `1.18.0` contract. Every call new in `1.17` or `1.18` is
feature-detected, so an older host runs the same pack and keeps the behaviour it had. `playerDamaged`,
`playerDied`'s `killerNpcId`, `npcSpellHit`, `gateSolved`, `playerSaveDataWritten` and
`playerBeaconCompleted` are reported by a client: Foundations checks, rate-limits and caps them, never lets
them override `pvpHit` or `pvpDefeat`, and never grants a reward on them. `setSpellCooldown` and
`Spells.blockCasts` hold only on the client, so the server keeps refusing the reported casts itself.

- `hmp-lib`: a shortcut registered with a `label` becomes a row of the game's Controls page
  (`Keybinds.define`, as `<resource>.<id>`). Its press runs only that row, after its own `enabled` and
  `when`, and is never ranked by priority against other shortcuts. `shortcuts.get` and `list` report the
  player's key, and `bound: false` for a row the player left without a key. A taken row id, a key the page
  refuses or an older host stays on `Key.bind`. Players keep their picks per machine, not per account, and
  can change them only while the game's Settings page and its keyboard category can be reached.
- `hmp-interact`: the interact key is an "Interact" Controls row; the prompt shows the bound key, or `?`
  for an unbound row, which also takes no key from the game. An interaction that follows a `worldObject`
  can have a `seat`: the player rides the object through `player.attachTo` with the seat clip as the pose,
  and the seat is freed when the host reports `playerDetached`, when `player.attachment()` shows the rider
  is no longer on that object, or when the interaction is registered again without it. Only a player
  whose `attachment()` is that object is detached; a dead player, one on a beast or one another resource
  already carries is refused before the seat's handler runs, and one the host refuses is told the seat is
  unavailable. A followed world object must be moved by assigning `position`: one spawned with `motion`
  keeps its spawn point on the server. An older host keeps the literal F, and such a seat registers but
  stays inert with one warning.
- `hmp-duels`: clients learn `pushKey` when they are ready, so the clash push row has the right default
  from the first join, and there is no row while clashes are off; the strip shows the key the player bound,
  or says the row has none. With `resetCooldowns` (on by default) the duellists' loadout and defined-spell
  cooldowns end at fight start through `hmp-spells`, and other `hmp-spells` owners' cooldowns stand. An
  older host binds `pushKey` with `Key.bind` for each clash and carries cooldowns into the fight, as
  before.
- `hmp-audio`: the voice volume keys are Controls rows whose defaults are `upKey` and `downKey`. An older
  host binds those keys with `Key.bind`, as before.
- `hmp-emotes`: the first eight playable favourites fill the game's `EmoteWheel`, held open with a Controls
  key (`wheel.key`, K by default). A pick names its slot and the emote it showed; the server plays it after
  it checks the player may play it, and plays nothing when the slot has changed since. An optional
  `menuKey` opens the menu. An older host gets no wheel, and `menuKey` uses `Key.bind`.
- `hmp-spells`: `Spells.define` receives `category`, `needsTarget`, `stats.outOfCombatCooldownRate` and
  `parts` set to `"none"` or asset paths, `record` is passed on, and the table holds 128 spells from `1.17`.
  An older host that refuses one of the newer fields gets the spell defined without them, with a warning; a
  host that stores definitions in the `1.18` shape never gets one stripped, so a refused value refuses the
  spell. `cooldown` uses `player.setSpellCooldown`. The server keeps each owner's cooldowns per character
  in hmp-core metadata, refuses reported casts while one runs, and sends them to the client when the
  character loads and again once the world is ready; an unloaded character's cooldowns end on the client.
  `clearCooldowns` sends 0 for every saved-loadout spell, every unlocked defined spell and every spell the
  caller held, which ends the game's own cast cooldowns on them; another owner's cooldown stands and the
  client gets what is left of it. `casting.block` blocks single spells per owner with `Spells.blockCasts`.
  `castRecord` and the opt-in `castingLock.putOutLumos` use `Spells.castRecord`; `castRecord` returns
  `false` while a lock, a block or a server cooldown covers the spell, except Nox, and the server takes a
  reported Lumos or Nox for its own Nox only by the reported spell and only for 1.5 s after sending it. An
  older host keeps the server-side refusals, refuses a cast under a lock, Nox included, and its client casts
  only plugin-rooted mod records.
- `hmp-npcs`: `setOwner(id, resource, player)` pins an NPC's AI to a player's client with
  `npc.setOwner`; only an explicit `false` from the host counts as a refusal, and a rise in the NPC's
  health right after the hand-off, or 1 or 3 seconds later, is set back. `npcSpellHit`, `playerDamaged`
  and `killerNpcId` are relayed as `hmp:npcs:spellHit`, `hmp:npcs:playerDamaged` and
  `hmp:npcs:playerKilled` only for a live managed NPC in the player's virtual world and map within 150 m,
  rate-limited; `verifyClaim` exposes the same check. An NPC's map is Overland when it spawns without
  `ownerId`, its owner's map when it spawns with one (learnt within 60 s while that owner stays connected
  and in that world, if they were loading), or the map `setVirtualWorld` gives it. A spawn `health` sets
  the starting health. An older host has no `setOwner` (always `false`), raises none of the events, and
  loses `health` on an NPC nobody is near.
- `hmp-gauntlet` and `hmp-expeditions`: when a fighter goes down or leaves, the enemies their client ran
  move to the fighters still up through `hmp-npcs` `setOwner`, keeping their current health, and a verified
  `killerNpcId` tells the fighters who felled whom; a failure writing that line never keeps a fighter from
  counting as down. Neither changes score, rewards or failure. An older host keeps its owners and shows no
  such line.
- `hmp-doors`: `arithmancy.share: "session"` (off by default) holds a solved Arithmancy door open for
  everyone until the resource stops. Only Arithmancy door paths are taken, rate-limited and capped per
  account, a confirming report included, and never past a deny or lock rule or a staff hold. With 64 doors
  shared, a new solve takes the place of the oldest one only one account reported, else the oldest. A staff
  `gateset` under the actor name lets go of the share's own hold. The host cannot close an Arithmancy
  door, so a closed or locked hold on one only keeps it from being shared. `/doors list` and `/doors gates`
  copy the nearest path with `Game.setClipboard`. An older host reports no solve and prints paths only.
- `hmp-characters`: "Copy JSON" and "Copy Look JSON" write the game's clipboard with `Game.setClipboard`
  and say when the clipboard is busy. An older host keeps the page's browser copy.
- `hmp-houses`: `commonRooms.bar` and `unbar` keep a common-room entrance shut for one character, their
  own house's included, through `player.commonRoomsBarred`. A restarted `hmp-houses` gives common-room
  grants and bars back to every player already in a character; on an older host the grants come back too,
  which `0.13.0` did not do, and the bars stay stored but every entrance opens, with one warning.
- `hmp-beasts`: `release.wild` (off by default) makes a respawned released beast flee players with
  `beast.wild`. An older host keeps released beasts tame and warns once.
- `hmp-progression`: the optional `gameSave` (off by default) keeps each character's puzzle and story save
  rows and completed Merlin trial beacons, writes them back with `setSaveData` and `setBeaconComplete` when
  the character loads and releases them on a switch. Reports are size-checked, rate-limited and capped per
  character (`gameSaveLimit`), and dropped for a character until its kept rows are given back; a row
  reported before any character was selected is kept only once the selected character's game changes it.
  An older host logs one warning and keeps nothing; migration 4 creates the two empty tables on every host.
- `hmp-admin`: no-clip hides the admin's own body with `LocalPlayer.setVisible`. The landing protection is
  watched from `localLanded` for an admin the client reports in the air, and ends once the height holds
  still for half a second, at most 10 seconds. An older host uses `setVisibility` and the height check.

ArcaneMP `1.18` no longer loads paks from `Paks/~mods` or `LogicMods`. Mod content a resource relies on,
such as the enemy classes in `hmp-npcs` `moddedEnemies` or a spell `record`, ships through CurseForge or a
resource's `paks` folder.

## Identity compatibility

A host that supplies `player.accountId` gives `hmp-core` a proven identity with `verified` trust, and
that ID alone picks the player's account even if a custom `identityOrder` omits `accountId`. Steam, Epic
Games, Discord and hardware IDs are client-reported and stay `asserted`, linked identifiers only; on a
host without `accountId` they are the only identity.
Do not treat them as proof of identity. The default admin policy requires verified identity for durable
bans and keeps unsafe asserted-identity bans disabled. A later provider should change the trust source
without changing Foundations account or character ownership APIs.

## Version policy

Foundations follows Semantic Versioning at the pack boundary with these pre-`1.0.0` rules:

- The root package, every first-party resource manifest, internal dependency pins, release tag, ZIP,
  and container tag share one exact version.
- The supported installation and rollback unit is the complete pack. Individually adopting a resource
  is possible for developers, but that combination is outside the official compatibility matrix.
- While the major version is zero, a minor release may break resource APIs, configuration, or database
  schemas. Its changelog must call out the migration.
- Patch releases contain fixes and compatible additions whenever practical. Database changes in a
  patch must be forward-compatible within that minor line.
- Release tags use `v<version>`; for example, pack `0.1.0` is tag `v0.1.0`.
- `1.0.0` will begin the normal SemVer contract: breaking changes require a major release, compatible
  features a minor release, and fixes a patch release.

`npm run release:check` enforces lockstep resource versions, internal pins, dependency ordering,
configuration examples, package-lock metadata, and the matching changelog entry. The current
ArcaneMP loader parses dependency version fields but does not yet enforce them at runtime, so this
release check and installing the pack atomically are the safeguards against mixed versions.
