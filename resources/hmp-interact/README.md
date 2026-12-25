# hmp-interact

`hmp-interact` is Foundations's shared, server-authoritative “walk up and press F” layer. It owns the
single interaction key and world prompt, while gameplay resources register zones and handlers on the
server. The client chooses what to display; it never decides whether an action is legal.

## Basic interaction

Coordinates and radii are Hogwarts Legacy world centimetres. Author zone positions at the same
height as `player.position` for intuitive spherical distance checks.

Set `areaId` and, when needed, `regionId` to prevent coordinate collisions between game maps.
`hmp-interact` filters client snapshots and server-side triggers against `player.location()`, then
resends the snapshot on `playerLocationChanged` when the new place changes it. No prompt is available
while world travel reports a null location.

```ts
const Interact = Imports.get("hmp-interact");

const unregister = Interact.register({
    id: "ollivanders.counter",
    resource: "hmp-shops",
    label: "Browse wands",
    description: "Ollivanders wand selection",
    position: { x: 1234, y: 5678, z: 310 },
    areaId: "Hogwarts",
    radius: 250,
    requirements: {
        character: true,
        groups: [{ key: "student", minimumGrade: 0 }],
    },
    async handler({ player }) {
        // Open the shop here. Position and requirements were just revalidated.
    },
});

// Resource shutdown can call this explicitly. The ownership field also lets
// hmp-interact remove every registration when it receives resourceStop.
unregister();
```

Registration IDs are globally unique. Re-registering an ID from the same resource replaces it;
another resource cannot take ownership of it. Server changes take effect immediately. Static zone
changes in the same event-loop turn share a final snapshot. Seat and moving interaction changes
send immediately, as does an explicit `sync(player)`. A change goes only to the players whose snapshot it
changes, so registering an ID again with the same zone and a new handler sends nothing.

## Menus, items and progress

Multiple options use `hmp-ui`'s context menu. Disabled options are computed by the server. The chosen
option, distance and requirements are all checked again before its handler runs.

```ts
Interact.register({
    id: "potions.cauldron.1",
    resource: "hmp-potions",
    label: "Cauldron",
    position: { x: 1200, y: 5600, z: 310 },
    radius: 220,
    exclusive: true,
    options: [
        {
            id: "brew.wiggenweld",
            label: "Brew Wiggenweld",
            description: "Uses one Horklump Juice.",
            requirements: { items: [{ name: "horklump_juice", amount: 1 }] },
            progress: { label: "Brewing Wiggenweld", duration: 5000, canCancel: true },
            cooldownMs: 1000,
            async handler({ player }) {
                // Consume ingredients and grant the potion transactionally in hmp-potions.
            },
        },
    ],
});
```

Structured requirements support an active character, `all` or `any` hmp-core groups, hmp-inventory
items (including exact metadata), and an asynchronous custom `allow(context)` predicate. Returning a
string from `allow` denies the action with that message.

## Optional world objects

An interaction can own a replicated Framework `WorldObject`. Omit `object` for an invisible zone
around an existing level object or NPC.

```ts
Interact.register({
    id: "notice.daily-prophet",
    resource: "hmp-news",
    label: "Read the Daily Prophet",
    position: { x: 100, y: 200, z: 300 },
    radius: 250,
    promptOffsetZ: 150,
    object: {
        model: "/Game/Gameplay/Stations/Interaction/MailInteraction/Props/SM_HGW_BulletinBrd.SM_HGW_BulletinBrd",
        yaw: 90,
        collision: true,
    },
    handler({ player }) {
        Imports.get("hmp-ui").notify(player, "Sirius Black remains at large.");
    },
});
```

The object is created under `hmp-interact:<id>` and destroyed when the registration or owning
resource is removed. `hmp-interact` draws the prompt itself, so the object does not receive a second
native prompt.

`model` is a full StaticMesh asset path in `/Root/Dir/Name.Name` form — the package path with the
object name repeated after the dot, exactly as the example shows. Any mounted content root works,
including a mod pak's, so a numeric catalog id is only a shorthand for the meshes the server ships
with. `register` throws if the path is malformed.

To find a path, press **F6** in-game for the World builder and search; hovering a result shows its
full path. A well-formed path to an asset that does not exist is accepted by the server and simply
never renders, so check the client log if a prop's prompt appears without its mesh.

`object` also takes the host's reach and look options:

- `streamRange` — how close, in cm, a player must be to receive the prop (host default 50000, 500 m;
  up to 200000). Lower it when a place has many props, raise it for a landmark.
- `drawDistance` — the client cull distance in cm; `0` never culls, and omitted, a mesh never culls.
- `animation` — a looped animation for a skeletal mesh, made for the mesh's own skeleton.
- `material` — a material put on every slot of the mesh.
- `startFx` — an effect each client plays where the prop appears, when it streams in within half a
  second of creation (a registration made while players are nearby).

`streamRange` and a non-zero `drawDistance` are raised to at least the interaction's `radius`, as
`promptDistance` is held under it, so a player always has the prop before its prompt can show. The
host's `motion`, `ttl`, `endFx` and `shrinkOut` are refused: a prop that moves leaves its fixed zone,
and one with a lifetime is gone while its interaction still stands. `streamRange` and `drawDistance`
need HogwartsMP 1.9.2 or newer, and `animation`, `material` and `startFx` a host whose
`WorldObject.create` takes them; an older host ignores them and draws the mesh as it is.

## Optional characters

An interaction can instead own a replicated Framework `Character`: a dressed, stationary human built
from a registry character id, standing at the interaction's own position so the prompt can never
drift from the body. It has no AI, no health and never moves. `position` is the pawn origin (a
player's `position`, about 90 cm above the feet); `promptOffsetZ` defaults to 40 (chest height) for a
character, and an optional `label` draws a nameplate above the head.

```ts
Interact.register({
    id: "shop.ollivander",
    resource: "hmp-shops",
    label: "Browse wands",
    position: { x: 100, y: 200, z: 300 },
    radius: 250,
    character: { characterId: "GerboldOllivander", yaw: 90 },
    handler({ player }) {
        // open the shop
    },
});
```

`characterId` must be one of the human registry ids below (`Character.isAllowed(id)` checks at
runtime; `register` throws otherwise). Non-human rigs — house-elves, goblins, centaurs, ghosts — are
deliberately absent because they break the proxy build. Cuthbert Binns is on the list only because
the game files him as a professor; expect his look to be odd.

| Group | Ids |
|---|---|
| Vendors | AgnesCoffey, AlbieWeekes, AugustusHill, BernardNdiaye, CalliopeSnelling, ClaireBeaumont, CliffordCromwell, CrispinDunn, EddieThistlewood, EdgarAdley, EwartMacquod, FatimahLawang, FlorenceGreen, GerboldOllivander, HermenegildaNavarro, IndiraWolff, JalalSehmi, LeonaPeck, LeopoldBabcocke, PadraicHaggarty, PercivalPippin, PriyaTreadwell, RohanPrakash, ThomasBrown, TimothyTeasdale |
| Generic shopkeepers | VENDORCauldronShop, VENDORJokeShop, VENDORMusicShop, VENDORQuillShop, VENDORSecondHandShop1, VENDORTeaShop |
| Townspeople | AesopSharp_Young, AgabusPhilbert, AlexandraRicketts, AlfredLawley, AlmaHall, AltheaTwiddle, AnabelCalhoun, ArchieBickle, BettyBowditch, CassandraMason, CassiusWillardsey, CillianHawksworth, ClementineWillardsey, DaisyAbril, DorothyDencourt, ErnieLark, HansHoode, HelenThistlewood, HubertGray, HyacinthOlivier, IskoAbril, JasperTrout, JemimaCollins, JohannaBickle, LottieFeatherbottom, MarianneMoffett, NoraTreadwell, OttoDibble, PadraicHanks, PatrickRedding, PerditaStrix, PiersPemberton, RowlandOakes, RunoCalhoun, Sirona, SolomonSallow, ThaddeusTravers, WigotSpitchwick |
| Students | AdelaideOakes, AmitKakkar, AndrewLarson, AnneSallow, ArthurSiggs, AstoriaCrickett, BennyStokes, Bully1, Bully2, CharlotteMorrison, ConstanceDagworth, CressidaBlume, DuncanHobhouse, EricNorthcott, EvangelineBardsley, EverettClopton, FrancisDoyle, GarrethWeasley, GertrudeWigley, GraceWaldegrave, HectorWeasley, HerbertFleming, HildaLoddington, ImeldaReyes, LawrenceDavies, LeanderPrewett, LenoraAbbott, LucanBrattleby, MahendraKapoor, NatsaiOnai, NellieOggspire, NeridaRoberts, OminisGaunt, OwenWynn, PoppySweeting, PriscillaWakefield, SacharissaTugwood, SamanthaDale, SebastianSallow, SophroniaFranklin, VioletMcDowell, ZenobiaNoke |
| Professors | AbrahamRonen, AesopSharp, AesopSharpTeen, BaiHowin, ChiyoKogawa, CuthbertBinns, DinahHecat, EleazarFig, GeorgeOsric, MatildaWeasley, MirabelGarlick, MudiwaOnai, PhineasBlack, PhineasBlack_NoGloves_Look, SatyavatiShah |
| Prefects | GenericGryffindorPrefectBoy, GenericGryffindorPrefectGirl, GenericHufflepuffPrefectBoy, GenericHufflepuffPrefectGirl, GenericRavenclawPrefectBoy, GenericRavenclawPrefectGirl, GenericSlytherinPrefectBoy, GenericSlytherinPrefectGirl, HectorFawley |
| Staff and enforcers | AgnesScriven, GladwinMoon, NoreenBlainey, RuthSinger, T2AuthorityFemale1, T2AuthorityFemale2, T2AuthorityMale1, T2AuthorityMale2 |
| Other | AnneThisbe, CarriageDriver, IgnatiaFlooTravel, IsidoraBrother, IsidoraMorganachFather, NiamhFitzgerald, PensieveStudent, StudentVictim |

### Look, idle clip, wand and prop

A character can also wear a saved look, loop an idle clip, and hold a wand or a prop:

```ts
Interact.register({
    id: "shop.lamplighter",
    resource: "hmp-shops",
    label: "Buy oil",
    position: { x: 100, y: 200, z: 300 },
    character: {
        characterId: "AgnesCoffey",
        look: savedLook, // from player.getLook(), or its JSON text
        clip: "/Game/Animation/Human/Hu_Crouch_RF_Idle_anm.Hu_Crouch_RF_Idle_anm",
        wand: "T003_M01_H007_M02",
        prop: { path: "/Game/Props/SM_Lantern.SM_Lantern", socket: "SKT_LeftHandSocket" },
    },
    handler({ player }) {
        // open the shop
    },
});
```

- `look` dresses the body in a look from `player.getLook()` (or its JSON text) instead of the id's
  own: gender, face, hair, gear, hood and body. The id then only makes the body human, so any id on the
  list will do. A look `player.setLook` would refuse, or one with no preset or no gear, makes
  `register` throw.
- `clip` is an AnimSequence asset path the character loops as its idle, made for the human skeleton
  (the `Hu_` clips are). Every client plays it in step, and a player who arrives later joins it there.
- `wand: true` puts the plain base wand in the right hand; a string names a `DT_CustomWandStyle` row
  instead, such as `"T003_M01_H007_M02"`.
- `prop` attaches a mesh to a socket of the body. `path` is the mesh asset path; `socket` defaults to
  `WandSocket`, the right hand, and the others are `SKT_RightHandSocket`, `SKT_LeftHandSocket`,
  `prop_hand_r_SKT` and `prop_hand_l_SKT`; `offset` turns (`pitch`, `yaw`, `roll` in degrees), moves
  (`x`, `y`, `z` in cm) and scales it from there. A wand fills `WandSocket`, so a character with a wand
  holds its prop in another socket.
- A clip or wand for a body that cannot take one (`Character.canPlayClip`, `Character.canHoldWand`), and
  a malformed path, style or socket, make `register` throw.

The character still never walks: its prompt and radius are measured from the fixed `position`, so
`hmp-interact` offers no path or follow that would carry the body away from them.

These need HogwartsMP `1.11` or newer for `Character.create`'s `look` and the character's
`playClip`, `setWand` and `equipProp`. An older host ignores them: the character stands in its id's
own look and idle, empty-handed.

## Optional seats

An interaction can seat the player: a bench, a chair, a stool at a bar. Once its requirements,
progress and handler succeed, `seat` sits the player on a floor-level point through the client's
`LocalPlayer.anchor`, which holds them there inside the furniture where a teleport would shove them
clear. A seat with no `handler` only seats. Other players see the seated body where it is.

```ts
// A stock station bench at yaw 0, centred on a floor point. Its AnimStart socket, (-36, 56.3) cm in
// the mesh's own space, is the sit point; the sitter faces out along the mesh's +Y, the bench's yaw + 90.
const floor = { x: 1000, y: 2000, z: 300 };
Interact.register({
    id: "courtyard.bench.1",
    resource: "hmp-furniture",
    label: "Sit",
    position: floor,
    radius: 250,
    object: { model: "/Game/Gameplay/Stations/Bench/Props/SM_HM_Bench_A.SM_HM_Bench_A", yaw: 0 },
    seat: {
        position: { x: floor.x - 36, y: floor.y + 56.3, z: floor.z },
        yaw: 90,
        clip: "/Game/Animation/Human/Stations/Sitting/HUF_STN_SIT_Bench_Idle_EatingApple_ANM.HUF_STN_SIT_Bench_Idle_EatingApple_ANM",
        exit: { x: floor.x - 36, y: floor.y + 120, z: floor.z },
    },
});
```

- `position` is at **floor level**: on the game's station furniture, the mesh's `AnimStart` socket, in
  front of the seat, facing away from it; the seated `clip` carries the body back onto the seat. Use
  the station copy of a mesh (`/Game/Gameplay/Stations/...`); the environment copy has no sockets. For
  a bench turned by `yaw`, turn the socket offset with it and face `yaw + 90`.
- `clip` is an AnimSequence held on its last frame as the seated pose. Without one the player is held
  standing on the point.
- `exit` is where to stand up, at floor level, so a chair under a table lets them out clear of it;
  omitted, they stand up in place and the game pushes them out of whatever they overlap.
- A seated player cannot cast spells or Protego, as on the game's own seats: the anchor takes
  `seated: true` (ArcaneMP `1.16` or newer). `seated: false` on the seat lets them cast.
- One player per seat: another gets "Someone is already sitting there." The seat and exit must lie
  within `radius`, and a seat takes no `options`.
- While seated the prompt reads **Stand up** and F stands the player up. They also stand up when the
  interaction is unregistered, when they leave its virtual world or area, on `setEnabled(false)`, and
  when `hmp-interact` stops. Death, a kneel, mounting, a server hold or teleport, a fast travel and a
  map load end the seat on the host's side, and the seat is free again.

Seats need HogwartsMP `1.10` or newer for `LocalPlayer.anchor`. On an older host the interaction still
runs its handler, the player stays standing, and the seat is free again at once. A host before ArcaneMP
`1.16` that refuses `seated` seats the player without it, and they can cast while seated.

### Seats that ride a world object

A seat can also sit on a moving prop: a boat, a cart, a carriage the server moves. Give the interaction
an `entity` of kind `worldObject` with a `seat`, and the player rides the object through the host's
`player.attachTo` on every client, theirs and later arrivals' included, moving and turning with it:

```ts
// `boat` is a WorldObject the server moves.
Interact.register({
    id: "lake.boat.bow",
    resource: "hmp-boats",
    label: "Sit",
    entity: { kind: "worldObject", id: boat.id },
    radius: 300,
    seat: {
        position: { x: 0, y: 80, z: 20 },
        yaw: 180,
        clip: "/Game/Animation/Human/Stations/Sitting/HUF_STN_SIT_Bench_Idle_EatingApple_ANM.HUF_STN_SIT_Bench_Idle_EatingApple_ANM",
    },
});
```

- Move the object by assigning its `position` (and `rotation`). An object spawned with `motion` moves
  only on the clients: its server `position` stays at the spawn point, so the server would measure
  `radius` and the prompt distance from there, and a player standing at the spawn point could board it
  wherever it has gone.
- `position` is where the feet go, in centimetres in the object's own frame, within `radius` of its
  origin; `yaw` is in degrees against the object. `clip` must be an asset path; the host holds it as the
  pose for as long as the ride lasts, so the client plays nothing.
- A ride takes no `exit`: the player stands up where they are. `seated` does not apply to it.
- F still reads **Stand up**, over the object, but the client only asks: the server calls
  `player.detach()` and frees the seat when the host reports `playerDetached`. The host also ends the
  ride when the object is destroyed, or the player dies, travels or disconnects, and the seat is free
  again. Unregistering the interaction and stopping `hmp-interact` take the rider off, and so does
  registering its id again without a seat on the same object; a replacement on the same object keeps
  the rider where they sit.
- The server only ever detaches a player while `player.attachment()` says they ride this seat's object.
  When another resource has moved them onto its own object, a stand-up drops the seat and leaves that
  ride alone.
- A rider takes no other seat until the host reports them off this one.
- Freeing the seat when the object is destroyed relies on the host's `playerDetached` naming it. A report
  that names no object frees the player's seat once `player.attachment()` is null. A seat whose rider
  the host no longer has on its object, such as one another resource moved onto its own, is freed when
  the next player asks for it.
- A dead player and one on a beast (`player.beastSeat()`) are refused before the handler runs. The
  handler runs before the attach, so a refusal only the host sees, such as a player on a broom, comes
  after it: the player is told the seat is unavailable and the seat is handed back, but whatever the
  handler did stays done.

Riding needs ArcaneMP `1.17` or newer for `player.attachTo`, `player.detach`, `player.attachment` and
`playerDetached`. On an
older host the seat registers but stays inert, with one warning: no prompt, no trigger. Other moving
interactions on the same object work as before. Every other kind of entity still refuses a seat.

## Moving interactions

An interaction can follow a live entity instead of standing at a `position`: a peddler NPC walking its
route, a beast, another player, a server prop or character. Give `entity` in place of `position`:

```ts
// `peddler` is a live NPC handle, such as one `NPC.create` returned, walking its route with `moveAlong`.
Interact.register({
    id: "market.peddler",
    resource: "hmp-market",
    label: "Trade",
    entity: { kind: "npc", id: peddler.id },
    radius: 250,
    async handler({ player, distance }) {
        // The player was within 250 cm of where the NPC stood on the server when F arrived.
    },
});
```

- `kind` is `player`, `npc`, `beast`, `worldObject` or `character`, and `id` the entity's network id,
  the server handle's `id`. The server finds it through `PlayerManager`, `NPCManager`, `BeastManager`,
  `WorldObjectManager` or `CharacterManager`.
- The prompt rides over the body through the client's `Hud.showPromptOn`, `promptOffsetZ` above its
  origin (110 cm, the host's own height, by default).
- The client has no position for an NPC or a beast, so the server measures: every `entityScanMs` it
  tells each player which moving interactions are within their `promptDistance`, sending only when that
  list changes, a distance moves by 50 cm or the client asks for its snapshot again (after a restart), and
  only while a moving interaction is registered. Each scan resolves a followed entity once for every player.
- F is checked like any other interaction: the server measures `radius` from where the entity is on the
  server when the trigger arrives, and again after a menu or progress. An entity in another virtual world
  than the player's, or one that is gone, does nothing. A player's own entity never prompts them.
  A world object spawned with `motion` keeps its spawn point on the server, so follow one that is moved
  by assigning its `position` instead.
- The registration stays when its entity goes away; unregister it with the entity. It takes no `object`
  or `character`, which stay where they were placed, nor a `seat` except on a world object
  ([seats that ride](#seats-that-ride-a-world-object)); `position` and `entity` are exclusive.

| Key in `data/hmp-interact.json` | Environment | Default | Meaning |
|---|---|---|---|
| `entityPrompts` | `HMP_INTERACT_ENTITY_PROMPTS` | `true` | Off, moving interactions register but never prompt or run, with one warning. |
| `entityScanMs` | `HMP_INTERACT_ENTITY_SCAN_MS` | `250` | How often the server measures players against moving interactions, 100-2000 ms. |

Moving interactions need ArcaneMP `1.16` or newer for `Hud.showPromptOn`. An older client shows no prompt
for them and cannot send their trigger; fixed zones work as before.

## Selection and concurrency

- The client scans every 100 ms and displays at most one prompt, `Hud.showPrompt` or `Hud.showPromptOn`.
- Higher `priority` wins; equal priorities choose the nearest zone and then the stable ID. A moving
  interaction counts at the server's last measured distance; one whose body this client does not draw is
  skipped for the next.
- `promptDistance` is clamped to `radius`, so the prompt is never shown outside the legal range.
- `font` names a family a client resource registered with `Fonts.register`, for labels the default
  prompt font cannot draw, such as Cyrillic. Omitted or not registered on that client, the prompt
  keeps its own font; a host whose `Hud.showPrompt` takes no font ignores it.
- `exclusive: true` permits only one player in the handler/progress flow at a time.
- A player can have only one active interaction flow at a time, from the requirement checks to the end of the
  handler. A handler still running after 10 seconds no longer holds the player back.
- Cooldowns are scoped to player + interaction + option and begin after successful execution.
- `setEnabled(false)` is available client-side for modes that temporarily suppress interaction UI.

## The F key and the game

The game uses F too: its own chairs, benches, doors and chests. While an `hmp-interact` prompt shows,
the client takes the key from the game with `Game.setKeySwallowed`, so one press runs only the
interaction; it takes the key the interact shortcut sits on now, after a rebind. Once no prompt shows,
when `setEnabled(false)` hides them and when the resource stops, it gives the key back, and the game's F
works as before. A seated player's **Stand up** prompt holds the key too.

`"swallowKey": false` in `data/hmp-interact.json`, or `HMP_INTERACT_SWALLOW_KEY=false`, leaves F with the
game. Swallowing needs ArcaneMP `1.16` or newer; on an older client the game still sees F, so a press next
to one of its chairs can both run an interaction and sit the player down.

On ArcaneMP `1.18` or newer the key is an **Interact** row in the game's Controls page (group
**Interaction**, under the server's name), F by default. A player who rebinds it there presses their own
key: the prompt shows that key's glyph (`Key.getLabel`) and the swallow moves to it within one scan,
giving F back to the game. A rebind raises no event, so the client reads the key as it draws. A player who
leaves the row on no key `Key.bind` can name gets the prompt with `?` for its key, and nothing is taken
from the game; a key only the Controls page knows still runs the interaction. The key is kept on the
player's machine, not with their account.

An older host keeps F through `Key.bind`, and the prompt reads `F` as before. After a server-side
`shortcuts.rebind`, it reads the new key in capitals.

## Player-facing texts

The texts `hmp-interact` shows itself can be changed under `messages` in `data/hmp-interact.json`, to
translate them or reword them. Any text left out or empty stays English:

```json
{
  "messages": {
    "standUp": "Aufstehen",
    "cooldown": "Versuche es in {seconds} s erneut."
  }
}
```

| Key | Default |
| --- | --- |
| `standUp` | Stand up |
| `seatTaken` | Someone is already sitting there. |
| `inUse` | Someone else is using that right now. |
| `cooldown` | Try again in {seconds}s. |
| `characterRequired` | Select a character first. |
| `groupRequired` | You do not have the required group access. |
| `itemRequired` | You need {amount} {item}. |
| `unavailable` | That interaction is unavailable. |
| `failed` | That interaction could not be completed. |

`{item}` is the item's name as the requirement gives it. A text is cut at 160 characters. One set of texts
serves the whole server. Labels, and a reason returned by `requirements.allow`, stay with the resource that
registers the interaction; the closed-test command is not translated.

## Security contract

The client sends only the displayed interaction ID. The server then:

1. resolves that ID from its own registry;
2. reads the server-owned player position and optional virtual world;
3. validates the activation radius, from the server-owned entity position for a moving interaction;
4. validates the active character, groups, items and custom predicate;
5. offers only registered option IDs through `hmp-ui`;
6. repeats distance and requirements after menus and cancellable progress;
7. invokes the server-held handler function.

Client position, client-provided requirements, arbitrary event names and arbitrary handler payloads
are never accepted. Handler code remains responsible for making its own inventory/economy mutation
atomic when it changes multiple systems.

Interactions with `virtualWorld` are sent only to players currently in that world and are checked
again on activation. Call `Interact.sync(player)` after changing a player's virtual world so their
prompt snapshot updates immediately.

## Closed-test zone outlines

`/interact outlines` rings every interaction zone in the caller's snapshot, on their own screen only:
amber at the activation `radius`, where F works, and blue at `promptDistance` when the prompt shows
nearer than that. A ring is drawn at the zone's `position`, so it marks the boundary for a player
standing at that height. `/interact outlines on` and `off` set it; with neither it toggles. The rings
follow registrations and world or area changes, and are off again after a reconnect or a restart.

The command is opt-in. Copy `examples/config/data/hmp-interact.json` to the server's `data` directory,
which turns `enableCommands` on, or set `HMP_INTERACT_COMMANDS=true`; `command` renames it, and
`HMP_INTERACT_CONFIG` and `HMP_INTERACT_COMMAND` override the file. A client receives the activation
radius only while its outlines are on. Turn `enableCommands` off after testing.

Outlines need HogwartsMP `1.10` or newer for `Shapes`. On an older host the client shows a notice and
draws nothing. A host draws at most 1024 shapes per client, so a crowded area can leave some
zones unringed.

## Migrating the mod's `interactables` resource

The original mod resource proved the Framework substrate used here: `Key.bind`, `Hud.showPrompt`,
server `player.position`, and optional `WorldObject` props. Do not run both resources as global F-key
owners. Move each old placement into an `Interact.register(...)` call in its owning gameplay resource,
then disable the old `interactables` resource.

Foundations no longer binds F directly: `hmp-interact` registers it through `Hmp.input.shortcuts`.
Another Foundations mode can claim F at a higher priority while it is eligible; an equal-priority
collision refuses both actions and is visible in `Hmp.input.status()`.

Raycast focus is intentionally not emulated: selection is by distance, for fixed zones and for
[moving interactions](#moving-interactions) alike. A future provider can extend selection without
changing the server registration and validation API.
