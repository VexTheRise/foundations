# hmp-spells

`hmp-spells` is Foundations's character-scoped spell entitlement and loadout layer. Server rules decide
which native Hogwarts Legacy spell locks remain unlocked; direct grants, managed bonus loadouts, and
spell-diamond assignments persist on the active `hmp-core` character.

The resource does not reimplement casting. Its client forwards complete policies to the mod's native
`Spells.setPolicy` enforcer, which survives streamed level changes and suppresses bulk unlock banners.

## Rules

Rules use the same lower-number-is-stronger policy model as `hmp-doors`. A deny wins an equal-priority
tie. No matching allow means the spell remains locked.

```json
{
  "id": "auror-kit",
  "resource": "hmp-ministry",
  "priority": 500,
  "action": "allow",
  "spells": ["Stupefy", "Expelliarmus", "Protego"],
  "bonusLoadouts": 2,
  "match": {
    "groups": [{ "key": "job:auror", "minimumGrade": 2 }]
  }
}
```

`spells` accepts friendly catalog names, raw `Spell_*` lock IDs, or `"*"`. `bonusLoadouts` is valid on
allow rules and grants 0-3 additional spell diamonds. Each active character uses its personal override,
otherwise the applicable rule count, otherwise zero bonus diamonds (one total loadout).

Other resources can register owner-scoped rules at runtime:

```ts
const Spells = Imports.get("hmp-spells");
const unregister = Spells.rules.register({
    id: "dueling-club",
    resource: "hmp-dueling",
    priority: 700,
    action: "allow",
    spells: ["Levioso", "Accio", "Expelliarmus"],
    match: { groups: [{ key: "club:dueling" }] },
});
```

Runtime rules are removed when their owning resource stops. Call the returned function to unregister one
earlier.

## Character grants and loadouts

```ts
await Spells.grants.grant(player, "Incendio", {
    resource: "hmp-quests",
    actor: player,
    reason: "Completed the Incendio lesson",
});

await Spells.grants.revoke(player, "Incendio", { resource: "hmp-admin" });
await Spells.loadouts.set(player, 2, { resource: "hmp-progression" });
await Spells.loadouts.unmanage(player, { resource: "hmp-progression" });
```

Spell grants and loadout ownership are stored together under the active character's
`hmp-spells:entitlements` metadata key. The four spell diamonds are stored under
`hmp-spells:loadout-assignments` using the version-2 provider-reference schema. Foundations is the
authority for those slots and restores registered gameplay names into QuickActionManager when a
character loads. Live slots are imported on assignment events, not by a polling timer.
None of this state leaks between character slots.

Native-menu and client API `spellAssignment` events import changed live slots and save them for
that character. The server acknowledges these saves without replaying the loadout policy: those
slots are already assigned, and replaying them inside the open menu can cause extra assignment
sounds and invalid menu icons. Server API changes and character/world restoration still sync
the policy to apply the authoritative slots.

Diamond assignments use stable `provider:spell` references. Native compatibility entries use
`native:Lumos`; a mod can register `my-spells:shield`, for example. Version-1 native names and raw
plugin record paths migrate to `native:*` and `record:*` compatibility references when read.

```ts
const dispose = Spells.providers.register({
    id: "my-spells",
    resource: "my-spells",
    label: "My custom spells",
    spells: [{
        id: "shield",
        label: "Shield",
        kind: "native",
        nativeName: "MyMod_Shield", // The gameplay name registered by the spell mod.
    }],
});

await Spells.loadouts.setSlot(player, 0, 0, "my-spells:shield", {
    resource: "my-spells",
    reason: "equipped by the player",
});
```

`kind: "native"` names the game's slot/cast route, not a restriction to vanilla spells. Creator Kit
spells registered with that system use their gameplay names and the native HUD/input like other spells;
there is no assignable-spell whitelist in Foundations.

For explicit script-driven casting, `kind: "record"` with a plugin-rooted `recordPath` remains available
through the client `cast(slot)` API. It calls `Spells.castRecord` only when requested by a script.
Record-only references do not identify a native slot: they remain saved, but their native cells are
cleared to prevent stale spells from another character. Use a registered gameplay name for native
HUD/input support. Foundations installs neither a custom HUD nor spell-casting key bindings.

Provider registrations are owner-scoped and disappear when their resource stops; saved refs remain
intact and become available again when the provider returns. The reserved `record:` adapter remains
available for migration/testing, but named providers are the intended API.

A native unlock sticks for the rest of the session, so a revoke cannot work by dropping the lock from
the policy. The resolved policy is authoritative over the whole spell lock table: every catalog spell
the rules don't allow is listed in `lockSpells` and re-locked by the client, immediately and on every
later sync. `action: "deny"` therefore takes a spell already in hand, which is what a timed
`rules.register(...)` deny (a duel, a wandless minigame) needs; dispose the rule to hand it back.
A revoked spell also leaves every quick slot at once. Its saved slot is kept but its native cell is
cleared, and the client `setLoadoutSlot`/`cast` refuse it, so a re-grant, a disposed deny or a
regained group puts it back where it was.
Nothing is exempt, so a `freeride-baseline` allow rule for `Spell_Protego`, `Spell_Stupefy` (the
game's fresh-character defaults) and `Spell_AimMode` (opened by the client's freeride boot) is always
present — `data/hmp-spells.json` replaces the rule array wholesale, and omitting the baseline there
would silently take right-click aiming and the basic spell away. Denying any of them is still a
supported choice: a `deny` rule at priority 900 or stronger outranks the baseline, and a rule of your
own with `"id": "freeride-baseline"` replaces it outright.

Bonus-loadout changes apply immediately. Each active character uses
its explicit count override, otherwise the applicable rule count, otherwise zero bonus diamonds (one
total loadout). `unmanage` clears the character override and restores the rule/default count; this can
remove extra native loadout perks. Count changes do not erase saved slot assignments or spell grants.

## Server-defined spells

The server can add spells of its own. Each runs an existing player spell's class for its look and
behaviour, with its own name, lock, spell-bar slot and numbers, and every client registers it in the
game's spell table. Declare them in `definitions`:

```json
{
  "definitions": [{
    "id": "Firestorm",
    "base": "Confringo",
    "name": "Firestorm",
    "description": "A searing bolt that sets what it hits ablaze.",
    "incantation": "Incendio",
    "stats": { "damage": 40, "cooldown": 6, "range": 2500 }
  }],
  "rules": [{ "id": "fire-club", "priority": 500, "action": "allow", "spells": ["Firestorm"], "match": { "groups": [{ "key": "club:fire" }] } }]
}
```

A defined spell is then a spell like any other here: rules, grants, revokes and `"*"` take it by id
(`/spells grant me Firestorm`), it locks as `Spell_<id>` and starts locked, and it is slotted as
`native:<id>` from the game's own spell menu or `loadouts.setSlot`. The host owns the rest of the
definition: `base`, `parts` (`projectile`, `onHit`, `cast`, `muzzle`) and `incantation` name player
spells as in their `DA_<spell>SpellRecord`, and it checks the `stats` keys, `name` (48 bytes) and
`description` (300). A definition it refuses is logged and skipped; the others stand. `icon` is a PNG
as `"<resource>/<path>.png"`, listed in that resource's `files`. Spells another resource defines
straight through the host join the catalog too, so the policy owns their locks as well.

Newer hosts take more. `record` (ArcaneMP `1.16` or newer) runs a mod pak's own SpellToolRecord, a
plugin-rooted `Package.Object` path, in place of the base's; a client without the pak casts the base.
On ArcaneMP `1.18` or newer:

- `category` (`control`, `force`, `damage`, `utility` or `darkArts`) sets the spell-bar colour and the
  spell-menu tab, nothing the spell does.
- `needsTarget: false` lets a spell built on Crucio, Imperius or Avada Kedavra cast with nothing locked on.
- `stats.outOfCombatCooldownRate` (0-100) is how fast its cooldown drains out of a fight; `1` drains it
  as in one.
- `parts` may name `"none"` instead of a spell (an unseen bolt for `projectile`, a hit with no effect or
  reaction for `onHit`, no wand-tip effects for `muzzle`), or an asset path (`"/Game/Dir/Asset"`, at most
  160 characters): an effect drawn in place of that part, or for `cast` an Able ability, which must fire
  the wand.

```json
{ "id": "Shadowbolt", "base": "Stupefy", "category": "darkArts", "parts": { "projectile": "none" }, "stats": { "outOfCombatCooldownRate": 1 } }
```

A host older than these fields throws on them, so `hmp-spells` then defines the spell again without
`category`, `needsTarget`, `stats.outOfCombatCooldownRate` and any `"none"` or asset-path `parts`, and logs
one warning naming what it dropped: the spell stands there as its base would have it. It retries only when the
refusal names one of those fields or quotes one of those parts, and never on a host known to take them: one with
`player.setSpellCooldown`, or one that stores definitions with `needsTarget` and `category` (null when unset), as
ArcaneMP `1.18` does. A retry the host stores in that shape is taken back with `Spells.remove` and the first refusal
stands, so a bad part on a current host is refused, not defined without the rest.
A definition the retry can't save is refused too, and the others stand. Not every game spell is a player spell to the host: a `projectile` or `onHit` part
naming `FiendFyre` is refused as "not a player spell". The host holds up to 128 defined spells, 32 before ArcaneMP `1.17`, whoever defined them.

Gameplay resources can define their own, owner-scoped like rules and providers:

```ts
const dispose = Spells.definitions.register({
    id: "Mend", resource: "hmp-healing", base: "ArrestoMomentum",
    name: "Mend", incantation: "none", stats: { cooldown: 12 },
});
```

`register` throws for an id already defined, here or straight through the host. A definition is
removed when its resource stops, and all of them when `hmp-spells` stops. The host keeps a removed
spell on connected clients until they reconnect, so its lock stays in the policy and is still
re-locked for anyone not allowed it.

Defined spells need ArcaneMP `1.10` or newer for `Spells.define`. On an older host `hmp-spells` starts
with a warning and skips its configured definitions, `definitions.supported()` is false and
`register` throws; a rule naming a configured spell by id is harmless there.

## Spell lessons

A lesson is the game's own spell lesson (trace the glyph, press the buttons as the spark reaches
them) run on the learner's screen, and completing it grants a spell. Declare them in `lessons`: each
names the spell it teaches (a game spell, a configured definition's id, or a raw `Spell_*` lock) and
the lesson the client defines with `SpellLearning.define`:

```json
"lessons": [{
  "id": "FirestormLesson",
  "spell": "Firestorm",
  "lesson": { "title": "Firestorm", "look": "Confringo", "chaser": 1.5 }
}]
```

`lesson` starts from a stock `look` (one of `SpellLearning.supportedSpells()`, such as `Confringo`) or
brings its own `path` on the 1024 x 1024 canvas, with `checkpoints`, `finalButton`, `chaser`, `icon`
(a spell whose icon to show) and `stroke`. The client checks it, and a lesson it refuses fails with
the host's reason (`invalid-path`, `stock-name`...). The `id` can't be a stock lesson's name.
Hand-drawn `art` and PNG icons are read from the defining resource's own files, here `hmp-spells`,
so a configured lesson can't use them.

A gameplay resource decides who learns what, and when, and offers the lesson:

```ts
await Spells.lessons.offer(player, "FirestormLesson", { resource: "hmp-quests", reason: "met the fire tutor" });
Events.on("hmp:spells:lesson", (outcome) => { /* outcome.status, outcome.failure, outcome.granted */ });
```

`offer` returns false while a lesson is pending for the player or the spell is already unlocked. A
completed lesson grants the spell through `grants.grant` with the offer's context, so
`hmp:spells:granted` follows, as long as the player is still on the character it was offered to.
`hmp:spells:lesson` reports every outcome: `completed`, `cancelled` (the player closed it, or
`lessons.cancel` withdrew it), or `failed`. Its `character` is the one the lesson was offered to, also when the
player has switched since. Disconnecting drops a pending offer.

The host tells only the client that a lesson was completed, so a modified client can skip the lesson
itself. It still learns only what the server offered: the server decides what can be learned, and
the lesson paces when.

Lessons need ArcaneMP `1.10` or newer for `SpellLearning.define`. On an older host an offered lesson
fails at once as `unsupported`, the player is told so, and nothing is granted.

## Catalog and policy APIs

- `catalog.resolve/get/list` normalize names, raw lock IDs and defined spells' ids.
- `policy.resolve/sync/syncAll` inspect or push complete policies. `sync` returns `null` and `syncAll`
  skips a player with no `hmp-core` session yet; `hmp:session:ready` syncs them moments later. `sync` also
  returns `null` when a newer one replaced it, or the player left the character, before it was sent.
- `rules.register/unregister/clear/list/refresh` manage runtime rules.
- `providers.register/unregister/clear/get/list/resolve` manage cast adapters and spell definitions.
- `definitions.supported/register/unregister/clear/get/list` manage server-defined spells.
- `grants.list/grant/revoke/clear` manage persistent character grants. These, `loadouts.set/unmanage` and
  `loadouts.setSlot` reject with code `HMP_SPELLS_CHARACTER_CHANGED` when the player switches character
  before the change is saved; nothing is written then.
- `lessons.list/offer/cancel` run the configured lessons that grant a spell.
- `loadouts.get/set/unmanage` manage the 0-3 bonus diamonds.
- `loadouts.getAssignments/setAssignments/setSlot` inspect or change character-scoped slots.
- One character's grant and loadout changes run one after another. Each raises `hmp:metadata:changed` and waits for its
  listeners, so a listener that awaits another such change for that character waits on itself, and every later one
  waits too. Start it without `await` there, and catch its errors.
- `casting.lock/unlock/clear/list/isLocked/state/enabled` hold a player's casting off, and
  `casting.block/unblock/blocks/isBlocked` only some spells (see below).
- `cooldown(player, spell, seconds, { resource })` and `clearCooldowns(player, { resource })` set and end spell
  cooldowns (see below).
- `castRecord(player, spell)` casts one of the game's own spells on the player's client (see below).
- `status()` reports catalog, rule, synchronization, and lifecycle state.

The client resource exposes `loadout`, `setLoadoutSlot`, and explicit `cast` against Foundations state;
`castSpell(name)` casts a spell by name from the active set's slot holding it, refused for one on no slot.
Native slots continue through the game's normal input path, including the player's key bindings.
`importNativeAssignments()` handles stock-menu and direct native-API changes; login restores stored
assignments instead of capturing the previous character's native diamond.
A successful slot change from either the public API or the stock spell menu emits the client
`spellAssignment` event. Its `source` is `api` or `native-menu`; login restoration is suppressed.

`cooldowns(loadout?)` lines up with `loadout(loadout?).slots`: each slot's spell while it cools down, as
`{ spell, remaining, total, paused }` in seconds at the rate the game drains it now (`remaining / total`
is the game's own bar fill), or `null` for a slot that is empty, record-only, revoked or ready. `cast`
refuses a slot whose spell is cooling down, a press the game would ignore. A custom HUD re-reads both on
the host's `spellCooldownChanged` and `spellLoadoutChanged`. Cooldowns need ArcaneMP `1.11` or newer
for `Spells.cooldowns`; on an older host `cooldowns()` returns `null` and `cast` leaves every press to
the game. Calls that default to the selected set (`loadout`, `cooldowns`, `setLoadoutSlot`, `cast`)
follow F1-F4 and the wheel on ArcaneMP `1.11` or newer; `1.10` reports the first set whichever is
selected.

## Casting lock

The server can keep a player from casting at all. The client applies the server's word through the host's own
holds, `LocalPlayer.setCastingEnabled` and `setAimEnabled`: the cast button and the spell buttons do nothing,
wand drawn or stowed, and aim mode ends. Protego has a lock of its own; deny it with a rule if it must go too.

```ts
Spells.casting.lock(player, { resource: "hmp-arena", id: "countdown", reason: "round starts soon" });
Spells.casting.unlock(player, "hmp-arena", "countdown");
```

Every lock has an owner key, its `resource` and `id` (default `"default"`), and casting stays off while any lock
stands, so one resource letting go never lifts another's. `aim: false` leaves aim mode open for that lock.
`lock` and `unlock` return whether they changed anything, `list(player)` names the standing locks, and a
resource's locks go when it stops (`clear(resource)` drops them earlier). A client that reloads `hmp-spells`
gets its standing lock back; the host drops the holds of a disconnected player and of a stopped `hmp-spells`.

`hmp-spells` can lock on its own too, under the resource `hmp-spells`. Both are off by default:

```json
"castingLock": {
  "enabled": true,
  "aim": true,
  "whileDowned": false,
  "whileHeldBy": [],
  "putOutLumos": false
}
```

`whileDowned` locks while the player's game reports the near-death kneel (`playerDowned`) and unlocks when they
are back up. `whileHeldBy` names `player.hold` owners whose hold also locks casting, such as `"hmp-admin"` for
an admin freeze; the host reports a hold ending but not one starting, so holds are read twice a second while
an owner is listed. `aim` decides whether these built-in locks hold aim off too. `"enabled": false` turns the
whole lock off: `lock` returns false and nothing is held.

A lock keeps new casts from starting but leaves a lit Lumos lit. With `putOutLumos` (off by default) a lock that
begins, any owner's, first puts it out with the game's own Nox (`Spells.castRecord("Nox")`, ArcaneMP `1.18` or
newer); the client knows Lumos is lit from its own cast and stop reports. It holds casting once Lumos has gone out,
or after 300 ms, so the hold can't cut Nox short; a cast reported meanwhile is still refused by the server. No Nox
is cast for a player kneeling near death. An older client leaves Lumos lit.

Nox may report as a cast of its own or as one of Lumos. For 1.5 s after the server sends Nox (a lock that begins
with `putOutLumos`, or `castRecord(player, "Nox")`) to a client that can cast it, a reported Lumos or Nox cast is
taken for that Nox: its client neither counts Lumos as lit nor relays it, and the server does not refuse it for a
lock, block or cooldown. The server knows the cast by the spell reported (its path, record or id), never by the name the
client gives it. On a host before ArcaneMP `1.18` no window opens, and a cast under a lock is refused as before.

A cast reported while the caster is locked is refused (see below). The holds need ArcaneMP `1.16` or newer.
An older client has neither and casts as before; the server still keeps the locks and refuses those casts.

### Blocking some spells

A block refuses only the spells it names, owner-keyed like a lock:

```ts
Spells.casting.block(player, { resource: "hmp-arena", id: "dark-round", spells: ["DA_LumosSpellRecord", "Firestorm"] });
Spells.casting.unblock(player, "hmp-arena", "dark-round");
```

`spells` names 1-128 spells as the host's `localSpellCast` does: a record's path or its object name
(`"DA_LumosSpellRecord"`), or a defined spell's id, case ignored. A resource's next block under the same key
replaces it, `blocks(player)` lists them, `isBlocked(player, spell)` checks one, and they go with their resource
like locks (`clear(resource)` drops both). `"enabled": false` refuses blocks too.

On ArcaneMP `1.17` or newer the client holds one host block, `Spells.blockCasts`, with every spell its blocks
name: the game refuses the cast as it starts, so it never goes off, with the failed cast when
`fizzleRefusedCasts` is on. A toggle already on (a lit Lumos) stays on; only new casts are refused, and the host
may not cover Protego. The client relays each cast the host refused for its block, and the server raises
`hmp:spells:cast-refused` (`spell-blocked`) for one it blocks. The block is the client's to keep, so the server
also refuses a reported cast of a blocked spell, as it does on an older host, where the spell goes off and only
the report is refused.

### The game's own spells

`castRecord(player, spell)` tells the player's client to cast one of the game's spells through
`Spells.castRecord`, whatever its spell diamond holds: a spell record's path, a short name (`"Lumos"`,
`"Accio"`, `"Apparition"`) or `"Nox"`, which puts out a lit Lumos.

```ts
Spells.castRecord(player, "Nox"); // the room went dark
```

It is the server's word, not the player's, so the spell policy is not consulted. It returns false and sends
nothing while a casting lock holds the player, a block names that spell, or a cooldown set through `cooldown` covers
it (from the moment it is set; the host does not say whether `castRecord` waits out the game's own). `"Nox"` goes
through all three, since putting a light out casts nothing at anyone. A block names a game spell by its record, so a
short name counts as its `DA_<name>SpellRecord` (`"Lumos"` as `DA_LumosSpellRecord`); a block that names a spell by
anything else, such as `"Bombarda"` for the record `DA_ExpulsoSpellRecord`, does not catch it here, though the
client's host block still refuses what the record names. True means it was sent, not that the game cast it. The client
refuses it too if a lock reached it first. Short names, game record paths and Nox need ArcaneMP `1.18` or newer; an
older client casts only a plugin-rooted mod record (a `/Game` path is refused there), or nothing without
`Spells.castRecord`. Spell providers still take only plugin-rooted record paths: the host does not say whether
`castRecord` honours the policy's spell locks, so a slot naming a game spell by short name could cast one the
policy keeps from the player.

## Cooldowns

The server can put one of a player's spells on cooldown, by its gameplay name as `Spells.loadout()` names it
(`"Confringo"`, `"Expulso"`) or a defined spell's id, under an owner resource. Those are the names the host takes;
the server keeps and refuses by a lock id (`"Spell_Confringo"`) or a catalog alias (`"Bombarda"`) too, but the host
may not know one, so the client may not show it:

```ts
Spells.cooldown(player, "Apparition", 600, { resource: "hmp-jail" }); // 0-3600 seconds; 0 ends this owner's
await Spells.clearCooldowns(player, { resource: "hmp-arena" });
```

On ArcaneMP `1.18` or newer the player's own client shows it on the spell bar and the game refuses the cast until
it runs out (`player.setSpellCooldown`), and `cooldown` returns true. The game holds one cooldown per spell, so
it is always given the longest any owner still holds under the same name (case ignored): another owner's shorter
cooldown, or its 0, never cuts a penalty short. Owners that name one spell two ways (`"Expulso"` and
`"Spell_Expulso"`) stand apart there, and each is sent under its own name. The client is the player's own and can
ignore it, and the game forgets it when the player rejoins, so the server keeps its own copy and refuses a reported
cast of that spell while any owner's runs, as it does one under a casting lock (`cooling-down`). Only that refusal
matches by name, by id or by lock, so `"Spell_Wingardium"` and `"Wingardium"` are one spell there and nowhere else. A
cast reported in the first half second is let through, as it may have left before the client heard.

The copy is kept on the active character, as absolute expiries under the `hmp-spells:cooldowns` metadata key, so it
outlasts a rejoin and a restart of `hmp-spells`. It is read when the character loads (and, after a restart, for
everyone already here), and what is left is sent to the client as soon as it is read, again once its world is
ready (`worldReady`, `loadingFinished`), and when the client restarts `hmp-spells`. The game keeps one cooldown
table for whoever plays, so when a character is unloaded its cooldowns end on the client, down to what the player
still holds; the server keeps them with the character for its next load. A player without a character keeps
theirs only until they leave.

`clearCooldowns` ends the owner's own entries and sends the client a cooldown for every native spell the player's
saved loadouts slot, every defined spell their policy unlocks and every spell the owner held: 0, or what another
`hmp-spells` owner still holds on that spell under that name, whose entry stands. A 0 ends whatever the game has
running on that spell, so it also ends the cooldowns the player's own casts started, and any a resource set straight
through `player.setSpellCooldown`. A spell that is on no loadout (cast through `castRecord`, say) keeps the game's
own. It resolves to how many spells the host was told about. On an older host `cooldown` returns false and sets nothing on
the client, the server still refuses casts by its own copy, and `clearCooldowns` changes nothing and resolves to 0,
as a server entry goes only once the host has taken the clear; end one there with `cooldown(..., 0, ...)`.

## Advisory spell-cast event

Native local casts are forwarded to the server and re-emitted as `hmp:spells:cast`. The payload includes
the player, active character, native asset path, friendly name, resolved lock ID, current entitlement
verdict, and `advisory: true`. The verdict comes from the player's policy as last resolved in their session
for their character, which every change made through Foundations resolves again at once; an edit made straight
in the database reaches it within 30 seconds. Reports match the active character and the Core session's
`sessionId` across resource copies. Older Core versions use `connectedAt`. Without either value the next
report reads the policy again. An incantation always reads a fresh policy before authorizing a cast.

A server-defined spell's cast is reported by the host's own `playerSpellCast` instead, which fires for
defined spells only and adds `cast: { aimYaw, wand }`: the aim's world yaw in degrees and the wand tip as
the cast began. `spell` and `name` are its id. The client still names such a cast in `spellCast`, but
the server drops that relay, so each cast is reported once. This needs ArcaneMP `1.10` or newer for
`playerSpellCast`, which came with `Spells.define`; an older host has no defined spells, and every report
comes from the client relay.

A toggle spell going off, Lumos's light or Disillusionment's charm (or a defined spell built on either),
by a recast or anything else, is re-emitted as `hmp:spells:stopped` with the fields of its cast, less
`cast`. The host has no server event for it, so the client relays every stop, a defined spell's by its
id. It needs ArcaneMP `1.11` or newer, whose client raises `spellStopped`; an older host reports no
stops.

On ArcaneMP `1.16` or newer `cast` also carries `target`: what the game aimed at, `{ kind, id, point }`, or
null. With `castTargets` on (it is off by default), the server checks it against what it holds before
reporting the cast:

```json
"castTargets": { "enabled": true, "maxDistance": 8000, "rangeSlack": 500 }
```

A cast is refused when its target entity no longer exists, is in another virtual world or (for a player) on
another map, is a player hidden from the caster (`setVisible`, `setVisibleFor`), or stands farther from the
caster than `maxDistance` cm or, for a defined spell with a `range` stat, that range plus `rangeSlack`. A
kind of target this host can't list goes unchecked. With `castTargets` off, or on an older host, which reports
no target, nothing is checked and every target stands.

A refused cast, for a target or because the caster is under a casting lock, a block or a server cooldown, raises
no `hmp:spells:cast`. `hmp:spells:cast-refused` reports it instead, with `player`, `spell`, `name`, `reason`
(`casting-locked`, `spell-blocked`, `cooling-down`, `target-missing`, `target-world`, `target-hidden` or `target-range`) and
`receivedAt`, and with
`fizzleRefusedCasts` (on by default) the caster sees the game's own failed cast, `Spells.fizzle()`: the wand's
fail sound, a spark at the tip and the failed-cast pose. The spell itself already went off on every screen;
the refusal only keeps it from counting here. The fizzle needs ArcaneMP `1.16` or newer.

These events are client-reported and therefore forgeable, from any source: the host's event is the
caster's client's word too, checked only for a defined id and a wand tip within 5 m. They are rate-limited
for operational safety (`maxCastReportsPerSecond` covers casts and stops together), but they must not
authorize damage, currency, quest rewards, anti-cheat action, or other consequential state.

## Spoken incantations

Players can cast by saying a spell's incantation into their voice chat microphone. It is off by default:

```json
"speech": { "enabled": true, "cast": true, "maxPerSecond": 2 }
```

With it on, each client listens through the host's `Speech.listen` for the incantations of the spells its
policy unlocks, from the fixed list the client can hear (`Speech.incantations()`: gameplay names, so Expulso is
said "Bombarda"), and the list follows every policy sync, so a revoked spell is no longer heard. Recognition
runs on the player's machine and sends no audio; a push-to-talk player is heard only while transmitting.

What the client hears is only its claim. It sends the id to the server, which drops it past `maxPerSecond`, for
a name its catalog doesn't know, or for a spell the caster's current policy doesn't unlock. An incantation that
stands raises `hmp:spells:incantation` with `player`, `character`, `id`, `name`, `lockId`, `advisory: true`
and `receivedAt`, and with `cast` the server tells the client to cast it, unless a casting lock holds the
caster: the client casts the active set's slot holding that spell, through the same checks as `cast(slot)`
(revoked, cooling down, locked). A spell on no slot of the active set is not cast. `"cast": false` leaves the casting to a resource listening for `hmp:spells:incantation`.

Speech needs ArcaneMP `1.16` or newer. An older client has no `Speech` and hears nothing, whatever the setting.

## Closed-testing command

Safe inspection is public:

```text
/spells status
/spells list [search]
/spells loadout
```

Members of a configured `adminGroups` entry may use:

```text
/spells grant <me|nick|#id> <SpellName>
/spells revoke <me|nick|#id> <SpellName>
/spells grants <me|nick|#id>
/spells clear <me|nick|#id>
/spells loadouts <me|nick|#id> <0-3>
/spells unmanage-loadouts <me|nick|#id>
/spells teach <me|nick|#id> <lesson>
/spells reload
```

Set `enableCommands` to false outside testing when scripts provide the management surface.
