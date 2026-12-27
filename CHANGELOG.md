# Changelog

All notable HMP Foundations changes are recorded here. The project uses a lockstep pack version and the
pre-`1.0.0` policy documented in [COMPATIBILITY.md](COMPATIBILITY.md#version-policy).

## [Unreleased]

### Fixed

- `hmp-progression` asks the game to undo a timed-out talent purchase and refresh the point
  count without removing a talent the character already owned.

## [0.19.0] - 2026-12-30

### Added

- `hmp-emotes` plays a pose with the `PartialBody` channel on the upper body while the player walks, sprints,
  aims or flies a broom, on ArcaneMP `1.20` or newer. An older host plays the whole body, as before.
- `hmp-blips` `routes` draws the game's route to a marker for one player and can light their Charmed Compass
  along it, the compass on ArcaneMP `1.19.2` or newer. `/blips route [seconds]` tests it.
- `hmp-npcs` `setAutoExecute` and the `autoExecute` spawn option keep the game from finishing an NPC off near
  death, on ArcaneMP `1.19.2` or newer.
- `hmp-webhooks` can post finished house battles (`routes.housewars`), House Cup point changes
  (`routes.housePoints`), recorded duels (`routes.duels`), and `hmp-admin` moderation actions
  (`routes.moderation`). All four routes are off by default. `hmp-admin` does not raise the moderation
  event yet, so that route posts nothing in this version.
- `hmp-core` `accounts.getByIdentity(provider, subject)` finds the account an identity is linked to
  without a session, such as a player's in `playerConnecting`.

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.19.0`.
- The recommended ArcaneMP version is `1.20`, checked against the `1.20.3` contract. Older supported versions
  keep working.
- `hmp-admin` tells the server which players may use no-clip, on an ArcaneMP newer
  than `1.20.1` (`AntiCheat.grantClaims`). Older servers are not told and work as before.

### Fixed

- `hmp-inventory` restores the selected character's native items even when its own start or the custom
  container fails to load. The previous character's items, or an empty inventory after a failed start,
  could overwrite them on the next save.
- `hmp-jobs` checks both employees' current grades under the same database locks as dismissals and grade
  changes.
- `hmp-banking` keeps cash exchanges and compensation on the character that started them. A late completion
  can no longer release a new banking operation after a character switch or reconnect.
- `hmp-loot` keeps a newer take on restart when an earlier reset or respawn finishes deleting its row late.
- `hmp-spells` now reports saved spell and loadout changes and completes the lesson that granted a
  spell even if refreshing the player's policy fails.
- `hmp-racing` saves a racer's personal best even if the track record cannot be saved.
- `hmp-expeditions` checks every fighter's distance when the last enemy falls, so moving away while
  a teammate's XP is being saved no longer costs a fighter their reward.
- `hmp-express` ignores a synchronous `trainEnded` when replacing a train so the next stop or end
  is not skipped, and skips reading the clock at startup when disabled, degraded, or configured
  with no departures.
- `hmp-business` moves stock between counters in one `hmp-shops` transaction so a server
  interruption cannot leave the source debited without crediting the destination.
- `hmp-jobs` resumes scheduled pay after a grade change when the previous salary reached
  the bank but the employment record could not be updated.
- `hmp-houses` marks a recovered deduction as failed when it would take the house below zero
  with `allowNegativePoints: false`. Retrying it after a later award no longer spends those points.
- `hmp-houses` reports a committed House Cup transaction and updates the hourglasses even
  if the subsequent pending list or standing read fails. The server logs the read error.
- `hmp-world` rate-limits `hmp-world:ready`, skips disconnected players and late sync events after
  resource stop, and ignores send errors when a player disconnects mid-sync. Policy updates now
  ignore explicit `undefined` keys, keep `policy.current()` accurate on partial failures, restore
  the clock scale if resetting the environment fails, and validate `setSeason` input.
- `hmp-housewars` rechecks battle state, active characters, and the lobby lineup when hosting,
  joining, or starting a battle, removes fighters if their character unloads or session ends,
  ignores duplicate or invalid knockout reports, and clears payout tracking keys when a battle ends.
- `hmp-quidditch` clears a disconnecting player's stun and fumble state and lets the celebration
  finish and report final results to `hmp-activities` when everyone disconnects.
- `hmp-quidditch` limits Quaffle pickup refusal after a bludger hit to the knock window rather than
  the full hit immunity, and the interaction wheel no longer offers a pickup the server will refuse.
  Leaving via the wheel also drops the Quaffle when the leaver carries it, clears their knock,
  fumble and HUD state, and ends an emptied pitch unless results are already on screen.
- `hmp-characters` checks the saved player ID after a creation timeout so the session lookup
  still works on hosts that reject reads from departed players.
- `hmp-spawn` skips ended sessions during autosave and logs failures on hosts that reject reads
  from departed players. That rejection was not observed on ArcaneMP 1.20.0.
- `hmp-progression` reads existing profiles without trying to insert them again. Waiting on
  the next writer could make a completed XP award report a timeout and miss its change event.
- `hmp-admin` checks the account selected in the player list before opening its details, while
  allowing that player to choose a character while the list is open.
- `hmp-quidditch` keeps the score, players and duration shown at the final whistle when reporting
  results to `hmp-activities`. A stopped match can no longer cut the next celebration short.
- `hmp-duels` closes a pending duel or wand clash when the invited player disconnects, so the
  challenger can join another activity without waiting for the lobby to expire.
- `hmp-inventory` accepts custom items that exactly fill a character inventory or a named
  container even when adding fractional stack weights in slot order rounds the total up.
- `hmp-business` saves a new offer and its initial stock together. After a stock write fails,
  retrying the offer now creates it with the requested quantity.

## [0.18.0] - 2026-12-27

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.18.0`.
- `hmp-worldstate` requires a ready session and active character for client breakable reports.
  Servers without character selection can set `requireCharacter: false` in `breakables`. The optional
  `maxEntries` cap applies to new objects and logs a warning once when it blocks an addition.
- `hmp-audio` removes access to `/audio` and `/sounds` for ordinary players. Both commands now
  require a running `hmp-core` and a verified staff member in a configured `adminGroups` group.

### Fixed

- `hmp-inventory` restores the latest native inventory when a character rejoins during a save.
  A quick reconnect could load older rows and save them back over items the player just earned.
- `hmp-expeditions` shows the XP bonus in the clear message only to party members who received it.
- `hmp-expeditions` measures the XP cooldown on the database clock. A difference between the server
  and database time zones could leave a party member unpaid long after the cooldown had ended.
- `hmp-business` refuses character switches for up to ten seconds while a stock restock or withdrawal is
  in progress, keeps stock inventory writes and refunds bound to the character that started the movement,
  and releases the per-player lock on disconnect so a reused player ID is never blocked.
- `hmp-jobs` announces going on and off duty (`hmp:jobs:duty`) before it writes the audit, not after. A busy database
  held the event up and a failed write lost it, so the stand-in vendor of an `hmp-business` counter stayed away. Someone
  who clocked out or left while going on duty was still being audited could be announced off duty first, on duty last.
- `hmp-characters` closes the selector after a successful selection without waiting for the Last
  played badge. A failed badge read, write or cleanup no longer blocks opening, selecting or deleting
  a character, and late results cannot reopen the selector in a different session.
- `hmp-characters` waits at most 5 seconds for the `hmp:character:may-switch` listeners. One that never settled kept the
  player off every other character until they reconnected. The server logs it, and the switch goes on unless a listener
  has refused it by then.
- `hmp-quidditch` clears a player's last position and Snitch hold when the position cannot be read
  or a coordinate is not finite. Throwing the Quaffle resumes with the next valid position.
- `hmp-gauntlet` counts each selected enemy once and asks the host to reopen the menu if the
  selection is larger than the available roster.
- `hmp-progression` checks level and available spell unlocks for built-in talent purchases and
  keeps the eight non-tree rewards out of the purchase path. Mod talents still go to the game.
  A sync failure after payment no longer rolls back the purchase on the client.
- `hmp-doors` limits client ready requests to three per player every ten seconds and drops the
  player's sync state on disconnect. `hmp-emotes` shares a six-request budget across ready, alias
  and favourite requests in the same interval. Server-initiated updates remain independent.
- `hmp-quidditch` requests a broom only once while the previous grant is pending, even if a match
  starts as the player travels to the pitch.
- `hmp-shops` cancels a trade if a player opens the menu at a counter and leaves its range before
  the transaction starts. Commands, quests and NPCs can still open the same shop remotely.
### Changed

- `hmp-audio` removes access to `/audio` and `/sounds` for ordinary players. Both commands now
  require a running `hmp-core` and a verified staff member in a configured `adminGroups` group.

### Fixed

- `hmp-worldstate` counts malformed breakable reports towards the same per-player
  `reportLimit` as valid reports, limiting how many warnings they can produce.
- `hmp-business` keeps a counter move or a change to finite stock when a manager edits the same
  counter or retires the offer at the same time. Price edits use the current stock setting and
  a slow save no longer overwrites a later price.
- `hmp-audio` rejects zero, negative and non-finite ranges for `/audio play` and caps playback
  at `defaultRange`. A new test sound replaces the caller's previous one.

## [0.17.0] - 2026-12-26

**Update as soon as you can: this release closes several ways to abuse a server.** Thanks to VexTheRise for
reporting them.

### Security

- `hmp-progression` could be stopped for the whole server by a malformed event from any connected client, and
  `hmp-business` by one from a player with the console open. Such events are ignored or refused now, and
  `hmp-quidditch` catches the same case in its match controls.
- Selling to a shop with limited stock could duplicate the item, and a server whose `identityOrder` leaves out
  `accountId` could open another player's account. Both are described below.
- A player who left while a resource was still waiting on the database could stop that resource, as the error
  handler or the chat reply used the player again, which the host refuses. This affected most resources with
  commands or client events, and the `hmp-lib` command router.

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.17.0`.
- `hmp-core` now always uses the host's proven `player.accountId` whenever the host supplies it,
  even if a custom `identityOrder` (such as an older `data/hmp-core.json` or `HMP_CORE_IDENTITY_ORDER`)
  omits `accountId`. Before, such a server picked the account by client-reported IDs, so a modified client
  could open another player's account. `identityOrder` still controls which client-reported IDs are linked
  and their fallback order on hosts that do not supply `accountId`. **If your `identityOrder` has no
  `accountId`, existing players get a new, empty account on their next join.** Their old account keeps its
  characters and groups, staff groups included, until you move them over; see
  [Accounts made before the proven account ID](resources/hmp-core/README.md#accounts-made-before-the-proven-account-id).
  `hmp-core` logs a warning at startup on these servers. The default order is not affected.

### Fixed

- `hmp-shops` now raises finite shop stock on a sale only after removing the item and paying the seller,
  keeps buys, sells, compensations, built-in Galleons and shop menus bound to the character that started
  them, and waits up to 10 seconds for a running trade on `hmp:character:unloading`. Previously, a sale
  whose payment was refused, or whose seller switched characters, could expose credited stock to a
  concurrent buyer before it failed, duplicating the item.
- `hmp-racing` and `hmp-expeditions` no longer close a new run's HUD or release its countdown
  hold when a previous run ends after a disconnect and the player number has been reused.
- In-game edits to a race or expedition keep the previous course playable until every new gate
  or stage is saved. An interrupted edit no longer mixes old and new positions. Export edited courses before
  you go back to `0.16.0` or older, which cannot read them.
- The `/business` console keeps what its forms do not show. Saving a counter erased its description, and changing an
  offer's price erased its label and, with buybacks off, its buyback share.
- `hmp-business` creates a business from `data/hmp-business.json` whole or not at all. One item with a typo, or from a
  resource that starts later, left it without the counters and offers after that item, for good: a business that
  exists is never created again, even once the file is right. It now waits for its items as other resources start.
- An item's `use` handler and `hmp:inventory:using` listeners can cancel a use again: the context has `cancel()` and
  `setConsume(consume)`. Setting `context.cancelled`, as the README showed, never worked from another resource, which
  gets a copy of the context, so a refused tonic was still used up. **An item handler has to call
  `context.cancel()` instead.** The listeners are now asked before the handler runs, not after: a refusal would otherwise
  leave the player both the effect and the item. They have 5 seconds to answer; after that the item is not used.
- `hmp-spells` runs the loadout changes of one character one after another. Slots filled together with
  `loadouts.setSlot` all answered `true` and only the last was kept, and a slow older save could replace a newer one.
- `hmp-spells` saves the loadouts a client sends at most once a second, always with the last of them. A modified client
  could write to the database as often as it liked.
- `hmp-spells` keeps the slots a player just filled when a policy refresh crosses them. The client showed the older slots
  the refresh had read, and filling one more slot saved those over the new ones.
- `hmp-spells` logs a policy refresh that fails after a rule, provider or definition changed. It was an unhandled
  rejection, which the server charges to the resource.
- `hmp:spells:lesson` names the character the lesson was offered to. When the player had switched by the time it
  ended, it named the new one.
- `hmp-progression` sends only the newest of a player's syncs. A slow older one finished after a reward's and put the
  game back on the XP from before it.
- `hmp-beasts` waits for every pending save before it loads a bag. After a relog during a save the database refused,
  the bag could load with the refused change in it.
- `hmp-gauntlet` records a run whose last fighter leaves the server: the leaderboard, their personal best and
  `hmp-gauntlet:complete`. All three were lost, so a disconnect cost a solo player the whole run. A run ended by
  `/activities cancel` or by stopping the resource now raises the event too, as cancelled.
- `hmp-housewars` keeps `housePointsCooldownSeconds` on every database time zone. It compared the ledger's dates, which
  are text in the database's time zone, with the server's clock: with the database on UTC and a server east of it, the
  same fighters were paid for every match, and west of it nobody was for hours after the cooldown.
- `/activities start` no longer starts the activity of a called Quidditch match, which closed it to players without
  starting the match. It points to `/quidditch start`.
- `hmp-quidditch` tells the players of a match with short sides so. The message went out before anyone was seated and
  reached nobody.
- `hmp-quidditch` no longer joins a player to the match's activity who left while it was being created.
- `hmp-banking` really refuses a character switch while the player's money moves. It set `allow = false` on its copy of
  the request, which `hmp-characters` never saw. It now calls `request.deny`, and for at most 10 seconds, so a cash
  movement the game never answers cannot keep the player on their character.
- `hmp:character:may-switch` requests have a `deny(reason)` that refuses the switch. Setting `allow = false`, as the
  README said to, never worked from another resource: its listener gets a copy of the request, so every switch
  went through. **A policy resource has to call `request.deny(reason)` instead.**
- `hmp-characters` gives the active character its own look back when a new character does not take over: the switch to
  it is refused, it cannot be saved, or its look never arrives. The player kept the body made in the creator.
- `hmp-worldstate` applies overlapping writes in order within each system. Breaking a recently
  repaired object again, deleting a new entry or clearing the system now takes effect even while
  the previous change is still being saved. Writes stay in order across re-registration, and
  the resource finishes pending writes before it stops.

## [0.16.0] - 2026-12-25

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.16.0`.
- The pack, every resource and every gamemode are now under the [MafiaHub OSS license v2](LICENSE). Using,
  changing, translating or sharing them no longer needs written permission, on servers that make money too.
  Selling Foundations or a changed version of it is not allowed.

### Fixed

- `hmp-mysql` reads an IPv6 address in brackets, as in `mysql://user@[::1]/db`, as the address itself. `[::1]`
  counted as another host, so a local MySQL 8 login without TLS could be refused.
- `hmp-jobs` refuses `payroll.pay` for a deleted character with `HMP_JOBS_EMPLOYMENT`, as the scheduler already
  skips them. A direct call still moved the salary out of the employer's account.
- `hmp-business` creates the businesses in `data/hmp-business.json` once a start succeeds, also when the first
  one failed. They waited for a restart, though everything else recovered.
- The `hmp-expeditions` editor and configuration examples now use enemy IDs from the built-in
  `hmp-npcs` catalog.
- `hmp-expeditions` keeps the fastest clear when parties finish the same expedition while a record
  is still being saved. A slower or tied party no longer replaces the record or gets credited for it.
- `hmp-expeditions` counts a cleared stage in the results even if the run ends before the next
  stage starts.
- `hmp-activities` keeps the session intact when it rejects a result or end reason, so the owner can
  correct it and try again.
- `hmp-activities` no longer lists a lobby when the only open slots for the requested role are on
  full teams.
- `hmp-racing` keeps the winner's time and publishes the results when the last racers disconnect
  during the grace period.
- `hmp-racing` now counts gates crossed in order between position samples, even when a racer flies
  past the finish line before the next sample.
- `hmp-quidditch` releases players if a match stops while its activity is being created. The late
  activity could start on an empty pitch and keep everyone from joining another activity.
- `hmp-quidditch` starts the called match when a manager picks the panel's start option, or a resource calls
  `start`, while a lobby is open. A second session started beside the lobby, and the match players had
  picked positions for never began once its clock ran out.
- `hmp-quidditch` tells whoever starts a called match when nobody has picked a side yet. The message went to
  seated players only, and nobody is seated at that point.
- `hmp-spawn` now releases the fade and controls after a successful teleport even if saving the
  character's last location fails. The server logs the failed save and can save the position again
  on the next autosave.
- `hmp-beasts` puts a bag change into the player's game when it is made while their bag still loads, as from
  another resource's `hmp:character:loaded` handler. A beast given then stayed out of the game until the
  next login, and one taken stayed in it and could still be set free.
- `hmp-beasts` undoes a bag change the database refuses to save. The call rejected but the beast stayed, so
  a caller that tried again gave two.
- `hmp-houses` no longer gives a character the house or common rooms of the one the player just left. A read or
  a change still waiting on the database at the switch was applied to the new character.
- `hmp-progression` drops a profile read for a character the player has since left. A slow read finished after
  the next character's, whose game then took the earlier one's XP, talents and talent points.
- `/progression add`, `set` and `level` no longer ask staff to check a reference when the value itself was
  refused and nothing was written.
- `hmp-progression` restores the latest accepted Field Guide when a character reloads before a save
  finishes. Previously, switching back could reset the guide and overwrite the character's progress.
- `hmp-spells` no longer saves a character's spells or loadout onto the next one. A grant, revoke, clear,
  loadout count or slot change read one character and wrote to whichever was active when the read came back,
  so a switch in between replaced the new character's spells for good. The change is now refused with
  `HMP_SPELLS_CHARACTER_CHANGED`.
- `hmp-spells` sends only the newest of a player's policy refreshes, and none for a character they have left. A
  slow older one unlocked a revoked spell again, or the earlier character's spells.
- `hmp-gauntlet` now saves personal bests for characters who finish a ranked run even if they
  disconnect while the server record is being saved.
- `/activities start` now directs hosts of Racing, Expeditions and Gauntlet lobbies to the
  gamemode's start command. Previously it could mark the activity as running without starting
  the game, leaving the lobby unable to accept players or start normally.
- `hmp-gauntlet` no longer counts a wave as cleared when its enemies could not be spawned, which could win
  the run and set a record with nobody to fight. A refused enemy now waits until another falls, and the run
  ends as a loss when none is left standing. It also ends when an enemy is gone without `npcDied`, as after
  an `hmp-npcs` restart, where it used to wait until the host stopped it.

## [0.15.0] - 2026-12-25

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.15.0`.
- `hmp-inventory` writes only the slots a change touches. Every add, remove, move, use and transfer deleted
  all of a container's rows and inserted them again one at a time, so one more potion in a bag of 30 items
  took over 30 statements, and a transfer into a large stash hundreds.
- `hmp-interact` sends a player their interaction snapshot again only when it changed for them. Before,
  every registry change sent every player the whole list, even a counter registered again for a new price
  or one in another area, and so did every region a player walked into.
- `hmp-mysql` moves `mysql2` from 3.25.0 to 3.27.0. The driver no longer asks a MySQL 8 server for its
  public key over a connection without TLS unless allowed, as a forged key gives the password away.
  `allowPublicKeyRetrieval` (`HMP_MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL`) allows it, and defaults to on for a
  database on the same machine and off for any other host. **A server that reaches MySQL 8 on another host
  or container without TLS must turn on TLS or this option before it updates**; see
  [DATABASE.md](DATABASE.md#mysql-8-on-another-host-without-tls). MariaDB needs no change. Among the driver's
  security fixes in between are [GHSA-cc6q-ch5m-cffx](https://github.com/sidorares/node-mysql2/security/advisories/GHSA-cc6q-ch5m-cffx),
  the forged key above, and
  [GHSA-mxg9-wm8p-75g7](https://github.com/sidorares/node-mysql2/security/advisories/GHSA-mxg9-wm8p-75g7),
  forged results before a TLS handshake completes.
- `hmp-mysql` says why it could not connect at startup, not only to which host.

### Fixed

- `hmp-express` keeps a new run on schedule when the previous train's `trainEnded` event arrives late.
  The new train could otherwise get stuck at its first stop.
- `hmp-express` no longer starts scheduled trains when the server time is changed while the clock is
  frozen. Missed departures stay skipped when the clock resumes.
- `hmp-quidditch` refuses match control when the staff check fails. A database error used to count as
  "not staff", so with `anyoneWhenNoStaff` any player could run the match while staff were online.
- `hmp-audio` keeps the selected voice volume after a failed save and retries it on the next change
  or when the resource stops, even if the player never touches the slider again.
- `hmp-banking`, `hmp-shops` and `hmp-business` try their start again after it failed once, for example
  on a lost database connection. Before, every later call failed until the resource was restarted, and
  a bank organization registered during the failed start stayed without an account.
- `hmp-inventory` no longer skips later saves when a character logs back in while the previous session is still saving.

## [0.14.0] - 2026-12-24

### Added

- ArcaneMP `1.17` and `1.18` support. Every new call is feature-detected, so an older host keeps the
  behaviour it had; [COMPATIBILITY.md](COMPATIBILITY.md#arcanemp-117-and-118) lists what each resource uses
  and what an older host gets. Client-reported events (`playerDamaged`, `killerNpcId`, `npcSpellHit`,
  `gateSolved`, save rows and beacons) are checked, rate-limited and capped, and never grant rewards.
- `hmp-lib` puts a shortcut registered with a `label` on the game's Controls page through `Keybinds`, so
  players rebind it there. `hmp-interact` (Interact), `hmp-duels` (the clash push key), `hmp-audio` (the
  voice volume keys) and `hmp-emotes` (`menuKey`, off by default) use it, and their prompts and strips
  show the key the player bound.
- `hmp-emotes` fills the game's emote wheel with a player's first eight playable favourites, held open
  with `wheel.key` (K by default); the server plays a pick after it checks the player may play it.
- `hmp-spells` passes `category`, `needsTarget`, `stats.outOfCombatCooldownRate`, `record` and asset-path
  or `"none"` parts to `Spells.define`, and holds 128 defined spells. New exports: `cooldown` and
  `clearCooldowns` (`player.setSpellCooldown`, kept per owner in character metadata, refusing reported casts
  and sent again when the character loads; `clearCooldowns` leaves other owners' cooldowns standing),
  per-owner `casting.block` (`Spells.blockCasts`), and `castRecord` (`Spells.castRecord`, including
  `"Nox"`); `castingLock.putOutLumos` (off by default) puts Lumos out when a lock begins. An older host
  that refuses the newer definition fields gets the spell without them and a warning.
- `hmp-duels` ends both duellists' loadout and defined-spell cooldowns when the fight starts
  (`resetCooldowns`, on by default on ArcaneMP `1.18` with `hmp-spells` running).
- `hmp-npcs` exports `setOwner` and `verifyClaim`, relays checked `npcSpellHit`, `playerDamaged` and
  `killerNpcId` claims as `hmp:npcs:spellHit`, `hmp:npcs:playerDamaged` and `hmp:npcs:playerKilled`, and
  takes a spawn `health`. `hmp-gauntlet` and `hmp-expeditions` move a fallen or departed fighter's enemies
  to the fighters still up and tell the fighters which enemy felled whom.
- `hmp-interact` lets a `seat` ride a world object through `player.attachTo`; the seat is freed when the
  host reports `playerDetached`.
- `hmp-doors` can hold a solved Arithmancy door open for everyone (`arithmancy.share: "session"`, off by
  default), and `/doors list` and `/doors gates` copy the nearest path to the clipboard.
- `hmp-characters` copies JSON through `Game.setClipboard` and says when the clipboard is busy.
- `hmp-houses` adds `commonRooms.bar` and `unbar`, which keep a common-room entrance shut for one character
  through `player.commonRoomsBarred`. A restarted `hmp-houses` now gives common-room grants and bars back to
  every player already in a character; before, grants were lost until the player loaded a character again.
- `hmp-beasts` adds `release.wild` (off by default): a released beast flees players.
- `hmp-progression` adds `gameSave` (off by default): each character's puzzle and story save rows and Merlin
  trial beacons are kept in two new tables and written back when the character loads, capped by
  `gameSaveLimit`.
- `hmp-doors` rules the Arithmancy doors as the gate kind `arithmancyDoor`, which ArcaneMP `1.17` added
  to `Gates`: an `allow` with `"gates": "*"`, `"kind": "arithmancyDoor"` and `"open": true` opens them and
  skips the puzzle, and `/doors gates` lists them. A kindless `"gates": "*"` rule now covers them too, as the README
  already promised for every kind. An older client refuses the kind in `setPolicy`, so hmp-doors sends it
  the rest of the policy without it, and that client leaves its Arithmancy doors to the game.
- `hmp-interact` takes a `font` in `Interact.register`: a family a client resource registered with
  `Fonts.register`, passed to `Hud.showPrompt`/`showPromptOn` so a label in a script the prompt's own
  font lacks, such as Cyrillic, keeps the native prompt look. A host whose prompts take no font ignores it.
- `hmp-audio` lets each player turn voice chat up and down. Voice chat plays outside the game's sound
  engine, so the game's volume settings never reach it: two keys, `voiceVolume.upKey` and `downKey` in
  `data/hmp-audio.json` (Page Up and Page Down by default), move `Voice.setVolume` by `voiceVolume.step`
  percent (10 by default), from 0 to 400 %, starting from the gain the host already holds. Each press
  shows a small panel at the top left with the percentage and `voiceVolume.label` for a moment; it never
  takes focus, so the player keeps moving and no cursor shows. The server keeps the volume per account in
  hmp-core metadata (`hmp-audio.voiceVolume`), rounded to two decimals as the client keeps it, reads it
  once per account, and writes an account at most once every 5 seconds, dropping unchanged values; a
  change still waiting is written when hmp-audio stops. The keys and the volume go out when the client is
  ready, when its loading screen ends and when a character loads; the client binds the keys once.
  `voiceVolume.enabled: false` turns the feature off for the whole server: no keys are sent or bound.
  A key the host does not know is skipped with a warning, the other still works; a host without `Voice`,
  `Web` or `Key` leaves it off.
- `hmp-interact` takes its player-facing texts from `messages` in `data/hmp-interact.json`, so a server can
  translate them: the **Stand up** prompt, the notices for a taken seat, an interaction in use, a cooldown
  (`{seconds}`), a missing character, group or item (`{amount}`, `{item}`), and an unavailable or failed
  interaction. A text left out or empty stays English, so a server that sets none sees no change.
- `hmp-houses` can show the House Cup on the Reception Hall hourglasses. The host keeps one set of house
  standings for every player and fills the hourglasses to it, but `hmp-houses` never set it, so the
  hourglasses showed whatever the game's own class and quest awards had added, as each client reported
  them, and none of the ledger. `hourglasses` (off by default, `HMP_HOUSES_HOURGLASSES`) is opt-in: when on
  it sets the standings to the ledger at start and after every completed or recovered transaction, clamped
  to the host's `-1000000` to `1000000`, and refuses the game's awards. Off, nothing changes; a host without
  `HousePoints` skips it. The hourglasses keep the last ledger standings after `hmp-houses` stops.

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.14.0`.
- `hmp-core` batches concurrent group reads by table in groups of up to 100 owners. Every new check
  still reads the database. A temporary connection error from another resource triggers bounded
  retries for the shared read, even when the error arrives as a plain object. Writes are never retried.
- `hmp-inventory` gives one account as many `startingItems` sets in 24 hours as it may hold characters
  (`maxCharacters` of `hmp-core`). A character made beyond that starts without them, and the log says so.
- `hmp-worldstate` no longer sends the account ID of whoever changed an entry to every client with
  `hmp-worldstate:change`; no client read it. `state.subscribe` handlers and `updatedByAccountId` on the
  server are as before.
- `hmp-core` adds `groups.staff(player, rules)`: whether the player holds one of the groups and, with the new
  `requireVerifiedStaff` (on by default, `HMP_CORE_REQUIRE_VERIFIED_STAFF`), the session's identity is the
  host's proven account ID, as `hmp-admin` asks with `requireVerifiedIdentity`. The `adminGroups` of
  `hmp-business`, `hmp-doors`, `hmp-houses`, `hmp-loot`, `hmp-progression`, `hmp-pvp`, `hmp-spells` and
  `hmp-worldstate`, the `editorGroups` of `hmp-emotes` and the editor group of `hmp-racing` and
  `hmp-expeditions` are checked with it. A server whose host supplies no account ID sets
  `requireVerifiedStaff` to `false` to keep staff commands.
- `hmp-progression` works out a character's level from its stored XP with the game's level table, and adds
  one talent point for each level from 5 up as the level is reached. A native report now only confirms the
  snapshot; `progression.setLevel` takes the start of a level from the same table instead of asking the
  player's game. Stored talent points are kept, and a character whose reported level is already stored is
  not paid for it again.
- `hmp-admin` hides the admin's own body with `LocalPlayer.setVisible`, the `1.16` name of
  `setVisibility`, and ends the landing protection on `localLanded` instead of polling the height on a
  host that has it.
- `hmp-doors` and `hmp-spells` re-resolve only the players a group change is about. Every
  `hmp:groups:changed` re-resolved every online player, which reads their groups and character metadata from
  the database and sends each a new policy; hmp-houses and hmp-jobs set groups on every character load, so a
  wave of logins cost queries for every player online at each one. A change that names an account or a
  character now re-resolves the sessions it names, as `hmp-blips` already does, and one that names nobody
  still re-resolves everyone.
- `hmp-spells` checks a cast or stop report against the player's policy as last resolved instead of reading it
  from the database for each report, which took four queries per cast from the shared pool. A sync resolves the
  policy again after every group, grant, loadout, rule, provider and definition change, a grant or loadout
  written through hmp-core by another resource drops it, and a policy from another session or character, or
  30 seconds old, is read again. The session ID survives copies between resources. Older Core versions
  use `connectedAt`. An incantation still reads the policy from the database each time.
- `hmp-inventory` reads a character's container before it creates one. Opening or refreshing the screen,
  `get`, `count`, `has` (which shops and the bank menu call) and every add, remove, move and use first ran
  an `INSERT ... ON DUPLICATE KEY UPDATE` on the container, a write that waits for any transaction holding
  the row, and then read it; the container already exists for any character that has loaded.
- `hmp-inventory` skips a native save of the rows the database already holds. The autosave wrote every
  online character's whole native inventory at once every 30 seconds, changed or not, and the queued
  writes held up every other resource's queries; it now writes only the characters whose rows changed
  since they were loaded or last saved. A write that fails is made again.
- `hmp-inventory` no longer reads a native inventory whose revision is the one last saved. Every autosave
  still read all rows of every online character in one go, and on a full server every other resource waited
  behind it.

### Fixed

- `hmp-admin` refuses a staff action when the player id now belongs to someone else. A ban, bank change
  or any other action confirmed after the target left reached whoever had been given that id since.
- `hmp-loot` keeps a take made while an earlier sweep was still deleting. That sweep went on to release
  the new take and delete its row, so the lootable refilled early and the take was lost on restart.
- `hmp-gauntlet` no longer ends a run that is still forming when its fighters die in the lobby, and a
  fighter who died there no longer starts the run counted as down.
- `hmp-emotes` keeps the figure standing when a player picks Place in the menu. Closing the menu for the
  placement made the server close it again, and that second close hid the figure being placed.
- The `hmp-admin` player list shows every connected player in pages of 30 instead of stopping at the first 32,
  and a staff warning now appears on the warned player's screen; it was recorded but never shown.
- `hmp-doors` keeps grant changes with the character that requested them and drops outdated policy
  replies and lock-picking checks when the player disconnects or changes character. A new
  `hmp-core` session ID distinguishes reconnects even when resources receive copies of the session.
- `hmp-emotes` keeps every favourite a player stars or unstars in quick succession. A change
  could read the list before the last one was saved, and its save then undid that one.
- `hmp-emotes` lets an editor rename a server alias when the list already holds `maxAliases`. The rename was
  refused as a new row, although it frees the old name.
- `hmp-racing` keeps the HUD closed for a racer who retires with `/race leave`. The next update opened it
  again, showing **Out** until the race ended. A racer who falls or is disqualified still sees **Out**.
- `hmp-mysql` moves `mysql2` from 3.23.4 to 3.25.0, which fixes an SQL injection
  ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)) on a database server that runs with
  the `NO_BACKSLASH_ESCAPES` SQL mode. Neither MySQL nor MariaDB sets that mode by default.
- `hmp-inventory` reports a native give, remove or use as done once the host has committed it. The wait for
  the player's game to confirm the revision no longer turns a committed change into an error; an unconfirmed
  one is logged as a warning.
- `hmp-webhooks` sends one spell alert per caster and spell in 30 seconds. Every report of a listed spell
  went to the destination's queue, which holds 40 messages and drops the oldest, so one caster's repeats
  could push a Gauntlet or activity result out of it.
- `hmp-progression` keeps at most 512 Floo flames a game reports for one connection and for one character,
  well over the flames the game has. `flooFlames.set` is not held to that.
- `hmp-gauntlet` takes a run's preset only from the presets its config names. A name such as `constructor`
  now falls back to the default preset, like any other unknown one.
- The example `hmp-admin` config gives grade 1 staff no-clip, as the built-in default and the README do;
  a server that copied the example never had it. The `hmp-banking` README registers a currency of its own
  instead of `galleons`, which `hmp-banking` owns and refuses, and the `hmp-audio` README no longer lists
  the wheel and `f13` to `f24` as voice volume keys, which the config refuses when it starts.
- `hmp-loot` takes a lootable `model` of up to 256 characters. It was held to the 64 characters of an
  item id, so a Blueprint path of ordinary length, such as a chest's, stopped the resource from starting.
- `hmp-mysql` lets `HMP_MYSQL_URL` override `data/hmp-mysql.json`, as DATABASE.md says the environment
  does. The URL only filled in what the file left out, so a server that copied the example file and set
  the URL still logged in with `CHANGE_ME` from the file. What the URL names now wins over the file, a
  URL without a port means 3306, and the single `HMP_MYSQL_*` variables still win over the URL. A server
  that has both should check that they name the same database. A `url` inside the file works as before.
- `hmp-jobs` shows a staff list of more than 31 employees in pages. The management menu holds 32 options
  and dropped the rest, which were the lowest grades: the very employees a manager may promote or
  dismiss.
- `hmp-jobs` no longer pays a deleted character. `hmp-core` keeps the row of a deleted character and its
  employment stayed, so a job with `requireDuty: false` went on paying it, from the employer's account.
  `employment.employees` now lists the employees whose character still exists, for payroll and the staff
  menu alike; with `includeTerminated` it lists everyone, as before.
- `hmp-jobs` audits and announces the duty a job switch ends. `employment.setActive` dropped the duty of
  the old job without an audit row, and neither it nor going on duty for another job raised
  `hmp:jobs:duty` for the one that ended, so a shop did not bring its stand-in vendor back and job
  markers stayed until something else refreshed them. A player who leaves or changes character while
  `duty.set` is checking them no longer ends up on duty with nothing to clock them out.
- `hmp-emotes` refreshes only the players a group change is about. It answered every `hmp:groups:changed`
  by reading the edit permission and the wheel favourites of each online player again and sending each
  the whole alias list, so one promotion or house change cost queries for everyone online. The change
  names the account or character it belongs to, and only its players are refreshed now, as `hmp-doors`
  and `hmp-spells` already do. A change that names nobody still refreshes everyone.
- `hmp-emotes` keeps a player's place in the emote menu when they star an emote or an alias changes. The
  menu filtered its list again and went back to the top of some 11,000 rows each time. A menu closed by
  the server, through the `ui.close` export, now takes its preview figure with it.
- `hmp-inventory` closes on Escape and keeps the selected item when its screen refreshes. Escape did
  nothing, and every refresh cleared the selection, so a player drinking several potions had to pick the
  potion again after each one. The selection now stays while that item is still there, and a long item
  name wraps instead of running over the next card.
- `hmp-spawn` sends one pick per spawn screen. The page sent a pick for every click until the screen
  closed, and since the server takes one per opening, the second click of a double-click came back as a
  failure: the player read "No spawn selection is open" and the selector opened again over the teleport
  that was already running. A pick that fails, or a screen that opens again, lets the player choose once
  more.
- `hmp-ui` opens an input dialog in its first field and submits it with Enter. The dialog focused its
  submit button, so whatever a player typed first went nowhere and Enter sent the defaults, and Enter in
  a dialog with two or more text fields did nothing. The first field now has the focus, with the text of
  a one-line field selected, and Enter in any one-line field submits; in a text area it still starts a
  new line.
- `hmp-spells` and `hmp-doors` keep every grant made at the same time. A character's grants are one value
  that each call read, changed and wrote whole, so of two calls sent together one was lost although both
  answered `true`. The changes of one character now run one after another, the bonus loadouts of
  `hmp-spells` included.
- `hmp-blips` keeps a marker that is placed while markers are being replayed. A replay works out who may
  see each marker, which takes a moment, and the client then drops every marker the replay does not name,
  so one placed or updated in that moment vanished from the map until the next replay. The replay now
  names it too.
- `hmp-houses` keeps every common-room grant and bar made at the same time. `commonRooms.grant`,
  `revoke`, `clear`, `bar` and `unbar` each read the character's list, changed it and wrote it whole, so
  of two calls sent together the last write won: barring all four houses at once left one of them barred.
  The changes of one character now run one after another.
- `hmp-inventory` takes a used item from the character who used it. The item was removed from the
  player's active character once its `use` handler had finished, so a player who changed character during
  a slow handler kept the first character's item and lost the same one from the second, or the use failed
  after its effect had already run. A player who left during the handler kept the item too. It now always
  comes off the character the use began with.
- `hmp-interact` keeps a player to one interaction until its handler is done, as its README says. The
  player was released as soon as the progress bar or the handler began, so pressing F again ran the same
  handler beside itself, before the cooldown that only starts after a handler has finished. A second
  press is now ignored while the first is running. A handler that is still running after 10 seconds no
  longer holds the player back, so one that never settles cannot lock them out.
- `hmp-gauntlet` ends the run when the last fighter still up leaves. It looked for a fallen party only as
  a fighter went down, so with one fighter down and the other gone the run went on with nobody up, and
  since the server has one run at a time, nobody else could start one. The run now ends as it does when
  the whole party has fallen, with its score kept.
- `hmp-quidditch` sends the scoreboard the time left instead of the server's clock time, so the match
  clock no longer runs early or late by however much a player's PC clock is off. The results panel
  shrinks to fit the screen: at 1280x720 it showed 8 of 14 players and cannot be scrolled. A player who
  connects no longer causes a "House sync failed" warning; `hmp-houses` sets the house itself once a
  character loads.
- `hmp-quidditch` lets a Seeker finish a catch while another is close to the Snitch. The session kept one
  holder and one timer, and each Seeker inside the catch radius took both over on every tick, so with two
  of them there nobody could catch the Snitch and both were told they were closing on it many times a
  second. Every Seeker now has a hold of their own, with their own catch bar, and the first one to
  complete it makes the catch.
- `hmp-duels` limits how fast a player sends duel challenges: three in 30 seconds, as a wand clash offer
  already was. Nothing limited `/duel <player>` followed by `/duel cancel`, and every round opened
  another prompt on the target's screen, with the cursor and locked controls that come with it.
- `hmp-duels` counts a duel or wand clash cancelled by one of its players as a forfeit. The challenger
  leads the `hmp-activities` session, so `/activities cancel` ended a running duel without a winner: a
  duelist about to lose kept their rating, and a clash cost no health. The other player now wins, as with
  `/duel forfeit`. A challenge nobody accepted yet, and a cancel by a resource, end without a winner as
  before.
- `hmp-duels` shows a rebound push key on the wand clash strip. The host hands `Events.onClient` handlers
  the payload already parsed, and the `hmp-duels:clash:key` handler parsed it again as JSON text, so
  every report was dropped: a player who moved the key on the Controls page kept seeing the server's
  `pushKey`, and one who left it on no key was not told. An object is now read as it is and a string is
  still parsed.
- `hmp-business` refuses a listed offer past the 24 a counter can show. `hmp-shops` takes 24 offers per
  shop and drops the rest, so the 25th could be priced and stocked but no customer ever saw it. Adding or
  restoring it now fails with `HMP_BUSINESS_OFFER_LIMIT`, and a counter declared in the config with more
  keeps its first 24 and logs the others.
- `hmp-business` keeps a counter form while the console refreshes. The server sends an open console a new
  model after every purchase, sale and duty change on the server, and the page drew the form again from
  it, so a manager lost what they had typed and the cursor with it. Values changed but not yet saved now
  stay, the rest follows the server, and a refused save keeps them too.
- `hmp-shops` charges only the price the player confirmed. The menu showed the total of the offer as it
  was opened and then bought at the price the offer had by then, so a price raised while the dialog was
  open was charged without being shown, and a lowered one was paid out on a sale. A changed price is now
  refused with `HMP_SHOP_PRICE` and nothing moves. `transactions.buy` and `sell` take the agreed
  `unitPrice` for the same check.
- A refund for a shop purchase now reaches the character who paid. When the item could not be handed over
  because the buyer had left or changed character, the `hmp-banking` provider for `hmp-shops` and the
  till of `hmp-business` credited the player's active character: after a disconnect that threw and the
  money was gone, after a switch it went to the other character. Both now use the character the purchase
  was made with. `hmp-shops` also returns the reserved stock when the refund itself fails; before, the
  stock was lost with it.
- `hmp-beasts` keeps every change to a bag that is read from the database. A bag no player holds is read
  for each call, and two calls that read it together each changed their own copy and saved it whole, so
  the last save won: two `bag.give` calls for an offline character kept one beast, and a beast caught
  while the player's bag was still loading was lost at the next save. Calls that read the same bag at the
  same time now share one copy, so each save carries every change before it. A beast caught while the bag
  loads is stored once, also when the bag is adopted from the game, and stays in the player's bag.
- `hmp-core` no longer deletes a character that is still loading. `characters.delete` only refused a
  character claimed by another session or already active, and a load claims the character before it sets
  it, so a delete sent right after a select went through: the load then finished and the player played a
  deleted character whose slot was free again. A delete is now refused with
  `HMP_CORE_CHARACTER_IN_USE` for as long as a select of that character is running, the unload of the
  previous character included, and a select that comes while the delete is running is refused with
  `HMP_CORE_CHARACTER_NOT_FOUND`.
- `hmp-jobs` pays a salary again once an employer short of Galleons is topped up. The scheduler builds one
  bank reference per pay period, and `hmp-banking` keeps a reference whose transfer failed as failed and
  refuses it from then on, so every later run of that period failed with "already been used" and the
  employee was never paid again. The scheduler now checks that the employer's account covers the salary
  before it writes to the ledger, so a short account adds no failed rows and the salary goes out within a
  minute of the top-up. A period whose transfer still failed moves on to a new attempt reference (`:r1`,
  `:r2`, ...), at most once per pay interval; a completed one still replays, so nobody is paid twice.
- A listener that throws on an event a Foundations resource raises is now logged instead of becoming an
  unhandled rejection charged to that resource. `Events.emit` returns a promise that rejects when a handler
  fails, and `hmp-banking`, `hmp-shops`, `hmp-business` and `hmp-jobs` wrapped it in a `try` that never saw
  the rejection, while `hmp-activities`, `hmp-beasts`, `hmp-blips`, `hmp-duels`, `hmp-emotes`, `hmp-houses`,
  `hmp-interact`, `hmp-loot`, `hmp-npcs`, `hmp-pvp`, `hmp-spells` and the expeditions, gauntlet, house wars
  and racing gamemodes did not handle it at all. Handlers still run at once, as before.
- `hmp-inventory` no longer fails an add, remove, move or use that it has already committed when an
  `hmp:inventory:changed` or `hmp:inventory:used` listener throws. The host rejects `Events.emit` when a
  handler fails, and the rejection reached the caller after the items had moved: a bank withdrawal then
  reversed the debit while the player kept the cash, a shop refunded a purchase whose item stayed, and a
  deposit or sale lost the cash or item. Listener failures are now dropped once the change stands, as
  transfers already did.
- `hmp-worldstate` builds and serialises its snapshot once for a `syncAll`, instead of once per player, so a
  resync or the start-up push costs one `JSON.stringify` however many players are online. It answers at most
  three `hmp-worldstate:ready` messages per player every 10 seconds, so a modified client can no longer have
  the whole snapshot rebuilt and sent at will, and it drops a disconnected player from `syncedPlayers`, which
  only ever grew.
- `hmp-houses` and `hmp-progression` announce a ledger transaction once. Two calls with the same
  reference that both read it pending, or a `recover` racing the award, applied the points once but both
  raised `hmp:houses:points` or `hmp:progression:changed`, so a listener counted the award twice. The
  repository now tells the caller whether it was the one that completed the transaction, and only that
  caller announces it. `hmp-progression`'s `recover` now raises `hmp:progression:changed` when it completes
  a pending reward, as `hmp-houses` already did for points, so the award is not left unannounced when the
  recover wins the race.
- `hmp-progression`, `hmp-houses` and `hmp-emotes` start again after a failed start. Each kept the first
  start's promise, rejected or not, so a database that was not ready yet when the resource started (or a
  migration that failed once) left every later call failing with the same error until the resource was
  restarted by hand: no experience, House points, talents or emote aliases. A failed start is now tried
  again by the next call that needs it, as `hmp-core` does, and the `resourceStart` handler logs the failure
  instead of leaving an unhandled rejection.
- `hmp-banking` checks a player's transfer access again just before a menu transfer moves money. The menu
  checked access once, when it opened, and then waited on the account form and the confirmation; a clerk
  whose group or grade was taken away in the meantime could still send the organization's funds. A player
  who lost access now gets the access notice and nothing moves, as with deposits and withdrawals.
- `hmp-audio` keeps `/audio play` to the caller's own test, as the README says. The command took any range
  up to 10,000,000 cm from any player and kept up to `maxActivePerOwner` (128) of their sounds at once, so
  one player could play any event for the whole server again and again. `play` now reaches no further than
  `defaultRange` (a shorter range is kept), and a new test sound stops the caller's last one.
- `hmp-quidditch` takes a client's aim only when it is three finite numbers that point somewhere. The
  throw, keeper block and Beater swing handlers checked `aim.x` alone, so an aim with `y` or `z` missing
  made the launch NaN: a batted Bludger was put back at the centre of the pitch every tick for the rest
  of the match, and the quaffle was given a NaN velocity. A partial aim is now ignored: a throw does not
  happen, and a block or swing uses its usual direction away from the player.
- `hmp-duels` answers the right challenge when two are waiting. A player challenged by two others could
  answer neither: Accept and Decline, from the prompt or typed, did nothing while more than one challenge
  stood, until both expired. The prompt now answers the challenge from its own challenger, and a typed
  `/duel accept` or `decline` the newest, as `/clash` already does; `duels.accept` and `decline` take an
  optional challenger. A typed answer also closes the prompt without the prompt declining the same
  challenge again, which logged "Challenge prompt failed" on every typed answer.
- `hmp-business` keeps the item of an existing offer. Counter stock is kept per offer, not per item, and
  `offers.set` (the manager screen's offer form and `/business offer` with an existing offer id) accepted a
  new `item` for an offer that already had stock, so a manager could shelve cheap items and withdraw or sell
  the same number of any other registered item. A different item on an existing offer is now refused with
  `HMP_BUSINESS_OFFER`; add a new offer for it instead.
- `hmp-jobs` keeps a player on duty when a character switch is refused. It clocked the player out while
  answering `hmp:character:may-switch`, before it could know whether another handler, such as `hmp-banking`
  during an operation, refused the switch; the player then stayed on the same character but off duty, out
  of duty-only payroll and staffed counters. A switch that goes ahead still clocks out, on
  `hmp:character:unloading`.
- `hmp-gauntlet` lets only the run's host stop it. `/gauntlet stop` ended the server's one run for
  whoever typed it, so any player, in the party or not, could cancel another party's run, clear its
  enemies and keep its score off the board. Another player's stop now leaves the run going and tells
  them only the host can stop it; the activity's leader stays the host, as before.
- `hmp-jobs` pays a salary when it is due on every database time zone. Payroll read `last_paid_at` as the
  text the driver returns, which is in the database session's time zone, and parsed it in the server
  process's own; when the two differed, as with a database in UTC and a server in Europe, salaries came
  an hour or more early or late. The repository now reads `UNIX_TIMESTAMP(last_paid_at)`, the stored
  instant, the same way `hmp-houses` counts its windows on the database clock.
- `hmp-admin` timed bans last as long as they were set for. The end was a JS `Date` sent as UTC text, which
  MySQL reads in the session time zone, while the active-ban check compares it with `CURRENT_TIMESTAMP`; on
  a database not running in UTC every timed ban was off by that offset, so on a UTC+3 host a ban of up to
  three hours never took effect. The end is now counted in SQL from `CURRENT_TIMESTAMP`.
- `hmp-audio` saves the voice volume a player sets with the volume keys. The host hands `onClient`
  handlers the payload already parsed, and the server parsed it again as JSON text, which failed on the
  object: no volume was ever written, so every player started at the default again on each join. The
  handler now reads an object as it is and still parses a string.
- `hmp-activities` no longer lets a player join an unlisted or private session through its chat command.
  `/activities join` searched every session by id or prefix, so any player could enter a session the README
  keeps for trusted server code, and `status`, `leave`, `cancel` and the others could look up sessions the
  player was not in. `join` now finds public sessions only, and the other actions only the player's own.
- `hmp-ui` finishes a progress bar only once its duration has passed. The server took any `true` from the
  client as done, so a modified client could answer a progress request at once and skip every timed
  action built on it, such as an `hmp-interact` interaction with `progress`. A completion that arrives
  sooner than the duration after the request was sent is now treated as a cancel and logged.
- `hmp-core` gives no session to a player who leaves while the duplicate-session check is still running.
  With `replace-old` the old session's teardown yields, and with `allow-group` the account group lookup
  does; the player's disconnect found no session yet, and the connection then went on to store one and raise
  `hmp:session:ready` for a player who was gone. That session was never removed, and a later player given
  the same id took it over, with another account. The connection now stops once the player has left.

- `hmp-inventory` uses the item a player picks in the inventory screen. The host hands `onClient` handlers
  the payload already parsed, and the use handler parsed it again as JSON text, which failed on the object
  and left an empty target: every pick from the screen fell through to custom slot `NaN` and answered
  "That slot is empty", native potions included. The handler now reads an object as it is and still
  parses a string.
- `hmp-inventory` refreshes an open inventory screen when the player's native rows change. The screen
  reads them from the host's authoritative inventory, but only custom item changes sent it a new model,
  so a potion drunk from the screen kept its old count until the screen was closed and opened again.
  `playerInventoryUpdated` now refreshes an open screen too, folded into one read like any other refresh.
- `hmp-worldstate` keeps `broadcast: false` systems out of the snapshot a client gets when it joins.
  Changes and clears to those systems were never sent, but the snapshot carried every system, so each
  joining client received the racing tracks and records, expeditions and their records, the gauntlet
  board and the common room holds, data the README says is never pushed to clients.
- `hmp-core` raises `hmp:groups:changed` only when a group set changes something. `hmp-houses` and
  `hmp-jobs` set a character's groups again on every load, and each set wrote the row and raised the
  event even when the grade and metadata were already the same. `hmp-doors` and `hmp-spells` answer the
  event by resolving every online player again (three and four queries each), so every join cost a few
  queries per online player and a full server rejoining after a restart grew with the square of the
  player count. A set that matches the stored group now writes nothing and raises nothing.
- `hmp-business` runs the actions picked in the business screen. The host hands `onClient` handlers the
  payload already parsed, and the action handler parsed it again as JSON text, which failed on the object
  and left no action: every button answered with an error instead of setting an offer, restocking, paying
  out or managing staff, so a manager who is not an administrator could not run their business at all.
  The handler now reads an object as it is and still parses a string.
- `hmp-business` keeps an administrator's unlimited offer unlimited when a manager edits it. The business
  screen sent `unlimited: false` for every edit a manager saved, so a new price or label turned the offer
  into a limited one with an empty shelf, and a manager's price from `offers.setPrices` or the `ui.manage`
  menu was refused because the service read the flag the offer already had as the manager turning it on.
  The screen now keeps the flag for a manager, and the service refuses only a manager who turns it on.
- `hmp-spawn` takes a destination only from a selector it opened for the player, and once per opening. The
  selection event was accepted at any time, so a client could land its character on any offered
  destination in the middle of play. A pick that fails still leaves the selector open, and `Spawn.spawn`
  and `ui.open` work as before.
- `hmp-inventory` uses one item at a time per character. A use reads the slot, runs the item's handler and
  only then removes the item, so a second use of the same slot that arrived while the first was still in
  its handler found the item too and ran the effect again: one item, two effects. A use that arrives
  while another is running now rejects with `HMP_INVENTORY_BUSY`. The hold ends when the use settles,
  after 5 seconds, or when the character unloads or the player leaves, so a native use the host never
  answers or a handler that never resolves cannot block the character's items until a restart.
- `hmp-ui` gives a player their controls back for a progress bar they cannot cancel when it follows a
  dialog. A dialog's focus and control lease carry over to the next request for 160 ms, so chained menus
  keep their backdrop, and an uncancellable progress that came in that window, such as the one
  `hmp-interact` shows after an option is picked, kept both until it ended: the player could neither move
  nor press Escape, while on a slower connection the same progress left them free. The progress now lets
  go of both as it starts; a cancellable one still takes over the dialog's focus.
- `hmp-ui` no longer hides a notification that arrives as the one before it leaves. The page reports when
  its last toast has gone, and a toast sent while that report was on its way was drawn into a hidden view
  and never seen. The report now names the newest toast the page had, as it already did for the contest
  strip, and one that is out of date leaves the view up.

## [0.13.0] - 2026-12-04

### Added

- `hmp-admin` stops the game's ambience. `/silence` (or **Stop ambience** in the environment menu)
  stops every sound playing at that moment for the players in the admin's room, matched on map, region
  and virtual world, and `/silence server` for every connected player: the ambience and music loops
  stay off, while footsteps, voices and spells start again with the next one. It uses `Audio.stopAll()`,
  which stops every engine sound, so other resources' looping sounds stop too. `/silence on` keeps the
  ambience off for every player until `/silence off`. On ArcaneMP `1.16` or newer the server mutes the
  Wwise events in the new `"silenceEvents"` (sixteen ambience and crowd chatter loops from the game's own
  soundbanks by default, at most 64) with `Audio.setMutedEvents`: every client refuses them, joiners and
  every room included, other sounds play on, and `/silence off` plays them again at once with no loading
  screen. Silence mode adds its events to the host's muted list and takes back only those, also when
  `hmp-admin` stops. On an older host, or with an empty `"silenceEvents"`, each client stops the sounds
  once, then again in every room it enters, never on a timer, and a player who joins or reconnects gets
  the mode once their session is ready, as does every ready session when `hmp-admin` starts again;
  `/silence off` then ends the mode without a loading screen, and the ambience comes back at each player's
  next load. `/silence restore [room|server]` brings a stopped ambience back at once by reloading the map
  of each Overland player in the admin's room (the default) or on the server where they stand, behind its
  loading screen, and is refused while silence mode is on. `"silenceAtStart": true` in
  `data/hmp-admin.json`, or `HMP_ADMIN_SILENCE_AT_START=true`, turns silence mode on from every start.
  `"silenceCommand"` (or `HMP_ADMIN_SILENCE_COMMAND`) renames the command, and an empty name turns it
  off, leaving the environment menu. Only staff with `admin.environment` can run it; the command
  refuses anyone else before doing anything. `actions.environment` gains `silence`, `silenced`,
  `silenceMode` and `restoreAmbience`, gated by `admin.environment` and audited, and `status()` reports
  `silenceMode` and `silenceMuting` (whether the mode mutes events on this host).

- The `hmp-housewars` gamemode: houses fight each other for the House Cup. Players join a battle lobby as
  their character's house (`/housewars host [arena]`, `join`, `start`), and the houses fight
  best-of-`rounds` elimination rounds in an arena, a configured one or open ground around the host.
  `/activities start` cannot start a hosted lobby; the housewars owner API can. Each round puts every
  house in its own ground-snapped corner through a countdown. Fighters of different houses are then
  hostile to each other through host pair overrides, with lock-on and a kneel finish, while housemates
  never are, and an `hmp-pvp` rule keeps every hit non-lethal. Everyone is held inside the arena until the
  round ends. A round goes to the last house standing, or to the one with the most fighters up when time
  runs out. Health recovery runs only between rounds. Fighters who leave are out of the match, so the
  battle's PvP rule no longer covers them, but the finished event still lists them with `left: true`, and
  kneeling fighters stand up when released. The winning house earns `housePoints.win` and every house
  with a fighter left at the end `housePoints.participation` through the `hmp-houses` ledger, but only after
  a round that ran `minPayoutRoundSeconds` or had KOs by `minPayoutKillers` different fighters; a forfeit
  round never counts. A match
  pays nobody when any character who fought in it, leavers included, was in a paid match inside the
  cooldown, and a daily cap limits each house; both come from the ledger (character ids in each row's
  metadata, and `points.total` since midnight), so they survive a restart and a new player id. Every match that started raises
  `hmp-housewars:finished` once, also with a stopped result when the resource stops or the activity is
  cancelled outside the gamemode.
- `hmp-activities` definitions take a `canStart` gate beside `canCreate` and `canJoin`. It runs after the
  player, role, team and readiness checks and receives the starting player and the `resource` of the owner
  context, so a gameplay resource can refuse `/activities start` and still start through its own owner API.
- `hmp-houses` `points.history(house, limit, filter)` takes an optional `{ resource, since }` filter, and
  `points.total(house, filter)` sums a house's rows that did not fail with no row limit. `since` is measured
  as an age on the database's clock, so the MySQL session time zone does not shift it.
- `hmp-core` identifies players by the host's proven `player.accountId` on hosts that supply it, stored
  as `host-account` with `verified` trust. When a player brings one, only that ID picks their account:
  client-reported Steam, Epic Games, Discord and hardware IDs are linked to it only when no other account
  holds them, and one another account holds is logged as shared and left there. Without `accountId` the
  client-reported IDs decide the account as before, `asserted`. The client-reported Epic Games account ID
  (32 hexadecimal digits, stored lowercase) is a linked identifier, `client-epic`, ranked below
  `hardwareId` in the default `identityOrder` `["accountId", "steamId", "discordId", "hardwareId",
  "epicId"]`. A server with its own `data/hmp-core.json` or `HMP_CORE_IDENTITY_ORDER` adds `accountId`
  and moves `epicId` last to keep this behaviour.
- Accounts made before the host supplied `accountId` hold no `host-account` and are not adopted
  automatically, since their client-reported IDs cannot show who owns them. Their players get a new
  account on their first join with an account ID. A server owner moves a confirmed player back to the
  old account with `accounts.linkIdentity` or one MySQL update, as the `hmp-core` readme describes.
- The `hmp-expeditions` gamemode: cooperative expeditions. A party (`/expedition host <id>`, `join`,
  `start`) gathers at an expedition's entrance and fights through its stages in order. Each stage spawns a
  pack of native enemies through `hmp-npcs`, and the last can hold a boss. Packs grow and bosses toughen
  for every fighter past the first, and enemy ownership rotates across the party. Each fighter sees the
  current fight as a ground ring and a HUD with stage, foes and time left. The boss spawns first, and a
  stage that falls short of its orders fails the run, with no experience and no record. Clearing the last
  stage pays fighters still within `rewardRadius` (40 m by default) of the fight `experience` through
  `hmp-progression`, after a cooldown read from reward history, and keeps the fastest clear as the server
  record. A wipe, a vanished enemy, a failed instance, the time limit or `/expedition stop` fails or ends
  the run, and whatever enemies remain are removed. Standing enemies are checked every two seconds, and one
  gets five seconds for its `npcDied` before it counts as vanished; a stage with no free `hmp-npcs` slot
  fails the run. `maxEnemiesPerStage` defaults to 24 and each stage stops at the slots free in `hmp-npcs`;
  a run with a stage cut that way still pays but sets no record. With `instanced: true`, each run takes a
  virtual world of its own; the shared-world fallback only detects a host that throws when its player
  world is written, since a plain property read back always matches.
  Editors build expeditions in game (`/expedition edit new`, `stage <enemy> [xN]... [boss <enemy> [health]]`,
  `save`), stored in `hmp-worldstate` one key per stage, or list them in `data/hmp-expeditions.json`.
  Every run that started, including one stopped by the resource, raises `hmp-expeditions:finished`.
- `design/arcanum` is the single source of the Arcanum look: `tokens.css` (colour, type, space, corners,
  elevation and motion as `--arc-*` properties) and the Cinzel and Spectral fonts with their OFL licences.
  Spectral SemiBold joins Spectral Regular. `scripts/arcanum.mjs` copies it into a resource's `dist/`, so
  each resource keeps shipping its own copy. `hmp-ui`, `hmp-characters` and `hmp-inventory` now take their
  fonts from it instead of three identical copies; their builds produce the same files as before.
- The `hmp-racing` gamemode: broom races through checkpoint courses. A host opens a race lobby with
  `/race host <track>`, others `/race join`, and `/race start` puts everyone on a grid, holds them through
  a countdown, and turns their fast travel off until the race ends. The server samples every racer's
  position and judges each gate along the path between samples, lap by lap, so no client reports its own
  progress. A first sample over `maxSpeedCmPerSecond` keeps the last good position and passes no gates,
  and a teleport stays over the limit and disqualifies on the second sample. A stalled position that
  repeats the last one does not move the clock, so the catch-up after lag is measured over the whole
  stall. The first finisher starts a grace period for the rest. Racers see their next gates as shapes and
  a HUD with place, lap, gate and time. Editors build tracks in game by flying them
  (`/race edit new`, `point`, `save`), stored in `hmp-worldstate` one key per gate, or list them in
  `data/hmp-racing.json`. Personal bests are kept for every finished run; the track record is only taken
  from ranked runs. `minimumRacers` sets how many racers must have finished or still be flying when the
  first one crosses the line for the run to be ranked, so one who leaves or falls out before then does not
  count and one who quits during the grace period cannot unrank the winner; every race raises
  `hmp-racing:finished` with its results and `ranked` flag.
- `hmp-duels` ranks duelists. Every duel that began and has a winner is recorded against both duelists'
  characters, captured as the countdown starts, in `hmp_duel_matches`; a knock-out, a forfeit or a
  disconnect after the fight starts also moves an Elo rating in `hmp_duel_ratings` (1000 to start, K 48
  for a character's first ten duels and 32 after, never below 100). A duel that ends before the fight, or
  any way but a knock-out within its first three seconds, is left unrated. A pair past three rated duels
  in an hour, or ten in 24 hours, plays the rest unrated; the count covers the two accounts as well as the
  two characters, so rotating characters does not reset it. `hmp:duels:rated` leaves out the player id of
  a duelist who no longer holds the character that fought, and soft-deleted characters drop out of
  `rank`, `top` and `history`. Both duelists see their new rating, and `/duel rank [player]`,
  `/duel top` and `/duel history [player]` read it in chat, as does the new `ranking` export for other
  resources. `ranking` in `data/hmp-duels.json` sets every value or turns the ranking off; with it off no
  database is imported at runtime, though the pack still requires hmp-mysql through hmp-core.
- `hmp-duels` wand clashes, a second mode beside the duel on the game's own wand link. `/clash <player>`
  offers one through a private `hmp-activities` invitation in its own exclusive `duel:clash` activity,
  so a player is never in a duel and a clash at once; the server checks both players again on
  acceptance (connected, up, same area and virtual world, 1.5 m to `maxDistance` apart, not resting).
  `/clash accept <player>` answers one of several offers, the newest without a name; a challenger may
  make three offers in 30 s and waits 30 s before offering again a player who declined or let it expire.
  Once the beams meet, each press of the push key moves the clash point toward the opponent. The client
  sends only the press: the server drops presses faster than `minPushIntervalMs`, moves the clash point
  itself and reads the winner off it, so no client can name one. The loser loses `loserHealthShare` of
  their maximum health (a quarter by default) but never the last point, and never more than the latest
  health known. A clash pushed out with beams that met then stuns both for `stunSeconds` through a server
  hold and their own client's input hold, while an `hmp-pvp` rule refuses every hit on or by them; a
  forfeit stuns nobody. Both characters rest `cooldownSeconds` before another clash, kept on the
  character the clash began with. A player who
  leaves or falls mid-clash loses it with no further cost. Each player follows the clash on `hmp-ui`'s
  contest strip: their own name on the left, the clash point as a tug bar, then the push key or the
  result. Every clash with a winner raises `hmp:duels:clashed`, and the new `clash` export offers clashes
  for other resources. `clash` in `data/hmp-duels.json` sets every value or turns the mode off. It needs
  HogwartsMP `1.9` or newer for `WandLink`; an older host keeps the mode off with one warning.
- `hmp-ui` contest strips: `contest(player, strip)` on the server, `contest(strip)` on the client, show
  a thin Arcanum bar at the bottom of the screen for a two-sided struggle, the viewer's name always on
  the left, a tug bar driven by `value` (0-1) between the names, and under it a key hint or the result
  (`won`, `lost` or `draw`, with an optional detail line). It never takes focus or the pointer, sits
  under the overlay of a dialog that opens meanwhile, follows
  each update with a short transition that reduced motion turns off, names its key by the player's
  keyboard layout through `Key.getLabel`, and closes itself after `timeoutMs` without an update
  (10 s, or 4 s once there is a result). `contest(player, null)` closes it; `close(player)` leaves it.
- `hmp-ui` registers the Arcanum fonts it ships for world text on every client, `arcanum-display`
  (Cinzel) and `arcanum-body` (Spectral, SemiBold as its bold face), so a server `TextLabel` can draw in
  them. The server's `fonts()` export returns the two family names to pass as a label's `font`, or `""`
  for both when `"worldFonts"` is off in the new `data/hmp-ui.json` (or `HMP_UI_WORLD_FONTS=false`). It is
  on by default and changes nothing on screen until a label asks for a family. Each client asks once its
  script runs and is answered once per connection. A host without `Fonts` (older than HogwartsMP `1.14`)
  registers nothing, and its labels draw in the game's font.
- `hmp-interact` interactions can follow a moving entity. A registration's `entity` (`{ kind, id }`, the
  kind one of `player`, `npc`, `beast`, `worldObject` or `character` and the id its network id) takes the
  place of `position`: the prompt rides over the body through the client's `Hud.showPromptOn`, and the
  server measures the radius from where the entity is on the server when F arrives, again after menus and
  progress, so a client never names a position. The server tells each player which moving interactions are
  within their prompt distance every `entityScanMs` (250 ms by default, 100-2000), only when that list or a
  distance by 50 cm changes or their client asks for its snapshot again, and only while one is registered,
  resolving each followed entity once a scan. A player's own entity never prompts them, an
  entity in another virtual world never counts, and one that is gone does nothing. It takes no `object`,
  `character` or `seat`. `"entityPrompts": false` in `data/hmp-interact.json` (or
  `HMP_INTERACT_ENTITY_PROMPTS=false`) keeps them registered but inert. It needs ArcaneMP `1.16` or newer
  for `Hud.showPromptOn`; an older client shows no prompt for them, and fixed zones work as before.
- `hmp-interact` takes F from the game while one of its prompts is offered, so one press never both runs an
  interaction and sits the player on the game's own chair or opens its door. The client holds the key
  through `Game.setKeySwallowed` (the key the interact shortcut sits on now, after a rebind) only while a
  prompt shows, and gives it back as soon as none does, when it is disabled and when it stops; with no prompt
  the game's F works as before. `"swallowKey": false` in `data/hmp-interact.json` (or
  `HMP_INTERACT_SWALLOW_KEY=false`) leaves F with the game. It needs ArcaneMP `1.16` or newer; an older
  client shares F with the game as before.
- `hmp-interact` seats keep the sitter from casting, as the game's own seats do: the client anchors them
  with `seated: true`, which refuses their spells and Protego until they stand up. A seat's
  `seated: false` lets them cast. It needs ArcaneMP `1.16` or newer; a host that refuses the option seats
  them without it, as before.
- `hmp-spells` casting lock: `casting.lock(player, { resource, id, aim, reason })` keeps a player from
  casting, through the host's own `LocalPlayer.setCastingEnabled` and `setAimEnabled` holds on ArcaneMP
  `1.16` or newer. Locks are keyed by owner, so casting stays off while any stands and one resource's
  `unlock` never lifts another's; a resource's locks go when it stops, and a reloaded client gets its
  standing lock back. `castingLock.whileDowned` locks during the near-death kneel and
  `castingLock.whileHeldBy` during the named `player.hold` owners' holds, such as `"hmp-admin"`; both are
  off by default, and `"castingLock": { "enabled": false }` turns the lock off. On an older client nothing
  is held, and the server still refuses casts reported under a lock.
- `hmp-spells` can check a defined spell's cast target on ArcaneMP `1.16` or newer, where the report of a
  cast carries `cast.target`. With `"castTargets": { "enabled": true }` (off by default) a cast aimed at
  an entity the server can't find, in another world or on another map, at a player hidden from the caster,
  or farther than `maxDistance` (80 m) or the spell's own `range` plus `rangeSlack` raises
  `hmp:spells:cast-refused` with its reason instead of `hmp:spells:cast`. A cast reported under a casting
  lock is refused the same way. With `fizzleRefusedCasts` (on by default) the caster of a refused cast
  sees the game's own failed cast, `Spells.fizzle()`, on ArcaneMP `1.16` or newer.
- `hmp-spells` spoken incantations on ArcaneMP `1.16` or newer, off by default (`"speech": { "enabled": true }`):
  each client listens through `Speech.listen` for the incantations of the spells its policy unlocks, and
  sends what it hears to the server. The server drops one past `speech.maxPerSecond` (2) or for a spell the
  caster's policy doesn't unlock, raises `hmp:spells:incantation` for the rest and, with `speech.cast`,
  has the client cast that spell from its active set, unless a casting lock holds the caster. The client's new `castSpell(name)` casts a spell by
  name from the slot holding it. An older client hears nothing.
- `hmp-worldstate` holds the house common-room entrances. `/worldstate commonroom <house> <game|open|closed>`
  holds the Gryffindor portrait, Hufflepuff barrel, Ravenclaw eagle door or Slytherin wall open or closed
  for every player, joiners included, through `World.setCommonRoomEntrance`; `closed` keeps out the house's
  own members and professors too, and `game` hands it back to its own trigger. Holds are stored in the new
  `commonrooms` system with the staff account behind each one, applied again at every start, and handed
  back to the game when `hmp-worldstate` stops. The `commonRooms` export (`available`, `get`, `list`,
  `set`) does the same for other resources. `"commonRooms": { "enabled": false }` turns it off. It needs
  ArcaneMP `1.16` or newer; an older host leaves every entrance to the game and keeps stored holds.
- `hmp-world` can take the game's own prompt off the Room of Requirement's stations. The new
  `policy.sanctuaryStations` (`planter`, `potionStation`, `loom`, each `true` by default) goes to
  `Sanctuary.setNativeStations`: a kind set to `false` offers no F prompt or menu in any room, for every
  player and joiner, so a resource can run its own herbology, brewing or gear upgrades there. While all
  three stay `true` nothing is sent; `policy.set` changes only the kinds it names, and stopping
  `hmp-world` hands the stations back to the game. It needs ArcaneMP `1.16` or newer; an older host keeps
  the game's prompts.
- `hmp-npcs` spawns a mod's enemies. `"moddedEnemies"` in `data/hmp-npcs.json` (default `[]`, at most 128)
  lists their Blueprint class paths, rooted at the mod's folder (`/<Mod>/<Dir>/BP_X.BP_X_C`), bare or as
  `{ "id", "label" }`, and a malformed entry stops the resource at startup. On ArcaneMP `1.16` or newer,
  whose `NPC.create` takes them, they join the catalog after the verified enemies, marked `modded: true`,
  and `spawn` takes the class path as its `enemyId`; any class path not listed is refused as an unknown
  id. `status()` gains `moddedEnemies`. An older host leaves the list out with one warning, so the catalog
  and `spawn` stay as before.
- `hmp-characters` cosmetics on ArcaneMP `1.16` or newer. The `appearance` export gains
  `setCosmetic(player, slot, cosmetic)`, `getCosmetics(player)` and `clearCosmetics(player)`: a gear
  look or 1-4 meshes in a named slot, worn over the character's own look on every client and saved with
  the active character under the `cosmetics` metadata key. The server checks each cosmetic the way the
  host does (slot name, never a gear slot, at most 8 slots, asset paths, offsets, materials and `hides`)
  and refuses the rest. A save that fails takes the cosmetic off again. Saved slots are worn again on each
  load and come off on unload, so a switch never carries one character's cosmetics to the next.
  `"cosmetics": false` in `data/hmp-characters.json` (or `HMP_CHARACTERS_COSMETICS=false`) turns them
  off, and `"cosmeticSlots"` limits the slot names other resources may fill. An older host, or cosmetics
  turned off, wears nothing, and the API resolves `false` and keeps what is saved.
- `hmp-characters` `props` export: `equip(player, path, options)`, `clear(player, key)`, `list(player)` and
  `keyed(player)` hold meshes on a player's body for other resources. Without a key a prop replaces the
  keyless one, as `player.equipProp` always has. On ArcaneMP `1.16` or newer a prop can take a `key`, its
  own socket, offset (with a per-axis scale) and up to 4 materials, so up to 6 props from different
  systems are held together and none takes another's off. The server checks paths, keys, sockets,
  offsets and materials the way the host does, and `equip` returns `false` for a seventh prop instead of
  letting the client drop it. Props held through the API come off when the character unloads.
  `"keyedProps": false` (or `HMP_CHARACTERS_KEYED_PROPS=false`) keeps the keyless prop only; an older host
  gets the keyless prop without materials or a per-axis scale, and keyed calls return `false`.

### Changed

- Set the pack, all thirty resources, all five gamemodes, and internal dependency pins to lockstep version
  `0.13.0`.
- `hmp-loot` runs on ArcaneMP `1.16`, which removed `World.suppressLoot` and `World.lootSuppressed`. The
  moonstones and foragables in `suppressGameLoot` go through `World.setLootPolicy`, as on HogwartsMP `1.11` or
  newer. The host can no longer take the game's chests and coin pouches away, so `hmp-loot` gains a client
  script that refuses them on `worldLootRequest`: they stay in the world, but offer no prompt and the interact
  button does nothing on them. The server names the kinds to each client when its `hmp-loot` client starts,
  and to every connected client once startup is done; the refusals end when the resource stops. On
  HogwartsMP `1.15` or older `World.suppressLoot` still hides them as before. The configuration is unchanged,
  and `status().suppressedGameLoot` counts refused chests and pouches as switched off.
- `hmp-loot` `suppressGameLoot` takes a `coins` family for the game's loose Knut stacks. It is `false` by
  default, so they stay collectable as before; `true` has the client refuse them on `worldLootRequest`
  (ArcaneMP `1.16` or newer). `World.suppressLoot` never covered them, so on HogwartsMP `1.15` or older the
  setting logs a warning and changes nothing. `HmpLootFamilies`, and so `status().suppressedGameLoot`, gain
  `coins`.
- `hmp-blips` sizes player blips with `Blips.setPlayerBlipScale` on ArcaneMP `1.16`, which deprecated
  `setBlipScale`; an older host keeps `setBlipScale`. Markers and their `icon` and `label` are sent as before:
  from `1.16` the game's Overland, castle and Hogsmeade maps show them with their labels. `/blips marker [ttl]
  [label]` takes a label to check how it reads on the map.
- On hosts that supply `accountId`, every player's `hmp-core` session is `verified`, so every player
  passes `hmp-admin`'s `requireVerifiedIdentity` gate and the role groups in `roleRules` take effect for
  them. A staff group set on an account made before then reaches its player again once the account is
  moved to their account ID.
- `hmp-ui` draws with the Arcanum tokens from its own `dist/arcanum/`; its layout and API are unchanged.
  A notification shows its tone with an icon of its own shape and a title in the tone's colour, instead of a
  coloured stripe alone, and a screen reader hears the tone. Warnings use `#e09a52`, which no longer reads as
  the gold accent. Every control has a visible keyboard focus ring, checkboxes are drawn in Arcanum instead of
  the browser's blue box, required fields are marked, and no text is smaller than 12 px (the eyebrow, select
  option descriptions and context metadata were 10-11 px).
- `hmp-ui` input dialogs show why a field is invalid under the field and focus it. They relied on the
  browser's validation bubble, which off-screen CEF does not draw, so a dialog with a missing or out-of-range
  value did nothing when the player pressed submit.
- `hmp-spawn`, `hmp-emotes`, `hmp-inventory`, `hmp-characters` and `hmp-business` draw with the Arcanum
  tokens. Each page links its own `arcanum/tokens.css`, so Cinzel and Spectral now load everywhere (the
  emote menu fetched them from Google Fonts and the business panel from `hmp-ui`). Labels no longer drop
  below 12 px, the gold tones come from one scale, every control shows a focus ring, and animations stop
  when the player asks for reduced motion. Selected rows are marked with a tint instead of a side bar.
- The inventory footer sits in its own bar under the grid, and stack counts no longer cover item names.
- Inventory cards can be selected with the keyboard.

### Fixed

- `hmp-expeditions` puts a stage's ring on the floor the client traces under the stage's point. The
  shape's `ground` drop finds nothing on a floor the client has not streamed in yet, which left the ring
  in the air at the point's height when the next stage was far away; the client now traces again every
  2 seconds until the floor loads. A host without `World.lineTrace` keeps the `ground` drop alone.
- `hmp-inventory` reads an open screen's inventory once per player at a time. Each change to an open
  inventory read it again from the database, three queries each, so a burst of changes ran that many
  reads side by side; changes that land while a read runs now fold into one more read after it.
- `hmp-banking` bounds a credit by the amount it adds. The guard compared the account's balance with the
  safe integer limit minus that same balance, so it ignored the amount: an account holding more than half
  the limit could receive nothing, and one holding less could be credited past it. A compensated transfer
  returning funds to its source used the same guard and now uses the same bound.
- `hmp-core` bounds a malformed Epic Games account ID to 64 characters and escapes control characters
  before logging it, so a client value cannot inject extra lines into the server log.
- `hmp-ui` progress dialogs style their remaining time. The rule targeted `#progress-time` while the element
  carries the `progress-time` class, so it never applied.
- An `hmp-ui` context option whose icon fails to load gives its text the full width. The icon column stayed,
  and the title and description wrapped inside the 48 px column.

- `hmp-core` releases a character whose player disconnects while it is loading. The disconnect ran before
  the session held the character, so it left the character claimed by the ended session, and every later
  `characters.select` or `characters.delete` of it was refused with `HMP_CORE_CHARACTER_IN_USE` until the
  server restarted. `characters.select` now rejects with `HMP_CORE_SESSION_MISSING` instead, and raises no
  `hmp:character:loaded` or `hmp:character:selected` for the ended session. The character stays claimed
  until the load's `hmp:character:loading` handlers return, or for 30 seconds after the disconnect if they
  never do, so a new session never loads it alongside them.
- `hmp-core` runs one `characters.select` at a time in a session. A select of another character while one
  is loading rejects with `HMP_CORE_CHARACTER_LOADING`, and a second select of the same character shares the
  first one's result. Two overlapping selects used to leave the first character claimed after the player
  disconnected.
- `characters.select` checks the claim again after unloading the session's previous character, so with
  `duplicateSession: "allow-group"` two sessions of one account can no longer hold the same character.
- A disconnect while the previous character unloads raises `hmp:character:unloading` and
  `hmp:character:unloaded` once each, not twice.
- With `autoSelectSingleCharacter`, `connect` resolves `null` when the player leaves during the auto-selected
  load, as it does when they leave before the session is ready. When another session still holds the
  character, the new session stays open at character selection and a warning is logged; `connect` used to
  reject, and the server kicked the player.
- `hmp-blips` no longer holds the server tick on busy servers. Every area change, join and leave
  rebuilt every player's view, and each viewer asked hmp-core again about every player in every group:
  one refresh at 60 players made 4,800 group lookups, two MySQL queries each, and ran inside the network
  packet that raised it, where the server counts it as packet time. A refresh now resolves each audience
  once and keeps hmp-core's group answers until a group, character or session change (30 seconds at
  most). A group change, which every character load makes, drops and refreshes only the player it names.
  It sends a client its view only when that view changed, and a marker refresh for one player asks
  the audience about that player alone. The events of the next 200 ms are gathered into one refresh,
  which runs after the handlers that raised them. Selecting or unloading a character, and a session
  starting or ending, now refresh blips too. A marker or player group whose audience cannot be
  resolved, or gives no answer within 5 seconds, shows nobody without stopping the others.

## [0.12.0] - 2026-11-12

### Added

- The `hmp-characters` creator says the game creator's voice sample at every voice pick and pitch step, as
  the game's own creator does, on ArcaneMP clients whose Creator API offers `previewVoice` (the
  `voicePreview` capability). Each sample cuts the one before it off. Older clients set the voice silently,
  as before.

### Changed

- Set the pack, all thirty resources, both gamemodes, and internal dependency pins to lockstep version
  `0.12.0`.

## [0.11.1] - 2026-11-08

### Changed

- Set the pack, all thirty resources, both gamemodes, and internal dependency pins to lockstep version
  `0.11.1`.

### Fixed

- `hmp-characters` reads the looks ArcaneMP `1.12` publishes, whose `format` is `"arcanemp-look"`. It
  took only `"hogwartsmp-look"`, so on a `1.12` host every look was dropped and characters lost their
  appearance. Looks saved under `"hogwartsmp-look"` still load, and the shared `HogwartsMpLook` type
  allows both.

## [0.11.0] - 2026-11-04

### Added

- The shared PvP typings take `curses: "crosshair"`, which `Pvp.configure` accepts on HogwartsMP `1.11`
  or newer: Avada Kedavra, Crucio and Imperio, which the game casts only at a locked target, also hit a
  hostile player fought in skill-shot aim while the crosshair is on them and no lock is held.
- `hmp-npcs` `spawn` takes a `yaw`, the heading in degrees an NPC faces as it appears (-360 to 360; 0
  faces +X, 90 faces +Y), so a guard can spawn facing the gate it watches. It defaults to 0, as before.
  It needs HogwartsMP `1.11` or newer for `NPC.create`'s options form; an older host ignores it.
- `hmp-npcs` `movement.follow` walks an NPC the resource spawned after a player, beast, NPC or Character
  until `stop` or a new command, resting inside `distanceCm` (default 200) and put beside the target
  past `teleportBeyond` metres behind it (default 60). `movement.get` names the followed entity in
  `state.targetId` (0 otherwise), and `hmp:npcs:moveEnded` forwards `"targetGone"` when the target
  leaves. Like the other movement calls it is false for an NPC another resource spawned. It needs
  HogwartsMP `1.11` or newer for `npc.follow`; on an older host it is false.
- `hmp-interact` characters take a `look`, `clip`, `wand` and `prop`: the body wears a saved look
  (`player.getLook()`) instead of its id's own, loops an idle clip every client plays in step, and
  holds a wand (`true`, or a `DT_CustomWandStyle` row) or a mesh in a hand socket. Each is off unless
  set, and a clip or wand the body cannot take (`Character.canPlayClip`, `canHoldWand`), a malformed
  path, or a prop in the wand's own socket makes `register` throw. It needs HogwartsMP `1.11` or newer
  for `Character.create`'s `look` and `playClip`, `setWand` and `equipProp`; an older host ignores them.
- `hmp-characters`' creator offers the Witch/Wizard pick and a free hair colour. The Finalise page's
  Dormitory choice is saved in the new character's look, so the game's dormitory staircases follow it
  each time that character loads, and an imported look brings its own. Under Hair Colour a colour picker
  or a typed `#rrggbb` replaces the preset; the look saves it, and choosing a preset again clears it.
  The shared typings declare `pronoun` on looks and creator snapshots and both creator capabilities. It
  needs HogwartsMP `1.11` or newer for the creator's `pronoun` and `hairColourHex`; an older host
  ignores it, and the creator shows neither and no longer asks for a dormitory it could not keep.
- `hmp-characters`' creator offers a free facial hair colour. Under Facial Hair Colour, Details opens
  the same colour picker as the hair's, and a picked or typed `#rrggbb` replaces the slider's colour;
  the look saves it, and moving the slider again clears it. The hair and facial hair pickers both stay
  behind their closed Details toggle, which names the custom colour worn. It works on any host that offers
  facial hair, HogwartsMP `1.10` included.
- `hmp-houses` `commonRoomGroups` and the `commonRooms` export let a character enter other houses' common
  rooms besides their own, for staff or guests: the entrance opens for them as for a member of that house,
  while their house and robes stay as they are. `commonRooms.grant`, `revoke`, `list` and `clear` keep a
  character's grants in its `hmp-core` metadata, and members of a listed group get every common room.
  Access is applied whenever the character loads or one of those groups changes, and taken back when the
  character unloads or `hmp-houses` stops. `commonRoomGroups` is empty by default, so nobody enters
  another house's common room. It needs HogwartsMP `1.11` or newer for `player.commonRooms`; an older host
  ignores it.
- `hmp-houses` `greatHallBanners` hangs one house's banners at the head of the Great Hall for every
  player: a house, `"none"` to take them down, or `"leader"` for the House Cup leader's, hung again
  whenever points change and left as they are on a tie. It defaults to `"game"`, leaving the banners to
  the game, and stopping `hmp-houses` hands them back. It needs HogwartsMP `1.11` or newer for
  `World.setGreatHallBanners`; an older host ignores it.
- `hmp-doors` `pickable` on a `lock` rule naming doors lets players open those doors the game's own way,
  with the Alohomora cast and lockpicking minigame or a key. The server holds the doors locked for every
  player, and when one is refused a player the rule lets pick (`true` for anyone, or `{ groups }` as in
  `match`) gets the press back; once picked, the door stays unlocked for everyone until `hmp-doors`
  restarts. A lock rule without it still locks each door in each player's own game, which nobody can pick.
  It needs HogwartsMP `1.11` or newer for `Doors.allowUnlock`; an older host ignores it, and the rule stays
  a plain lock.
- `hmp-spells` `hmp:spells:stopped` reports a toggle spell going off, Lumos's light or Disillusionment's
  charm (or a server-defined spell built on either), by a recast or anything else, with the fields of its
  `hmp:spells:cast` less `cast`. The client relays every stop, a defined spell's by its id; it is advisory
  and shares `maxCastReportsPerSecond` with casts. It needs HogwartsMP `1.11` or newer for `spellStopped`;
  an older host reports no stops.
- `hmp-spells` client `cooldowns(loadout?)` lines up with `loadout().slots`: each slot's spell while it
  cools down, with its remaining and total seconds and whether the game holds it, or `null`. `cast` now
  refuses a slot whose spell is cooling down instead of accepting a press the game ignores. It needs
  HogwartsMP `1.11` or newer for `Spells.cooldowns`; on an older host `cooldowns()` returns `null` and
  `cast` works as before.
- `hmp-world` `policy.population` thins and filters the game's own crowd on every client: `density`
  (`0` to `1`) is the share of the crowd each client lets out through `World.setPopulationDensity`, and
  `exclusions` (`names` and `types`) keeps scheduled NPCs, such as the game's vendors, out of the world
  through `World.setPopulationExclusions`. It reaches clients as `policy.jump` does, and the client
  `policy.current()` and `status()` carry it. It defaults to the game's own crowd (density `1`, nothing
  excluded), which `hmp-world` leaves alone so a resource that sets its own keeps it; otherwise stopping
  `hmp-world` hands the game's own back. It needs HogwartsMP `1.11` or newer for
  `World.setPopulationDensity`; an older host ignores it.
- `hmp-audio` `dialogue` mutes the game's own spoken lines on every client by who says them (`player`,
  `players`, `npcs`, `characters`, `world`, `floo`): each `true`, `"nonverbal"` (only the grunts,
  breaths, laughs and gasps) or `false`, through `Audio.setDialoguePolicy`. It is applied at start, and
  stopping `hmp-audio` hands each speaker it named back to what the host had. Other resources hold
  speakers through the new `dialogue` export (`set`, `release`, `current`), dropped when they stop. It
  defaults to `{}`, so every line plays. It needs HogwartsMP `1.11` or newer for
  `Audio.setDialoguePolicy`; an older host ignores it.
- `hmp-loot` `gameLoot` picks who spawns the game's own Overland moonstone deposits and foragables.
  `"server"` makes each of the game's spots one copy for everyone instead of every player's own: the
  first taker empties it until it restocks, and the take goes into their inventory, where `hmp-inventory`
  saves it like any other game item. `lootSpots` sets the spots' mode, respawn time and yield, for every
  kind or per family or kind, and each take raises `hmp:loot:spotTaken`. A family `gameLoot` names wins
  over `suppressGameLoot`, one it leaves out follows it, and `"native"`, the default, leaves the family
  alone, as before. Stopping `hmp-loot` puts back what it found for each family it changed, so it no
  longer switches back on game loot another resource had switched off. It needs HogwartsMP `1.11` or
  newer for `World.setLootPolicy` and `LootSpots`; an older host ignores them, and a `"server"` family
  follows `suppressGameLoot`.
- `hmp-inventory` `gearCapacity` sets how many clothing and gear pieces every player can hold, from 1 to
  200, instead of the game's own 20 plus the Merlin trial upgrades. It reaches each player ahead of every
  character load's restore, so their saved gear and starting gear are held to it, and gear already past
  a lower capacity is kept. It defaults to `null`, which leaves the game's limit, as before. The `native`
  export's `setGearCapacity(player, slots)` changes one player's for the connection, until a configured
  `gearCapacity` comes back with their next character load. It needs HogwartsMP `1.11` or newer for
  `player.inventory.gearCapacity`; an older host ignores it.
- `hmp-progression` `flooFlames` keeps the Floo flames each character lights. A flame a player finds is
  saved for their selected character and lit again whenever that character loads, and choosing another
  character in the same connection dims the earlier one's flames, so they never cross characters. The
  `flooFlames` export lists and sets a character's flames. It defaults to `true`. It needs HogwartsMP
  `1.11` or newer for `player.setFastTravelUnlocked`; an older host ignores it.
- `hmp-progression` `fieldGuide` keeps each character's Field Guide: its collections (pages, traits,
  beasts and the rest), challenge progress and the world state that keeps a collected page collected.
  When a character loads, the client restores its saved snapshot and then sends changes back, which the
  server checks (shape, and 512 KiB at most) and stores for the selected character only. A character
  with nothing saved keeps what the game holds if it is the connection's first and starts clean
  otherwise, so progress never passes between characters. Revelio pages and map icons show a restore
  after the next map load. It defaults to `true`. It needs HogwartsMP `1.11` or newer for `FieldGuide`;
  an older host ignores it.
- `hmp-blips` `nativeIcons` hides the game's own map icons (shops, Floo Flames, chests, quests...) on
  every player's map and minimap, by category such as `"fasttravel"` or by icon id (`hide`), and gives
  chosen icons a new tooltip title and description (`labels`). Each client applies it when it joins as
  `hmp-blips`'s own rules, which go when `hmp-blips` stops; script markers are never touched. It defaults
  to nothing hidden or retitled. It needs HogwartsMP `1.11` or newer for `MapIcons`; an older host
  ignores it.
- `hmp-core` join tickets: the `tickets` export lets a resource register a redeemer that checks the
  `ticket` of the `hogwartsmp://` link a player joined with, such as one a website's Join button issued,
  before the player takes a slot, and `tickets.get(player)` returns what it accepted. A ticket the same
  join presents twice (a mod-sync restart, Try again) is accepted again for `tickets.repeatSeconds`.
  `tickets.required: true` turns away a join no redeemer accepted with `tickets.rejectMessage`; it
  defaults to `false`, so joins from the server list still work. It needs HogwartsMP `1.11` or newer for
  link tickets in `playerConnecting`; an older host ignores it.
- `hmp-duels` `dodge: false` keeps both duelists from dodging for the duel: from the countdown on, the
  dodge button does nothing (the roll, the combat dodge and the Swift dash). Each client holds it as
  `hmp-duels`'s own, and however the duel ends (a knock-out, a forfeit, a death, a disconnect or
  `hmp-duels` stopping) both can dodge again. It defaults to `true`, so duelists dodge as before. It
  needs HogwartsMP `1.11` or newer for `LocalPlayer.setDodgeEnabled`; an older host ignores it.
- `hmp-emotes` offers the game's own player activities, emotes with a companion the game animates: a
  kite, fireworks, a rain cloud, the Golden Snitch, the One Man Band, a Howler, a living book and a deck
  of cards, which every player sees. Players start one with `/e <activity> [variant]` (`/e kite
  ravenclaw`) or from the emote menu's new Activities tab, and end it with `/e stop` or the tab's Finish;
  the `activities` export does the same for other resources. These are not `hmp-activities` lobbies. The
  `activities` config lists the ones offered, all eight by default. It needs HogwartsMP `1.11` or newer
  for `player.startActivity` and `LocalPlayer.startActivity`; an older host ignores it.

### Changed

- Set the pack, all thirty resources, both gamemodes, and internal dependency pins to lockstep version
  `0.11.0`.
- Set the supported HogwartsMP scripting-host baseline to `1.11` or newer. Most features added in this
  release need it; each entry says what an older host does instead.

### Fixed

- `hmp-inventory` keeps each gear item's roll (`stats`: level, Offense, Defense, Cooldown, Loom
  upgrades and traits) when it saves and restores native rows, so gear the client has to recreate after
  a reconnect no longer comes back blank. It needs a HogwartsMP host that reports the roll (`1.10` or
  newer); an older host leaves it out, as before. A roll the host would refuse is dropped on its own
  instead of failing the whole restore.

### Removed

- The `stolen` and `keepOnReset` native item options are gone from the shared inventory typings and
  `hmp-inventory`'s `HmpNativeItemOptions` and `HmpNativeInventoryRow`, and `hmp-characters` no longer
  copies them from `startingGear`. The host never reported or applied either flag.

## [0.10.0] - 2026-10-24

### Added

- `hmp-world` `policy.playerCollision` makes players block each other's movement on every client
  through `World.setPlayerCollision`, from the JSON baseline or `policy.set`. Nobody can push anyone,
  and NPCs, spells and the world are unaffected. It defaults to `false`, so players still walk through
  each other. It needs HogwartsMP `1.10` or newer for `World.setPlayerCollision`; an older host
  ignores it.
- `hmp-world` `policy.fastTravel: false` stops players fast travelling from their own map through
  `player.setFastTravelEnabled`: their game dims every Floo flame and refuses a pick, while story travel
  and `player.fastTravel` still go. It reaches each player on connect and everyone online when
  `policy.set` changes it, and stopping `hmp-world` gives it back. It defaults to `true`, as before. A
  resource that refuses only some trips handles the host's `playerFastTravelRequest` and returns
  `false`, now in the shared typings. It needs HogwartsMP `1.10` or newer for
  `player.setFastTravelEnabled`; an older host ignores it.
- `hmp-world` `policy.keepHealthOnTravel: true` carries each player's health over a map load, such as
  entering or leaving a dungeon, through `player.setKeepHealthOnTravel`, instead of the full health a
  fresh body starts with. A respawn after a death still starts full. It reaches players as
  `policy.fastTravel` does, and stopping `hmp-world` switches it off. It defaults to `false`, as before.
  It needs HogwartsMP `1.10` or newer for `player.setKeepHealthOnTravel`; an older host ignores it.
- `hmp-world` `policy.jump` and `policy.sprint` set to `false` keep every player from jumping or
  sprinting through `LocalPlayer.setJumpEnabled` and `setSprintEnabled`: the button does nothing, and a
  running sprint stops. Each client takes them as `hmp-world`'s own hold, so holds other resources take
  for themselves are left alone, and the host drops it when `hmp-world` stops. Both default to `true`,
  as before. The client `policy.current()` and `status()` carry them too. They need HogwartsMP `1.10` or
  newer for `LocalPlayer.setJumpEnabled` and `setSprintEnabled`; an older host ignores them.
- `hmp-duels` `cosmeticGear` (default `false`) makes both duelists' worn gear cosmetic for the duel:
  from the countdown on, its Offense, Defense and Cooldown and its traits count for nothing, as if
  neither wore any. However the duel ends (a knock-out, a forfeit, a death, a disconnect or `hmp-duels`
  stopping), each player gets back the gear rules they had before it. It needs HogwartsMP `1.10` or newer
  for `player.setGearStatMultiplier` and `player.setGearTraits`; an older host ignores the option and
  worn gear counts as usual.
- `hmp-spawn` can use the host's spawn points, both off by default. `worldSpawn` names a configured
  `Overland` location that every connect load stands players on (`World.setSpawn`), instead of the
  house dormitory, and that a respawn without a position falls back to; stopping `hmp-spawn` puts back
  the spawn point it found. `respawnAtSpawn: true` makes each character's landing their spawn point
  (`player.setSpawn`), so a respawn without a position, such as the automatic one after a death, stands
  them there instead of in the dormitory; choosing another character clears it. A character is chosen
  only after the connect load, so the selector, last location and teleport still bring them to their
  destination. It needs HogwartsMP `1.10` or newer for `World.setSpawn` and `player.setSpawn`; on an
  older host players load into the dormitory and respawn as before, and `worldSpawn` logs a warning.
- `hmp-admin` Revive player stands a dead player up where they lie, at full health and with no
  reload, through the game's own get-up. The player menu offers it only while the target is dead, to
  staff with `admin.freeze`, and the attempt is audited. A death the server respawns on its own already
  has that respawn on its way, so Revive stands up a death held with server.json
  `"mod": { "autoRespawn": false }` or `player.setAutoRespawn(false)`. It needs HogwartsMP `1.10` or
  newer for `player.revive`; on an older host the action reports that the host cannot revive.
- `hmp-admin` Send to a map loads another map on a player's client, or on the admin's own: Overland,
  the intro's Gringotts lobby, vault and cliffside, or any map by package path, a mod's included, at
  its own start or a PlayerStart tag. It is granted with `admin.teleport` and audited. The menu waits
  until the player is playable there, then reports the area they arrived in or why they did not, such
  as a map their client does not have installed. It needs HogwartsMP `1.10` or newer for
  `player.travelToMap`, and `player.travelToPlace` for the intro places; on an older host the action
  reports that the host cannot travel.
- `hmp-admin` Walk to you and Follow you walk a player to the admin, or after them, with the game's own
  walk and their controls locked until it ends; Stop walking ends it where they are. They are granted
  with `admin.teleport`, need both players in the same world and area, and are audited. When a walk
  ends on its own, the admin who started it is told why, such as arrived, stuck on the way or
  interrupted. Stopping `hmp-admin` ends its walks. It needs HogwartsMP `1.10` or newer for
  `player.moveTo`, `player.follow` and `player.stopMoving`; on an older host each action reports that the
  host cannot walk players.
- `hmp-admin` Turn off collision takes one player out of player collision, so they pass through other
  players and other players through them; Turn on collision puts them back. It is granted with
  `admin.freeze` and audited, and only matters while the world's player collision
  (`hmp-world` `policy.playerCollision`) is on. The change is server-owned and lasts until it is turned back or
  the player disconnects. It needs HogwartsMP `1.10` or newer for `player.setCollidable` and
  `player.isCollidable`; on an older host the player menu does not offer it.
- New `hmp-express` resource: the Hogwarts Express run from the server through `World.hogwartsExpress`,
  so every player, late joiners included, sees the same train at the same spot. A host with it turns the
  game's own timetable off on every client; `hmp-express` puts one back from `data/hmp-express.json`:
  departures in in-game time on chosen weekdays, stops with real-second dwell times, and the cruise,
  pulling-away and braking speeds. The defaults are the game's own timetable, driven straight through.
  Other resources read and drive the train through the `train` export, and `enabled: false` leaves it to
  another script. It needs HogwartsMP `1.10` or newer for `World.hogwartsExpress`; on an older host it
  reports `degraded` and runs nothing, and clients keep the game's own timetable.
- `hmp-blips` knows each player's own map waypoint. Clients report it as it is placed, moved or lifted;
  `waypoints.get(player)` reads it, `hmp:blips:waypoint` announces each change and `/blips waypoint`
  replies with the caller's. `waypoints.share` shows a player's waypoint to an audience as a marker that
  follows it, never to the sharer, until unshared, its resource stops or the sharer leaves; nothing is
  shared unless a resource asks. It needs HogwartsMP `1.10` or newer for `Blips.waypoint`; on an older
  host no waypoint is reported and a share shows nothing.
- `hmp-doors` rules can hold a padlocked door's Alohomora lock level. A `deny` or `lock` rule naming
  doors takes `lockLevel` (`1` to `3`), which the server holds for every player, so the padlock's callout
  shows it and only a player whose Alohomora reaches it can cast on the door. Being the same for
  everyone, a rule carrying it cannot have `match`. `/doors list` prints each padlocked door's level. It
  needs HogwartsMP `1.10` or newer for `Doors.set` `lockLevel`; on an older host every padlock keeps the
  level it shipped with.
- `hmp-doors` `shareUnlocks` decides whether a lock a player opens by key or Alohomora opens for everyone.
  A host that shares unlocks holds the door unlocked for every player, beating each player's policy, so
  one player able to pick a door a `deny` or `lock` rule keeps shut would open it for the whole server.
  It is `false` by default, keeping each unlock in the opener's game as on every older host, and the host's
  own setting is put back when the resource stops. It needs HogwartsMP `1.10` or newer for
  `Doors.setShareUnlocks`; an older host keeps every unlock private.
- `hmp-doors` manages gates: portcullises, the Astronomy rune gate, goblin camp gates and crawl grates,
  which no door rule reaches. A `gates` rule target takes the same `allow`, `deny` and `lock` and the
  same priorities, with `open: true` to open a gate rather than only unlock it and `kind` to narrow a
  `"*"` rule. `heldGates` holds gates the same for every player while the resource runs,
  `gateSchedule: "freeze"` takes portcullises off each client's own clock, and `/doors gates`, `gate`,
  `gateset` and `gatesheld` list, drive and hold gates. The defaults leave every gate as the game has
  it. Gate rules and held gates need HogwartsMP `1.10` or newer, for the client and the server `Gates`;
  an older host leaves every gate to the game.
- `hmp-spells` server-defined spells. `definitions` in `data/hmp-spells.json`, or
  `definitions.register` from a gameplay resource, adds a spell that runs an existing player spell's
  class with its own name, lock, spell-bar slot and numbers, on every client. Rules, grants, revokes,
  `"*"`, the admin spell picker and loadouts take it by id, it locks as `Spell_<id>` and starts locked,
  and a revoke takes it from the quick bar like a game spell. A runtime definition goes away when its
  resource stops, and its lock stays re-locked for the clients that keep it until they reconnect.
  Spells other resources define through the host join the catalog too. It needs HogwartsMP `1.10` or
  newer for `Spells.define`; an older host skips configured definitions with a warning, and
  `register` throws.
- `hmp-spells` reports a server-defined spell's cast from the host's `playerSpellCast`, with the aim's
  yaw and the wand tip in a new `cast` field of `hmp:spells:cast`, named by the spell's id. The
  client relay of the same cast is dropped, so it is reported once; the game's own spells are still
  relayed by the client. Both sources stay `advisory: true`, since the host's event is the caster's
  client's word too. It needs HogwartsMP `1.10` or newer for `playerSpellCast`; an older host reports
  every cast through the client relay as before.
- `hmp-spells` spell lessons. `lessons` in `data/hmp-spells.json` pairs a spell, a game spell or a
  defined one, with the game's own spell lesson, which the client defines with
  `SpellLearning.define`. `lessons.offer`, or `/spells teach`, runs it on a player's screen, and
  completing it grants the spell to the character it was offered to; `hmp:spells:lesson` reports how
  it ended. Only the client sees a lesson completed, so a modified client can skip one, but it never
  learns a spell it wasn't offered. It needs HogwartsMP `1.10` or newer for `SpellLearning.define`; on an
  older host an offered lesson fails as `unsupported` and grants nothing.
- `hmp-interact` interactions can seat the player. A registration's `seat` (a floor-level sit point,
  a facing, a held seated clip and an optional exit) sits the player there once the interaction
  succeeds, one player per seat, through `LocalPlayer.anchor`, which holds them inside the furniture
  where a teleport would shove them clear. F stands them up; so does the interaction going away or the
  player leaving its world or area, and the host's own releases (death, a kneel, mounting, a server hold
  or teleport, a fast travel, a map load) free the seat. It needs HogwartsMP `1.10` or newer for
  `LocalPlayer.anchor`; on an older host the interaction runs and the player stays standing.
- `hmp-interact` world objects take the host's `streamRange`, `drawDistance`, `animation`, `material`
  and `startFx`. `streamRange` and a non-zero `drawDistance` are raised to at least the interaction's
  `radius`, so a player always has the prop before its prompt can show. `motion`, `ttl`, `endFx` and
  `shrinkOut` are refused: a moving prop leaves its fixed zone, and a timed one is gone while its
  interaction still stands. `streamRange` and `drawDistance` need HogwartsMP 1.9.2 or newer, and the
  look options a host whose `WorldObject.create` takes them; an older host ignores them.
- `hmp-interact` can outline its zones for closed testing. `/interact outlines` rings every interaction
  zone around the caller, on their screen only: amber at the activation radius, where F works, and blue
  at the prompt distance where that is nearer. The command is opt-in through a new
  `data/hmp-interact.json` (`enableCommands`, off unless configured; the example turns it on), and a
  client receives the radius only while its outlines are on. It needs HogwartsMP `1.10` or newer for
  `Shapes`; an older host draws nothing and shows a notice.
- `hmp-npcs` walks the NPCs a resource spawned. The new `movement` export (`along`, `to`, `stop`,
  `pause`, `resume`, `setIdle` and `get`) drives the host's NPC paths, with waits, gaits, loops and the
  idle after a path, for the owning resource only, and validates them before the host sees them.
  `hmp:npcs:waypoint` and `hmp:npcs:moveEnded` forward the host's `npcWaypoint` and `npcMoveEnded` for
  managed NPCs, with the NPC's snapshot and so its owning `resource`. It needs HogwartsMP `1.10` or newer
  for `NPC.moveAlong`; on an older host every call is false and `get` is null.
- `hmp-npcs` `setVirtualWorld(id, resource, world, map?)` moves an NPC the resource spawned into a
  virtual world within a map, where it meets the players in that world of that map, so one world of a
  dungeon is one instance of it. It is false for an NPC another resource spawned. It needs HogwartsMP
  `1.10` or newer, whose `setVirtualWorld` takes a map; an older host ignores `map`, so outside Overland
  the NPC never reaches the players in that world.
- `hmp-characters`' creator offers facial hair. The Hairstyles tab gains Facial Hair (none, or one of
  the Beard-slot pieces) and Facial Hair Colour (the piece's own, match the hair, or a shade). Both are
  hidden on a client whose creator schema does not offer them. The shared typings declare `facialHair`
  and `facialHairColor` on looks and creator snapshots.

### Changed

- Set the pack, all thirty resources, both gamemodes, and internal dependency pins to lockstep version
  `0.10.0`.
- Set the supported HogwartsMP scripting-host baseline to `1.10` or newer. Most features added in this
  release need it; each entry says what an older host does instead.
- `hmp-admin` holds staff groups to a hierarchy. `admin.groups` let an administrator set any grade in
  any group, so a grade-2 admin could raise their own admin grade, or an ally's, and gain every
  capability above it. In a staff group, any group named in `roleRules` or the new `protectedGroups`,
  an administrator now changes only players ranked below them, only to a grade below their own, and
  never their own account. Other groups, such as houses, stay open to anyone with `admin.groups`. List
  any other group that gates staff tools, such as an `adminGroups` entry keyed `staff`, in
  `protectedGroups`. A session unlocked with the bootstrap secret is exempt, so use it to appoint the
  highest grade.
- `hmp-world`'s README no longer says mission enemies always come from the game. HogwartsMP `1.10`
  and newer keep every native spawner shut under both `encounters` policies, quest ones
  included, and refuses a level script that turns one back on, so no client spawns an enemy of its own:
  quest fights, a dungeon's scripted waves and the beast-cage rescue's poachers never spawn, and a quest
  whose objective waits on defeating them stalls at that step. HogwartsMP `1.9` through `1.9.2` leaves
  them to the game, which spawns them on one client alone. `"server"` still covers only the Overland's
  camps and roaming world events.

### Fixed

- `hmp-admin` no-clip no longer kills an admin when they leave it. The game skips a landing's fall
  damage only after a teleport of more than 1 m, so it counted a no-clip flight of shorter steps as a
  fall, and the landing read about the height gained since no-clip began plus the real drop. Past 16 m
  that killed the admin through the invulnerable flag that guards the landing: leaving no-clip on a
  roof 20 m above where it began, or 10 m up in the air, was fatal. Leaving no-clip now calls
  `LocalPlayer.resetFall`, so the landing costs no health. It needs HogwartsMP `1.10` or newer for
  `LocalPlayer.resetFall`; on an older host the landing is unchanged.
- `hmp-npcs` `destroy` removes the NPC from the registry when its id arrives as a numeric string. It
  looked the entry up by the normalized id but deleted it by the raw one, so the destroyed NPC stayed
  counted against the resource's limit and was destroyed again by `clear` and on stop.
- `hmp-quidditch` pitch objects stay visible across the whole pitch. The game gave a WorldObject mesh
  the smallest cull distance in its world table, so the quaffle and banners vanished past about 20 m.
  Every pitch object (banners, hoops, bludgers, quaffle and snitch) is now created with
  `drawDistance: pitch.propDrawDistance` (default 0, never cull). It needs HogwartsMP `1.10` or newer for
  WorldObject `drawDistance`; an older host ignores it and keeps the limit.
- `hmp-duels` no longer leaves its loser kneeling on a server whose PvP rules hold kneels
  (`kneelSeconds: 0`, down until `player.endKneel`). A duel ends in a kneel defeat whatever the
  server's own rules say, so on such a server the loser never stood up. The duel now stands them up
  with `player.endKneel` 4 s after the knock-out, the rules' default kneel, or at once if `hmp-duels`
  stops first. It needs HogwartsMP `1.10` or newer for `kneelSeconds` and `player.endKneel`; on an older
  host a kneel always ends by itself and nothing changes.

## [0.9.1] - 2026-10-16

### Changed

- Set the pack, all twenty-nine resources, both gamemodes, and internal dependency pins to lockstep
  version `0.9.1`.

### Fixed

- `hmp-inventory` keeps gear changed in the game's own menus across a reconnect. HogwartsMP 1.9
  adopts what a player wears, the look picked in the Equipment menu, the hood and a per-item identify
  without raising `playerInventoryUpdated`, so none of it was saved. Each changed native report now
  saves the authoritative rows too. The autosave timer is no longer unreferenced, which had kept it
  from ever firing. A character whose saved inventory failed to load is never saved over with the rows
  still live.
- `hmp-spawn` matches a saved last location on `areaId` alone. Its saved `regionId`, a sub-area that
  changes as a character walks, no longer hides it: a character saved in the Entrance Hall rejoining
  in the castle grounds is offered Last Location again, and with `showSelector: false` it spawns there
  instead of failing with `HMP_SPAWN_LOCATION_MISSING` and never spawning. Configured destinations
  that set a `regionId` still match it. Without a selector, a saved location from another area now
  falls back to `defaultLocation`, and when neither fits, or the automatic spawn fails, the selector
  opens. A teleport the host rejects now clears the spawn fade, so that selector no longer opens
  over a dark screen, and a manual selection reports the rejection once instead of twice. The autosave
  and teleport timeout timers are no longer unreferenced, which had kept them from ever firing.
- Server timers in `hmp-jobs`, `hmp-activities`, `hmp-ui`, `hmp-blips`, `hmp-webhooks` and `hmp-admin`
  fire again. Each server resource runs its own event loop, where an unreferenced timer never fires, so
  `hmp-jobs` payroll never paid anyone and the `hmp-activities` expiry sweep never expired invitations
  or forming lobbies. `hmp-ui` dialogs, context menus and progress bars never timed out, staying pending
  until the player answered or left. One that times out now also closes on the player's screen instead
  of holding up the dialogs queued behind it. `hmp-blips` markers outlived their `ttl`, and an `hmp-admin`
  teleport that never arrived never timed out. `hmp-webhooks` delivered a destination's first message
  and then only queued the rest, because its cooldown (`minIntervalMs`) and retry backoff never ended.
  Stopping `hmp-webhooks` now also ends a pending cooldown or backoff.
- `hmp-admin` Freeze player works. It asked the host for a `rigid` hold, which only attaches a player
  to another entity and is refused without one, so every freeze failed. Freeze is now a plain fixed-point
  hold, which pins the player for everyone else, and it also stops their own input so they cannot walk
  off it on their screen. Release, a hold the host ends and stopping the resource restore that input.
  Stopping `hmp-admin` also releases its holds.

## [0.9.0] - 2026-10-14

### Added

- Gamemodes: complete games built on Foundations get their own home, `gamemodes/resources/`. They
  release with the pack, on its version, as a separate optional archive, `hmp-gamemodes-v<version>.zip`.
  A gamemode may depend on the core pack; the core pack never depends on a gamemode, and the release
  check enforces it. See `gamemodes/README.md`.
- `hmp-quidditch`, the first gamemode, brings HogwartsMP's Quidditch into Foundations. The pitch is
  server WorldObjects: a physics Quaffle simulated by the nearest client, a Snitch Blueprint flown by
  one client and steered by the server, race-ring hoops and server-moved bludgers. Sessions use
  activities, character metadata, houses, native inventory, UI and input, interactions, audio, blips
  and world policy. Match control is configurable, from an `hmp-core` group to anyone, and opens to
  everyone while no qualifying player is online. The manager's tuning screens are live `hmp-ui`
  sliders. A called match reaches eligible players as a small unfocused card they can ignore; a key
  opens the picker.
- `hmp-gauntlet`, a second gamemode: cooperative wave survival against randomized, escalating waves of native
  enemies. A run is an `hmp-activities` lobby, enemies come from the `hmp-npcs` catalog, ranked records
  are kept per preset and party size in `hmp-worldstate`, and personal bests in `hmp-core` character
  metadata. An optional `hmp-interact` altar opens the configuration screen. Every finished run raises
  `hmp-gauntlet:complete` for other resources.
- The shared typings declare the Framework's server `Chat` builtin.
- `hmp-ui` input dialogs gain `range` fields: a slider with a live value readout, bounded by `min` and
  `max`, with an optional `step` (now also honoured by `number` fields) and `unit`.
- `hmp-ui` `input()` takes an optional `{ onChange }` handler. While the dialog is open, `number`,
  `range`, `checkbox` and `select` edits reach it as they happen, each validated against its field on
  the server, so tuning screens can apply values live and restore them on cancel.
- `hmp-houses` ships a minimal client entry, like `hmp-mysql`'s, so client-bearing resources can
  depend on it in the shared resource dependency graph.
- `hmp-admin` no-clip gains a slow modifier for precise positioning: holding `noclip.movement.slow`
  (Alt by default) multiplies speed by `noclip.slow` (`0.25` by default). Slow wins over the Shift
  boost when both are held.
- `hmp-admin` no-clip can hide the administrator's body from their own screen while flying, keeping
  the falling animation out of view. Set `noclip.hideLocal` to `true`; it is off by default and
  needs HogwartsMP `1.9` (`LocalPlayer.setVisibility`). Visibility is restored whenever no-clip ends.
- `hmp-admin` exports `noclip.isActive(player | playerId)`, so other resources can tell whether an
  administrator is no-clipping without duplicating the state.
- `hmp-loot` `suppressGameLoot` gains `pouches`, switching off the game's coin pouches ("Search Pouch").
  It needs HogwartsMP `1.9` or newer; an older host ignores it.
- New `hmp-beasts` resource: each `hmp-core` character's beast bag is kept in `hmp_beast_bags`, put back
  into the player's game when the character loads and emptied when it unloads, so catches survive
  reconnects and never follow a player onto another character. A beast released from the Field Guide
  comes back where the player stood (`release.respawn`, optionally catchable again with
  `release.capturable`). `/beasts` opens an `hmp-ui` list of the player's beasts to free (in front of
  them) or rename. Other resources read and change bags through the `bag` export, open the list through
  `menu`, and hear `hmp:beasts:captured` and `hmp:beasts:released`. Requires HogwartsMP `1.9` or newer
  for server beast capture.

### Changed

- Set the pack, all twenty-nine resources, both gamemodes, and internal dependency pins to lockstep
  version `0.9.0`.
- Set the supported HogwartsMP scripting-host baseline to `1.9` or newer. `hmp-duels`, `hmp-pvp` and
  `hmp-world` need its server-owned PvP relations (`Pvp.setPair`, `Pvp.configure`, `pvpDefeat`) and
  server-side `World.setEncounterPolicy`; an older host cannot start `hmp-pvp` or `hmp-world`.
- The shared typings' `Pvp` matches the current host: `configure`, `getRules`, `setPair`, `relation` and
  `showMeter`, with the hit's `minHp`, `dotSeconds` and `defeat`. The removed client builtins
  (`setTargetable`, `setTeam`, `resetTeam`, `kneel`, `startDuelContext`, `endDuelContext`, `setRegen`) and
  `setDamage`/`setDuration` are gone, so a resource still calling them no longer typechecks. They also
  declare `Player.setHealthRecovery` and the `pvpDefeat` and `pvpRulesChanged` events.
- `hmp-pvp` lethal mode is now the host's PvP rules: on sets `who: "everyone"`, off sets `who: "none"`,
  and the mode follows `pvpRulesChanged`. The host resolves relations for every client, so the client
  targeting sync, `/pvp sync`, the `joinSyncDelayMs` setting and the client `mode.restore()` are gone.
  Stopping `hmp-pvp` while lethal ends lethal mode.
- `hmp-pvp` `defaultDecision` now defaults to `"allow"`. The host drops hits between players who are not
  hostile before any policy runs, so an undecided hit follows the host's own relations: a fresh server
  stays consent-only under `who: "none"`, and a team, flag or pair set up elsewhere deals damage instead
  of being vetoed. Set `"deny"` to keep registered rules as the only way a hit lands.
- `hmp-world`'s policy replaces `nativeEncounters` with `encounters`: `"suppressed"` (the default) or
  `"server"`, where the server spawns the Overland's camps and world events as NPCs every player shares.
  The server applies it through `World.setEncounterPolicy`, so clients are no longer sent it: the client
  policy, `policy.current()` and `status()` carry only boundaries and population, and `status()` drops
  `encounterVolumesChanged`. A config that leaves `encounters` out, or still has `nativeEncounters`,
  runs suppressed.
- `hmp-quidditch` no longer switches encounters off for a match: with server camps that would despawn
  every camp for everyone.

### Fixed

- `hmp-duels` works on current HogwartsMP hosts, which removed the client duel builtins it called
  (`startDuelContext`, `setTargetable`, `setTeam`, `kneel`, `endDuelContext`) and drop hits between
  players who are not hostile. An accepted duel is now a `Pvp.setPair` override, peaceful through the
  countdown and then hostile with a kneel finish. Health recovery is held off for the fight, and the
  duel ends on the host's `pvpDefeat` instead of a knock-out guessed from stale vitals. The countdown
  timer is no longer unreferenced, which had left accepted duels counting down forever. The usage text
  now shows that a player id takes a `#`.
- `hmp-emotes` keeps Enter in its menu: current hosts hand web views Enter's character, which also
  pressed whichever button a click had left focused.
- `hmp-world`'s client no longer calls the removed client `World.setEncounterPolicy`, which failed every
  policy update on current HogwartsMP hosts and left the client policy unset.
- `hmp-inventory` keeps a worn item's Equipment-menu look (`appearanceOverride`, the transmog source
  GearID) when it saves and restores native rows, so gear no longer comes back in its own look after a
  reconnect. It needs a HogwartsMP host that reports the field; an older host leaves it out, as before.
  An override that is not a bare GearID is dropped on its own instead of failing the whole restore.

### Known issues

- NPC kill experience does not persist. Current hosts pay kill rewards on the killer's client without
  telling the server the amount, so `hmp-progression` never records it and its next synchronization sets
  the experience back. Field Guide and kill-challenge progress are unaffected. See the `hmp-progression`
  README for a server-side workaround.

## [0.8.2] - 2026-10-12

### Changed

- Set the pack, all twenty-eight resources, and internal dependency pins to lockstep version `0.8.2`.

### Fixed

- `hmp-core` no longer gives a returning player a new, empty account when their client announces
  fewer identifiers than before, such as only a hardware ID because Steam or Discord wasn't detected.
  Accounts were keyed on the first identifier in `identityOrder` alone. Every announced identifier is
  now linked to the account, and later sessions match through any of them. Identifiers already linked
  to a different account are not moved; the server logs a warning naming both accounts so staff can
  reconcile them.

## [0.8.1] - 2026-10-10

### Changed

- Set the pack, all twenty-eight resources, and internal dependency pins to lockstep version `0.8.1`.
- The closed testing guide is now the beta testing guide, `BETA_TESTING.md`, and ships in the release
  pack under that name.

### Fixed

- `hmp-progression` no longer lets a failing listener on its events become its own runtime error. A
  native report that finished after its player disconnected made a listener throw on the stale player;
  the server then stopped sending `hmp-progression` to joining clients, so every join was refused.
  Listener failures are now logged, payloads look the player up again after waiting, and
  `hmp:progression:synchronized` is skipped once the player has left.

## [0.8.0] - 2026-10-09

### Added

- New `hmp-loot` resource: chests, moonstone deposits and foragables placed from `data/hmp-loot.json`
  through the Framework's `Lootables` builtin, each taken once per `hmp-core` character or once in total,
  with respawn timers and takes persisted in `hmp_loot_takes`. `suppressGameLoot` switches the game's own
  loot families off through `World.suppressLoot`, and `/loot` (gated by configured groups) lists loot and
  resets takes. Requires HogwartsMP `1.8.0` or newer.

### Changed

- Set the pack, all twenty-eight resources, and internal dependency pins to lockstep version `0.8.0`.
- Set the supported HogwartsMP scripting-host baseline to version `1.8.0` or newer.

### Fixed

- `hmp-core` now raises `hmp:character:unloading`, `hmp:character:unloaded` and `hmp:session:ended`
  before the disconnecting player is destroyed. Previously only the first event reached other
  resources, so their per-player cleanup never ran.
- `hmp-inventory` logs the engine's error code and message, plus the rows of a failed native apply,
  instead of `[object Object]` when restoring an inventory, granting starting items, or reporting status
  fails.

## [0.7.0] - 2026-09-30

### Added

- `hmp-characters` now owns the complete character-creator UI using the Framework's headless
  `Creator` and `CreatorPreview` APIs. It supports JSON import throughout the flow, Copy JSON on the
  final page without creating a character, and saved-card JSON export from the selector.
- `hmp-admin` now hides no-clipping administrators from other players by default through the
  server-owned visibility API, then reveals them when no-clip is disabled, revoked, or stopped.
  Set `noclip.hide` to `false` to keep administrators visible while flying.

### Changed

- Set the pack, all twenty-seven resources, and internal dependency pins to lockstep version `0.7.0`.
- Set the supported HogwartsMP scripting-host baseline to version `1.6.0` or newer.
- `hmp-characters` now persists and streams the Framework's JSON-native look objects through
  `playerAppearanceChanged`, `player.setLook()` and `Portrait.capture({ look })`. New records use the
  `look` metadata key; transitional JSON text under `appearance` is migrated lazily, while opaque
  legacy blobs are left untouched because the Framework no longer exposes a blob converter.
- HogwartsMP ambient types now describe the JSON look schema and the matching player, creator,
  portrait and appearance-event APIs; the removed blob and `ccd` interfaces are no longer exposed.
- Character creation no longer opens the Framework's built-in creator overlay; Foundations claims,
  commits, or cancels its own editing session and hosts both selector and creator pages locally.

### Removed

- `hmp-emotes` no longer offers the `photoPose` emote because the host does not synchronize it to
  other players.

## [0.6.0] - 2026-09-27

### Changed

- Set the pack, all twenty-seven resources, and internal dependency pins to lockstep version `0.6.0`.

### Fixed

- `hmp-spells` no longer puts a revoked spell back on the quick spell bar after every policy push.
  A revoke, deny rule or group change now empties that spell's slots immediately; the saved slot is
  kept, so lifting the revoke restores it.

## [0.5.0] - 2026-09-23

### Added

- `hmp-admin` now offers capability-gated no-clip in the main admin menu. The server audits every
  toggle and revokes active flight on permission loss, disconnect, or shutdown; the client uses
  camera-relative free-flight with collision bypass and protected landing based on the official
  HogwartsMP sample resource.
- `hmp-admin` now offers capability-gated global weather, season, date, time, and clock-speed controls backed by
  `hmp-world`, with a searchable dropdown of 34 known native weather profiles, audit records, and a
  confirmation-gated reset to the configured baseline.
- Connected-player administration can now set or unset a character's persistent transmog from a searchable
  dropdown of all 151 human CharacterDefinitions allowed by the Framework, with immediate application,
  runtime validation, dedicated permissions, and audit records.
- `hmp-admin` now exposes a dedicated `admin.treasury` capability and grants it to grade-2 administrators
  in the default and example role rules, separating treasury inspection from ordinary banking access.
- `hmp-core` can opt into `duplicateSession: "allow-group"` to let accounts in a configured group
  maintain simultaneous sessions while still preventing the same character from being active twice.

### Changed

- Set the pack, all twenty-seven resources, and internal dependency pins to lockstep version `0.5.0`.
- `hmp-inventory` now restores its MySQL-backed character snapshot directly with
  `player.inventory.replace()` after the Framework removed `inventory.persist()` and made native
  inventory connection-scoped.
- `hmp-world` now uses the Framework's replicated `World.*` properties and setters after the native
  `Environment` global was removed, while preserving the existing `world.environment` Foundations API.
- `hmp-ui` searchable select fields now accept up to 192 choices while retaining the existing 16 KB
  request-size guard, allowing bounded native catalogs such as the transmog registry to fit in one dialog.
- The admin inventory correction dialog now preselects its best catalog match and treats the audit
  reason as optional, so an exact single-result search can be submitted without reopening the item list.
- Native items granted through the admin inventory correction now arrive identified by default,
  matching the intended behavior for staff-issued gear.

### Fixed

- New-character starter gear is now written to the character's durable native-inventory snapshot
  immediately after the four-item patch applies instead of relying on a later update or autosave,
  and disconnect teardown can no longer overwrite that snapshot with an empty inventory.

## [0.4.1] - 2026-09-16

### Changed

- Set the pack, all twenty-seven resources, and internal dependency pins to lockstep version `0.4.1`.

### Fixed

- `hmp-spells` no longer drops the `freeride-baseline` rule when `data/hmp-spells.json` states its own
  `rules`. Config loading replaces arrays wholesale, so an owner config without the baseline re-locked
  `Spell_AimMode`, `Spell_Stupefy` and `Spell_Protego`, taking right-click aiming and the basic spell
  away. The baseline is now restored after the config loads; a `deny` at priority 900 or stronger, or a
  rule of the same id, still overrides it.
- `hmp-spells` and `hmp-doors` no longer warn `Player does not have a ready hmp-core session` on every
  join. `hmp-core` creates the session after an awaited database round-trip, so `playerConnect` and the
  world-readiness events always arrived first and their sync failed; `hmp:session:ready` then synced
  successfully. `policy.sync` now returns `null` for a player without a session, and `policy.syncAll`
  skips them and counts only the players it actually synced instead of aborting the whole refresh.

## [0.4.0] - 2026-09-15

### Added

- HogwartsMP ambient types expose server-side player gear slots, equipped and available items,
  equip/unequip operations, the `playerGearChanged` event, and matching local-player gear probes.
- New `hmp-business` resource: player-run businesses composed from `hmp-jobs`, `hmp-banking` and
  `hmp-shops` without changing any of them. A business is one job and its organization account and
  may run any number of counters, each registered with `hmp-shops` as `business:<business>:<counter>`
  with its own position, vendor body, offers and persistent stock. Employees holding the job
  permission `shop.manage` use the management menu to set prices within configured bounds, restock
  from their inventory, withdraw and transfer stock, add, retire and restore offers, open and close
  counters, change the staffing policy (`always`, `staffed`, `kiosk`) and vendor body, and read the
  books. A per-business till moves purchases from the buyer's bank account into the organization
  account in one bank transfer keyed by the shop reference; an optional house cut pays a treasury
  once per purchase. `staffed` counters open only while an employee is on duty within reach of the
  counter and show the vendor body otherwise; an optional surveyed clock-in zone per counter toggles
  duty. Every change is written to a ledger with actor, before, after and reason. Administrators
  create businesses and place counters through `/business` (gated by configured groups) or the API,
  and `data/hmp-business.json` can seed businesses on first start; the example declares Pippin's.
  Buybacks are off by default; when `prices.buybacks.enabled` is set, the shop pays a per-offer
  share (capped by `maxRatio`) of the item's server-owned reference value rather than an owner-set
  price, and `shop.manage` holders may never sell to their own counters.
- `hmp-business` adds a focused in-game business console opened with `/business`. Managers get
  overview, counters, stock and pricing, staff, and ledger views for businesses granted through
  `shop.manage`; configured administrators also get business creation, position-captured counter and
  clock-in placement, direct stock seeding, and other setup controls. Existing subcommands remain as
  administrator-only fallbacks.
- `hmp-inventory` item definitions accept a `referenceValue`, the server-owned worth of one unit.
  Native items take the host catalog's `economyValue` when it is exposed; custom items declare it.
- New `hmp-worldstate` resource: persisted, server-authoritative world state that players change,
  as a keyed MySQL-backed store pushed to every client with a full sync on join and live change
  broadcasts. Its first system is repairable objects: one player's Reparo repairs a statue for
  everyone, a blast breaks it for everyone, and late joiners snap to the current state. Objects are
  keyed by the game's own uid (a CRC-32 of the placed location) through the native `Breakables`
  builtin, which reports only changes the local player caused and re-applies recorded state whenever
  a cell streams in. Other resources register their own systems with validation, entry caps and
  optional broadcast. `/worldstate` (gated by configured groups) inspects and corrects the store.
- `hmp-webhooks` adds optional server-only named destinations, bounded queues, timeout and retry
  handling, a Discord provider, and migrated gauntlet, activity-completion, and advisory spell-cast
  relays. Endpoint URLs can remain process-environment secrets, and delivery never gates gameplay.
- `hmp-inventory` gains a `startingItems` config list, granted once per character the first
  time it loads after being created. Entries are a bare item name or
  `{ name, amount, metadata }`, resolve through the same registry as `inventory.add` (custom
  rows, native aliases, and raw native ids all work), and are queued on
  `hmp:character:created` then applied after `hmp:character:loaded`. Existing characters are
  never touched; unknown or non-fitting items are logged and skipped.
- `hmp-spells` persists all four spell diamonds per character, capturing assignments from the native
  spell menu and client API and restoring them on reconnect, character switching, and world loading.
- Spell providers and stable `provider:spell` slot references support registered modded gameplay
  names through the native HUD, plus explicit API casting of plugin-owned spell records. Existing
  raw gameplay names and record paths are normalized without clearing stored assignments.
- `hmp-interact` registrations can own a replicated Framework `Character`: a dressed, stationary human
  built from an allowlisted registry id, standing at the zone's own position. Character prompts default
  to chest height and an optional `label` draws a nameplate; the README lists the accepted ids.
- `hmp-shops` forwards an optional `interaction.character` to `hmp-interact`, so a shop registers its
  vendor body together with its stock, and reads data-declared shops from `data/hmp-shops.json`. The
  example config places a potion vendor (Parry Pippin) on the Hogsmeade high street with limited stock.
- Player Administration shows the target's yaw beside their position.
- Player Administration can search the spell catalog and grant or revoke a character's persistent
  personal spell entitlements through the audited `hmp-spells` API.

### Changed

- Set the pack, all twenty-seven resources, and internal dependency pins to lockstep version `0.4.0`.
- `hmp-jobs` caps employment actions at the actor's own grade. An employee acting through their
  job may only hire below their grade, move employees below them to grades below them, and dismiss
  employees below them; ties are refused. Calls that pass no `actor`, or are owned by `hmp-admin`,
  are exempt so an admin can still seat the first Head. Refused attempts throw `HMP_JOBS_RANK` and
  are written to the ledger as `denied` rows, and the management menu hides grades and greys out
  employees the manager cannot act on.
- Active characters default to one spell loadout when no personal override or applicable rule sets
  the count. `loadouts.unmanage()` clears the personal override and resumes the rule/default count;
  it no longer leaves a previous character's native loadout perks in place.

### Fixed

- `hmp-banking`, `hmp-jobs`, and `hmp-shops` publish client dependency shims so client-bearing
  resources such as the business console and admin menu satisfy the Framework's shared dependency graph.
- `hmp-spells` now actively re-locks every catalog spell excluded by the resolved policy, so
  character grant revocation and deny rules take effect immediately instead of leaving native
  unlocks available until reconnect. The default policy explicitly preserves the freeride baseline.
- Client assignment saves are acknowledged without replaying native slot writes, avoiding duplicate
  assignment sounds and invalid icons while the spell menu is open. Character restoration remains
  separate from user assignment events.

### Upgrade notes

- Update the HogwartsMP client alongside Foundations for native `spellAssignment` events, live-slot
  reads, and restoration event suppression. Foundations adds no custom spell HUD or casting key bindings.
- Character bodies need a HogwartsMP client and server with the `Character` entity (mod commit
  `ae40d769369025738266235899f9a27ff2ac1f08`; nameplate heights follow mod commit
  `49cb74a45cdeb7b30e0d7d4980f7eb935604671f`).
- `player.location().yaw` read `-0.0` before HogwartsMP mod commit
  `4431e1e8e046c4032ba2fe16f9b06288058cfe03`; the admin Yaw row needs that server build.

## [0.3.0] - 2026-09-02

### Changed

- Set the pack, all twenty-four resources, and internal dependency pins to lockstep version `0.3.0`.
- All twenty-four resource manifests now use `serverScripts` and `clientScripts` lists, following
  HogwartsMP mod commit `b85eecf409c59179ef836d613b3a3766f01ed593`. Client resources explicitly declare
  their built client bundle and supporting pages, fonts, icons, and emote catalog in `mafiahub.files`.
  Fields follow the consistent ordering from mod commit `5d99c52f033a5d1b1748ea56a8842b89c33c7987`,
  with scripts and files first and priority last.
- The release check validates the new manifest fields and uses client/shared script lists when
  checking the client dependency graph.

### Added

- `hmp-characters` restores the four cosmetic gear items that vanilla grants during `WEK_01` when a
  character is created. The identified, unworn defaults are configurable through `startingGear`.
- `hmp-npcs` as the Foundation-owned, Framework-verified enemy catalog and resource-scoped NPC spawn,
  ownership, limit, death-tracking, and cleanup service.
- `hmp-doors` gains an `action: "lock"` rule that actively locks a physical door, where `deny` only
  withholds an unlock. `lock` beats `deny` and `allow` at an equal priority; a character grant beats
  `lock`. It is rejected on `locks` and `alohomora` targets and on `"*"`.
- `hmp-doors` rules may target a door by asset path: a `doors` entry containing `/` or `:` matches the
  path rather than the actor name. Names are `FName`s that streamed sublevels repeat, so a name-based
  rule applies to every placement carrying it.
- `hmp-doors` diagnostics for finding those paths — `/doors label`, a chat echo of the nearest doors from
  `/doors list`, and `/doors lock|unlock <name|path>`, which reports how many doors matched.

### Fixed

- `hmp-spawn` uses the actual `Overland` world for the default and example Hogwarts destination.
  The example's former `areaId: "Hogwarts"` hid the only destination and left the selector blank.
  The selector now refreshes when location context arrives or changes, explains when no destinations
  are available, and ignores late refreshes after spawning starts or the player disconnects.
- `hmp-inventory` now counts native (in-game) holdings in the inventory view's `usedSlots` and `weight`,
  so the bundled UI header reflects everything on screen. A character carrying only game items showed
  `0 / N slots` and `0.0 / N weight` even with items visible. The custom-container weight cap enforced
  on `inventory.add` is unchanged.

- `hmp-core`'s `selectCharacter()` now emits `hmp:character:selected` for every successful
  selection, not only when reached through `hmp-characters`' `select()` wrapper. Previously,
  `autoSelectSingleCharacter` bypassed the event entirely, silently breaking every resource gated
  behind it (`hmp-spawn`'s teleport, last-location persistence, and autosave tracking, with no
  error anywhere).
- `hmp-characters`' `tryInitialOpen` now skips opening when a character is already active, and
  only marks itself "attempted" after a successful open instead of before -- a transient failure
  no longer permanently disables auto-open for the rest of a session.
- `hmp-characters` and `hmp-spawn` no longer gate their auto-open/auto-spawn flow behind a custom
  client-emitted "ready" ping, which was unreliable in practice. Both now use the native
  `loadingFinished` event instead.

### Upgrade notes

- In existing `data/hmp-spawn.json` files, change the castle-grounds destination's `areaId` from
  `"Hogwarts"` to `"Overland"`, then restart the server and reconnect. Existing configuration files
  are not replaced automatically by a pack update.
- Update the HogwartsMP server and clients together with the matching Framework support for script
  roles and resource containers before installing this pack. Older loaders that only understand
  `server` / `client` entries cannot start these manifests. Existing `fw://resources/…` URLs are unchanged.
- The `hmp-doors` lock and path features need a newer HogwartsMP client. Against an older one a `lock`
  rule degrades closed rather than open, but path selectors match nothing and `/doors lock` fails, so
  keep those rules out of a deployment until its clients are updated.

## [0.2.0] - 2026-08-30

### Changed

- Resource web views load from the `fw://resources/…` origin instead of `http://resources/…`, following
  the MafiaHub Framework `16.2.0` local resource scheme. This affects the views in `hmp-characters`,
  `hmp-emotes`, `hmp-inventory`, `hmp-spawn`, and `hmp-ui`, along with inventory item icons and
  `hmp-ui` context-menu icons. Paths after the host are unchanged.
- Foundations now requires MafiaHub Framework `16.2.0` or newer. The `fw://` scheme is not registered on
  older hosts, so every resource-served page, font, and icon fails to load there.
- Set the pack and every first-party resource to lockstep version `0.2.0`.

### Upgrade notes

- Update `ui.url` in any deployed `data/hmp-emotes.json` and `data/hmp-inventory.json` from
  `http://resources/…` to `fw://resources/…` **before** starting the upgraded server. A stored URL on
  the old origin is rejected during configuration load, so the resource does not start and its chat
  commands become silently inert — `/emote menu` simply does nothing. The failure is reported once in
  the server log as `ui.url must be a resource URL or HTTPS URL`.
- Update item `icon` URLs in those same files. Unlike `ui.url` these are accepted, but they name a
  scheme that is no longer served, so affected icons fall back or render broken.
- Resources staged into the server through a directory junction or symlink must be staged as real
  copies instead. Framework `16.2.0` streams view assets to clients by walking the resource directory
  and taking a path relative to the server's resource root; through a link that walk resolves to the
  real location and escapes the root, so pages and fonts never reach the client asset cache.

## [0.1.0] - 2026-08-29

### Added

- `hmp-mysql`, `hmp-lib`, `hmp-ui`, and `hmp-core` as the shared data, utility, UI, account, character,
  group, metadata, input-ownership, and shortcut foundations.
- `hmp-characters` and `hmp-spawn` for multicharacter creation, selection, appearance, configured
  spawning, and character-scoped last locations.
- `hmp-inventory` for custom items, icons, containers, atomic custom-item transfers, and a unified view
  of Framework-owned native game inventory.
- `hmp-interact` and `hmp-shops` for authoritative zones, prompts, requirements, catalog/stock control,
  and audited buy/sell flows.
- `hmp-banking` and `hmp-jobs` for accounts, organizations, transfers, native-cash exchange, employment,
  grades, duty, permissions, management, payroll, and ledgers.
- `hmp-admin` for capability-gated moderation, player correction, recovery, and persistent audit data.
- `hmp-world` for configurable server-wide weather, clock, date, season, native mount-boundary,
  ambient-population and enemy-encounter baselines with synchronized runtime overrides.
- `hmp-progression` for character-scoped XP and native-confirmed levels, replay-safe reward references,
  canonical talent points, durable managed talents, native purchase gating, and reconnect reconciliation.
- `hmp-audio` for owner-scoped server and client Wwise playback, fixed-point/player/private/audience/global
  scopes, synchronized aliases, authored stop-event handling, custom-bank leases, and reload cleanup.
- `hmp-blips` for owner-scoped map/minimap/compass markers, bounded search-circle TTLs, late-join replay,
  fail-closed group/location audiences, and priority-colored area-aware player tracking groups.
- `hmp-doors` for ranked, group-aware physical door and logical lock policies, character-scoped grants,
  streaming-safe client enforcement, and guarded closed-test diagnostics. Chests remain out of scope.
- `hmp-emotes` for server-curated synchronized clips and abilities, Arcanum asset discovery, account
  favorites, group-gated live alias editing, persistent MySQL overrides, placement, and replaceable UI.
- `hmp-spells` for ranked group-aware spell rules, character-scoped grants, managed bonus loadouts,
  owner-cleaned runtime policies, native enforcement, loadout helpers, and rate-limited advisory cast events.
- `hmp-houses` for character-scoped membership, native house application, `hmp-core` group projection,
  membership audit history, and an atomic, replay-safe House Cup points ledger.
- `hmp-activities` for ephemeral public and private lobbies, role/team composition, readiness,
  area-aware discovery, leader handoff, expiry, disconnect cleanup, and owner-driven session lifecycle.
- `hmp-pvp` for deterministic first-decisive PvP policy composition, owner cleanup, fail-closed rule
  errors, and deny-by-default arbitration across duels, arenas, zones, and gamemodes.
- `hmp-duels` for activity-backed challenge invitations, authoritative countdown/damage gating,
  native opponent targeting and meter presentation, non-lethal health floors, kneel, and forfeits.
- Example configuration, installation/start-order guidance, compatibility policy, release packaging,
  and a structured closed-test checklist.

### Changed

- Adopted the upstream `Player.location()` and `playerLocationChanged` contract for area-aware saved
  locations, interaction snapshots, admin inspection, and same-area teleport enforcement.
- Standardized player-facing currency on Galleons. `native:galleons` is canonical and
  `native:knuts` remains a compatibility alias for the same native balance.
- Converted first-party implementation sources to strict TypeScript while keeping bundled JavaScript
  runtime entrypoints.
- Set the pack and every first-party resource to lockstep version `0.1.0`.
- Restyled the shared `hmp-ui` renderer around the Arcanum visual system and replaced invisible native
  CEF select popups with keyboard-accessible, fully composited DOM dropdowns. Chained server menus now
  retain their backdrop and focus lease across short request handoffs instead of flashing the world.
  Large select catalogs can opt into client-side search.
- `hmp-admin` inventory corrections now use server-side catalog search followed by a bounded searchable
  picker of registered custom and native items, including friendly labels, native IDs, categories, and
  holders. This avoids truncated client events with the 1,848-item catalog. `hmp-inventory` also accepts
  raw native item IDs case-insensitively for compatibility with the original Framework commands.
- `hmp-ui` now rejects requests above a conservative safe event-payload budget before transmission and
  caps select choices, preventing malformed truncated JSON from reaching clients.
- `hmp-emotes` now exposes the full-catalog policy as `allowAll` and gives authorized emote editors a
  one-click server allow/remove checkbox beside each favorite star. Allowed rows receive stable generated
  command aliases that can be created or renamed from the directly clickable Server alias column.
- Reworked the release installation documentation around a no-tooling server-owner path, with explicit
  MySQL/MariaDB and Docker setup, working-directory/layout examples, first-boot checks, and troubleshooting.
- Added parallel Windows and Linux dedicated-server instructions, including native paths, shell
  environment setup, filesystem permissions, systemd configuration, and Linux-specific troubleshooting.
- `hmp-characters` now uses the original HogwartsMP wardrobe-style selector, progressively renders
  saved looks through the Framework `Portrait` API, caches matching appearances, and falls back to initials.
- `hmp-characters` now persists new looks from the revisioned post-normalization appearance event,
  preventing portrait cards from capturing an intermediate creator model.
- `hmp-pvp` now owns a configurable server-wide lethal mode, staff commands, late-join targeting/team
  fan-out, a public mode API/event, and full native arbitration for otherwise-undecided hits. `hmp-duels`
  remains higher-priority and non-lethal, then restores the active global presentation after teardown.
- `hmp-activities` now supports expiring, targeted, role-aware session invitations whose acceptance
  revalidates current character, exclusivity, capacity, eligibility, area, and virtual world.

### Known limitations

- Server-validatable MafiaHub identities are pending; asserted identities are suitable only for closed
  testing and must not authorize durable punishments.
- Resource startup and shutdown still use the current synchronous Framework lifecycle.
- Moving native game items across a database-container boundary remains disabled until a recovery
  journal can make that cross-authority operation safe.
- The initial admin resource focuses on moderation and corrective operations; spectate, noclip, and
  god mode are not included.

[0.19.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.19.0
[0.18.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.18.0
[0.17.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.17.0
[0.16.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.16.0
[0.15.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.15.0
[0.14.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.14.0
[0.13.0]: https://github.com/arcane-mp/foundations/releases/tag/v0.13.0
[0.12.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.12.0
[0.11.1]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.11.1
[0.11.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.11.0
[0.10.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.10.0
[0.9.1]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.9.1
[0.9.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.9.0
[0.8.2]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.8.2
[0.8.1]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.8.1
[0.8.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.8.0
[0.7.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.7.0
[0.6.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.6.0
[0.5.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.5.0
[0.4.1]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.4.1
[0.4.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.4.0
[0.3.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.3.0
[0.2.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.2.0
[0.1.0]: https://github.com/hogwarts-mp/foundations/releases/tag/v0.1.0
