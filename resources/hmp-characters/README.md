# hmp-characters

`hmp-characters` is the creation and selection experience for `hmp-core`. It presents a focused
character-card UI when a player's world and account session are both ready, hosts its own character
creator over the live avatar, and persists the resulting JSON look against the selected character.
The creator is driven by the Framework's headless `Creator` and `CreatorPreview` APIs and does not
depend on the Framework's built-in creator overlay or a remotely hosted page.

The bundled renderer uses the same portrait-card presentation as ArcaneMP's original wardrobe
selector. Cards appear immediately, then their saved looks are rendered locally and filled in one at
a time. Portraits are cached by look for the client session; a missing or failed capture
falls back to character initials instead of blocking selection.

Hover a saved character card and choose **Export JSON** to copy its formatted look. The New Character
card offers **Import JSON** for pasted JSON or a chosen `.json` file; after the server approves a new
character session, the native Creator API validates and applies that look before the player confirms it.
Import remains available from every creator page. The final page also offers **Copy Look JSON**, so a
player can design and share an appearance and then cancel without creating a character.

On ArcaneMP `1.18` or newer both copies go through the game's own clipboard (`Game.setClipboard`). When
another program holds the clipboard the page tries its own copy and, failing that, says so; an older host
keeps the page's copy, falling back to selecting the text for a manual copy.

On ArcaneMP `1.11` or newer the creator offers two more choices. The final page asks for a
**Dormitory**, Witch or Wizard: the server saves the pick in the new character's look, and each time
that character loads the game's dormitory staircases follow it. An imported look brings its own pick.
Under **Hair Colour**, **Details** opens a colour picker (or a typed `#rrggbb`) that dresses the hair in
any colour in place of the preset; the look saves it, and choosing a preset on the slider again clears
it. While Details is closed, the custom colour being worn shows beside it. An older host
offers neither and does not ask for a dormitory.

**Facial Hair Colour** has the same **Details** picker, on any host that offers facial hair (ArcaneMP
`1.10` or newer): a picked colour replaces the slider's, and moving the slider again clears it.

## Responsibilities

- `hmp-core` owns character IDs, slots, account ownership and lifecycle.
- `hmp-characters` owns the selection and creator UIs plus the `look`/`transmog`/`cosmetics` character metadata keys.
- `hmp-inventory` owns character-keyed inventory data; this resource asks it to restore the vanilla starting gear when a character is created.
- Future housing, progression and location resources own their own character-keyed data.

There is no second character database and no nickname-as-identity fallback.

## Join flow

1. The server waits for `hmp:session:ready`, client UI readiness and `worldReady`.
2. Existing characters are sent as small card records. A new account enters creation automatically.
   Saved looks (stored as JSON objects) follow as one bounded message per character so the
   selector never waits for every portrait before becoming usable.
3. Selection calls `hmp-core.characters.select` and remembers the last character on the account.
4. During `hmp:character:loading`, the stored look is applied and its native reload acknowledgement is awaited before transmog and saved cosmetics are restored and the core emits `loaded`.

After creator confirmation, the server records the current appearance revision and waits for a newer
`playerAppearanceChanged` publication. That publication is emitted only after the game's native
normalization has settled, so character cards receive the same complete look used by live players.

JSON looks written under the transitional `appearance` key are migrated lazily. Older opaque blobs
cannot be converted by the JSON-only mod API; those characters use initials until a new look is saved.

Portrait cards call the Framework-provided client `Portrait` API directly. They do not require or
load the mod repository's standalone `portrait` resource. The supported ArcaneMP client supplies
the off-screen avatar asset used by that API; unsupported clients degrade to initials.

Use `/characters` to reopen the selector after joining. Other resources can use the server exports:

```js
const Characters = Imports.get("hmp-characters");
await Characters.ui.open(player, { mode: "wardrobe" });

const choices = Characters.appearance.listTransmogs();
await Characters.appearance.setTransmog(player, choices[0]);
await Characters.appearance.clearTransmog(player);
```

The appearance API validates new transmogs against the Framework's built-in human-character allowlist,
applies them immediately, and persists them on the active character. Clearing restores the saved look.

## Cosmetics

On ArcaneMP `1.16` or newer a character can wear cosmetics: a piece of gear's look, or one to four
meshes, in a named slot on top of what they wear. Every client draws it, the player's own included. It
is only drawn: inventory, gear and stats are untouched. Other resources fill slots through the
appearance export, and each slot is saved with the active character:

```js
const Characters = Imports.get("hmp-characters");
await Characters.appearance.setCosmetic(player, "Ears", { gear: "Head_034_Basic" });
await Characters.appearance.setCosmetic(player, "Hat", {
    meshes: [{ path: "/Game/Props/SM_Hat.SM_Hat", socket: "head", offset: { z: 12, scale: 1.1 } }],
    hides: ["Ears"],
});
await Characters.appearance.getCosmetics(player); // { Ears: { gear: ... }, Hat: { meshes: [...] } }
await Characters.appearance.setCosmetic(player, "Hat", null);
await Characters.appearance.clearCosmetics(player);
```

A slot name is 1-32 letters, digits and underscores starting with a letter, matched without regard to
case. It is never a gear slot (`Head`, `Face`, `Neck`, `Hand`, `Back`, `Outfit`). A character wears at
most 8 slots. The server checks every cosmetic the way the host does before it reaches the player: one
`gear` id or 1-4 `meshes` with asset paths, sockets, offsets and at most 4 materials each, and at most 8
`hides`. It rejects anything else with a `TypeError` or `RangeError`. `cosmeticSlots` in the config limits
the slot names other resources may fill.

The cosmetic is worn at once and then saved; when the save fails it comes off again. Each time the
character loads, the saved slots are worn again, and they come off when the character unloads, so the
next character starts from its own set. A slot another resource filled with `player.setCosmetic`
directly is left alone. Cosmetics do not show while a transmog is worn.

On a host before ArcaneMP `1.16`, or with `"cosmetics": false`, `setCosmetic` and `clearCosmetics`
resolve `false` and change nothing. Saved cosmetics stay in the database and are worn again once the
host supports them.

## Held props

The `props` export holds meshes on a player's body for other resources. Without a key, `equip`
replaces the keyless prop, as `player.equipProp` always has. On ArcaneMP `1.16` or newer a prop can
take a key: equipping under a key replaces only what that key held, so two systems (a lantern and a
fishing rod, say) never take each other's prop off. A body holds 6 props, the keyless one included,
and two keys may share a socket. Each prop has its own socket, offset (with a per-axis scale) and up to
4 materials:

```js
const Characters = Imports.get("hmp-characters");
Characters.props.equip(player, "/Game/Props/SM_Lantern.SM_Lantern", {
    key: "my-resource:lantern",
    socket: "SKT_LeftHandSocket",
    offset: { z: 4, scale: { x: 1, y: 1, z: 1.2 } },
    materials: { 0: "/Game/Materials/MI_Brass.MI_Brass" },
});
Characters.props.list(player);  // every prop the client reports, keyed or not
Characters.props.clear(player, "my-resource:lantern");
Characters.props.keyed(player); // whether keys work for this player
```

Prefix keys with your resource's name so they never meet another resource's. The server checks every
prop the way the host does before it reaches the player (an asset path, a key of at most 32 characters,
a socket of 1-64 characters, at most 4 materials) and throws a `TypeError` or `RangeError` for the rest.
`equip` returns `false` for a seventh prop instead of letting the client drop it. Props held through
this API come off when the character unloads; clear them through the API, so the count stays right.

With `"keyedProps": false`, or on a host before ArcaneMP `1.16`, only the keyless prop works: a keyed
`equip` or `clear` returns `false` and changes nothing. An older host also takes no materials and only
one scale, so those are left out there and a per-axis scale falls back to the mesh's own. `list` is
empty before `1.16`.

## Switch policy

Before switching away from an active character, the resource emits `hmp:character:may-switch` with:

```js
{ player, from, to, allow: true, reason: "", deny(reason) {} }
```

A custody, combat or other policy resource calls `deny` with a player-facing reason:

```js
Events.on("hmp:character:may-switch", (request) => {
    if (inCustody(request.player)) request.deny("You are in custody.");
});
```

An async listener may call it any time before its promise settles, within 5 seconds. A listener that fails or is
not done by then is logged, and the switch goes on unless it was refused before. Setting `allow = false` does
nothing from another resource, whose listener gets a copy of the request. Initial selection is not treated as a switch.
A character made while another is active is switched to like any other, so the request comes once it is saved.
Refused, it stays in its slot and the active character gets its own look back.

After a successful selection it emits `hmp:character:selected` with `{ session, character }`.

## Starting gear

The base game silently and unconditionally grants four cosmetic `_Basic` gear items during the first
main quest, `WEK_01` (Walking With Weasley). ArcaneMP enters through
`FreerideLoader::TryAutoLoad()` and never runs that mission, so a new multiplayer character would
otherwise be missing all four items. `startingGear` restores that vanilla grant; it is not a server
perk. The items are identified but left unworn by default, matching vanilla and avoiding stat or
balance changes.

The unworn default also keeps the character creator's glasses choice understandable. The creator's
“no glasses” option removes a forced appearance override; it does not hide the face slot. If real
glasses are equipped underneath, choosing “no glasses” therefore reveals those equipped glasses.
That is correct and matches vanilla, where the creator runs before the player owns items. The real
hide mechanism is `GA_Face_Hidden`, but it must not be attached to the creator's “none” choice: doing
so would remain as an override and hide face gear acquired later.

The grant is queued by `hmp:character:created` and applied after `hmp:character:loaded`, once the
correct character inventory has been restored. The native inventory catalog routes each item to its
declared holder (`CostumeStorage` for face gear), and the grant waits for native application so a
holder or item error is reported instead of looking like a silent success. After application, the
resulting native inventory snapshot is saved immediately so the gear survives reconnects and restarts.

## Configuration

Optional `data/hmp-characters.json`:

```json
{
  "autoOpenOnJoin": true,
  "allowDelete": true,
  "allowCloseWithActiveCharacter": true,
  "command": "characters",
  "appearanceTimeoutMs": 6000,
  "startingGear": [
    { "itemId": "Head_034_Basic", "identified": true, "equipped": false },
    { "itemId": "Neck_043_Basic", "identified": true, "equipped": false },
    { "itemId": "Hand_007_Basic", "identified": true, "equipped": false },
    { "itemId": "Face_005_Basic", "identified": true, "equipped": false }
  ],
  "title": "Choose Your Wizard",
  "subtitle": "Every story begins with a name.",
  "cosmetics": true,
  "cosmeticSlots": [],
  "keyedProps": true
}
```

Each `startingGear` entry is passed directly to a native inventory `give` patch, so servers may use
any catalog item ID and the supported native options (`count`, `variation`, `identified`, `equipped`,
and the other item flags). Set the array to `[]` to grant nothing. There is intentionally no separate
enable flag. When the key is absent, these four vanilla items remain the default.

`cosmetics: false` turns cosmetics off: nothing saved is worn and the API changes nothing.
`cosmeticSlots` lists the slot names other resources may fill, such as `["Hat", "Ears"]`; the default
`[]` allows any valid slot name. `keyedProps: false` leaves the `props` export with the keyless prop
only.

Environment overrides are available through `HMP_CHARACTERS_CONFIG`,
`HMP_CHARACTERS_AUTO_OPEN`, `HMP_CHARACTERS_ALLOW_DELETE`, `HMP_CHARACTERS_COMMAND`,
`HMP_CHARACTERS_COSMETICS` and `HMP_CHARACTERS_KEYED_PROPS`.
