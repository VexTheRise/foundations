# Example Foundations configuration

Copy the contents of `data` to `<server-root>/data`, where `<server-root>` is the working directory
used to launch `ArcaneMPServer.exe` on Windows or `ArcaneMPServer` on Linux. Edit the copies;
these are safe starting values, not production secrets. See the top-level `INSTALL.md` and
`DATABASE.md` for the complete setup procedure.

Configuration files are provided for resources with file-backed settings. `hmp-lib`, `hmp-banking`,
and `hmp-jobs` use built-in defaults and registration APIs; server-specific banks,
jobs, and interactions belong in a separate gameplay resource.
`hmp-interact` includes only its opt-in `/interact outlines` closed-test command, which rings the
interaction zones around the caller on their own screen; interactions themselves register from code.
Prompts that follow a moving entity (`entityPrompts`) and taking F from the game while a prompt shows
(`swallowKey`) are on; both need ArcaneMP `1.16` or newer.
`hmp-shops` includes a data-declared shop list (an example potion vendor with a stationary character
body and limited stock); shops needing handlers or predicates still register from a gameplay resource.
`hmp-business` includes price bounds, the house-cut policy, the `/business` admin groups, and a
data-declared Pippin's business that comes alive once a gameplay resource registers the `pippins` job.
`hmp-doors` includes a file-backed example because physical-door access is a server-wide world policy;
`shareUnlocks` stays off, so a door one player picks stays locked for everyone the rules keep out. It
holds no gates (`heldGates`) and leaves portcullises on each client's clock (`gateSchedule: "local"`).
`hmp-world` includes the baseline weather, clock, date, season, mount-boundary, ambient-population,
crowd density and exclusion, native-encounter, player-collision, fast-travel, travel-health, and
jump/sprint policy applied to every client, and leaves the Room of Requirement's stations to the game
(`sanctuaryStations`, ArcaneMP `1.16` or newer).
`hmp-express` includes the game's own Hogwarts Express timetable with a two-minute stop at Hogsmeade station.
`hmp-worldstate` includes the `/worldstate` admin groups, the repairable-object report limit, and the
common-room entrance holds (`commonRooms`, ArcaneMP `1.16` or newer).
`hmp-loot` includes two example lootables in a Hogwarts courtyard, switches the game's own chests and coin
pouches off, and runs its moonstones and foragables as shared server loot spots that restock after the
game's own three in-game days. The spots need ArcaneMP `1.11` or newer for `World.setLootPolicy`; an
older host switches them off instead, with a warning.
`hmp-beasts` includes the `/beasts` menu command and the release policy: released beasts come back into the
world, not catchable again.
`hmp-npcs` includes total and per-resource limits for NPCs managed through the Foundation service, and an
empty `moddedEnemies` list (a mod's enemy classes `spawn` may take, ArcaneMP `1.16` or newer).
`hmp-emotes` includes one for curated aliases, editor groups, the `allowAll` catalog policy, renderer selection,
and the player activities offered (kite, fireworks and the rest; not `hmp-activities` lobbies).
`hmp-audio` includes one for Wwise aliases, positional range, handle limits, closed-test commands, and the
game's own dialogue, left to the host (`dialogue: {}`).
`hmp-ui` includes `worldFonts`, which registers the Arcanum fonts for world text on every client.
`hmp-characters` keeps cosmetics (`cosmetics`, any slot name) and keyed props (`keyedProps`) on; both need
ArcaneMP `1.16` or newer.
`hmp-blips` includes one for marker lifetimes, player visibility, native tint/scale, the game's own map icons
(`nativeIcons`, nothing hidden), and private probes.
`hmp-spells` includes a closed-testing starter kit, group rules, admin commands, cast-report limits, and
one server-defined spell, Firestorm, which stays locked until granted (`/spells grant me Firestorm`) and
needs ArcaneMP `1.10` or newer for `Spells.define`; an older host skips it with a warning. Its lesson,
`FirestormLesson`, grants it once completed (`/spells teach me FirestormLesson`) and needs ArcaneMP
`1.10` or newer for `SpellLearning.define`; on an older host it fails as unsupported and grants nothing.
Its `castingLock` locks nothing by itself (`whileDowned` off, no `whileHeldBy` owners) until a resource
asks through `casting.lock`. `castTargets` is off; turned on, it refuses a defined spell's cast aimed at a
target the server can't find, in another world, hidden from the caster or past 80 m. The lock's casting and
aim holds, the cast target and the fizzle need ArcaneMP `1.16` or newer; an older host keeps only the
server side of the lock.
Spoken incantations (`speech`) are off; turned on, they need ArcaneMP `1.16` or newer and voice chat.
`hmp-progression` includes XP/talent bounds, reconciliation timeouts, closed-test admin permissions, and
whether each character's lit Floo flames and Field Guide are kept.
`hmp-houses` includes group projection, point-balance policy, closed-testing command permissions, no
common-room groups, and the game's own Great Hall banners (`"leader"` hangs the House Cup leader's).
`hmp-activities` includes bounded lobby settings and an opt-in dungeon-party-shaped test definition.
`hmp-pvp` includes the server-wide default decision, lethal-mode default, staff groups, and join-sync delay;
keep the fallback `deny` and lethal mode off unless the server intentionally runs open-world mortal PvP.
`hmp-duels` includes challenge expiry, countdown, command, non-lethal health-floor, cosmetic-gear, and dodge
settings.
`hmp-webhooks` includes named destinations plus gauntlet, activity, and advisory spell-cast routes. Its
Discord URL is intentionally supplied through the server environment rather than the JSON example.

The MySQL JSON intentionally contains `CHANGE_ME`. Prefer injecting `HMP_MYSQL_URL` or the individual
database environment variables instead of keeping a production password in the file. Likewise,
`HMP_ADMIN_BOOTSTRAP_SECRET` exists only in the process environment and must contain at least 16 bytes.
Webhook endpoint secrets should likewise be injected through the destination's configured `urlEnv`.
Foundations does not automatically read `environment.example` or a `.env` file.

Review at minimum:

- the database host, user, password, database, TLS policy, and connection limits;
- every spawn coordinate against the supported game build, and whether players should load and respawn
  at an `hmp-spawn` spawn point (`worldSpawn`, `respawnAtSpawn`);
- whether deleting characters is appropriate for the test;
- whether every join must come through a website link whose ticket a resource accepts (`hmp-core`
  `tickets.required`, off by default);
- custom item names, weights, stack sizes, and resource-hosted icon URLs;
- the inventory UI URL if the server replaces the bundled Arcanum renderer;
- the physical-door default, group exceptions, and whether closed-test door commands remain enabled;
- the starting environment and whether native mount boundaries, ambient population, and encounters are enabled;
- the Hogwarts Express timetable and stops, or `enabled: false` when another script runs the train;
- which emotes players may browse, which groups may curate aliases, the emote UI URL, and which player
  activities `/e` offers;
- audio aliases, positional delivery range, handle limits, and whether `/audio` testing is enabled;
- marker TTL/limits, whether every remote player is shown, the player-blip tint/scale settings, and which of
  the game's own map icons are hidden or retitled;
- starter spell policy, group-gated kits, bonus loadouts, and whether `/spells` testing is enabled;
- maximum XP/talent-point bounds, who may use progression administration commands, and whether each
  character's Floo flames and Field Guide are kept;
- the house group prefix, whether standings may go negative, and who may assign houses or points;
- activity lobby limits and expiry, and whether the non-gameplay closed-test definition remains enabled;
- whether the `/interact outlines` zone overlay remains available, and whether interactions that follow a
  moving entity are on and how often the server measures them, and whether F is taken from the game while
  an interaction prompt shows;
- the global PvP fallback decision, lethal-mode default/staff groups, duel countdown/expiry, and the
  non-lethal health floor;
- the admin role-to-capability rules and verified-identity policy.
- whether outbound webhooks are enabled, which event routes are appropriate, and which environment
  variables hold each destination URL.
