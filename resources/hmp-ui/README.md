# hmp-ui

`hmp-ui` is the shared presentation primitive layer for Foundations resources. Its call-site model is intentionally similar to ox_lib: resources ask for a notification, alert, input dialog, context menu or progress operation and receive a normal value or Promise.

The resource owns one browser view and serializes modal work through it. Notifications remain
unfocused. Dialogs and cancellable progress acquire focus through `Web.focusView()` and hold an
owner-scoped `hmp-lib` control lease until the dialog closes. A resource reload therefore cannot
leave an orphaned UI lock behind.

The bundled renderer uses Arcanum as its default visual language. Select fields are rendered as DOM
menus rather than native browser popups because off-screen CEF does not composite native dropdown
windows. Server owners can replace the client renderer while retaining the same normalized UI API.
Chained dialogs reuse the focused view for a short handoff window, keeping the dimmed backdrop
continuous while a server resource prepares the next menu.

It depends only on `hmp-lib`. Character, inventory and other domain screens remain resource-owned.

## Server usage

```js
const UI = Imports.get("hmp-ui");

UI.notify(player, {
    title: "Owl Post",
    description: "A new letter has arrived.",
    tone: "success",
});

const answer = await UI.alert(player, {
    title: "Delete this character?",
    content: "This action cannot be undone.",
    confirmLabel: "Delete",
    cancel: true,
});

if (answer !== "confirm") return;
```

Input dialogs return a keyed object rather than a positional array:

```js
const values = await UI.input(player, {
    title: "List an item",
    fields: [
        { name: "price", label: "Price", type: "number", min: 1, required: true },
        { name: "note", label: "Description", type: "textarea" },
    ],
});

if (values) console.log(values.price, values.note);
```

`range` fields render as a slider with its value beside it. They require `min` and `max`, and take an
optional `step` (also honoured by `number` fields) and a short `unit` label. Submitted values must land
on a step from `min`.

An input dialog opens in its first field, and Enter in any one-line field submits it.

The dialog checks `required`, `min`, `max` and `step` before it submits. A field that fails shows the
reason under it and takes focus, and the dialog stays open until the player fixes it. Off-screen CEF does
not draw the browser's own validation bubble, so the page never relies on it.

Pass an `onChange` handler to hear edits while the dialog is still open. `number`, `range`, `checkbox`
and `select` fields report as they change, a dragged slider at most every 100 ms with its final value
always sent. Text fields only report on submit. Each value is validated against its field before your
handler sees it. The dialog still resolves with the full result on submit, or `null` on cancel, which is
where a tuning screen puts its original values back:

```js
const before = { speed: config.speed };
const values = await UI.input(player, {
    title: "Tune the snitch",
    fields: [{ name: "speed", label: "Speed", type: "range", min: 200, max: 3000, step: 50, default: config.speed, unit: "cm/s" }],
}, {
    onChange: (name, value) => { config[name] = value; },
});
if (!values) Object.assign(config, before);
```

Pre-filtered catalogs can use the same select contract with client-side search. A dialog accepts at most
192 options per select, and the complete request must remain below the safe event-payload budget. Resources
with larger catalogs should first collect a server-side search term, then offer the matching subset. The
submitted value must still be one of the exact options supplied and is revalidated on the server:

```js
const values = await UI.input(player, {
    title: "Give item",
    fields: [{
        name: "item",
        label: "Item",
        type: "select",
        searchable: true,
        required: true,
        options: matchingItems.slice(0, 32).map((item) => ({
            label: item.label,
            value: item.name,
            description: item.category,
        })),
    }],
});
```

Context menus return only an offered option ID. The server revalidates the response against the exact request, rejecting invented and disabled options:

```js
const choice = await UI.context(player, {
    title: "Potion station",
    options: [
        {
            id: "brew",
            title: "Brew potion",
            description: "Uses the selected recipe.",
            icon: "fw://resources/my-potions/icons/cauldron.png",
        },
        { id: "collect", title: "Collect ingredients" },
    ],
});
```

Context icons are optional absolute `http` or `https` URLs. Unsafe schemes are discarded before
the menu reaches the browser view.

Progress resolves `true` after its duration and `false` when cancelled, closed, timed out or disconnected:

```js
if (await UI.progress(player, { label: "Brewing Wiggenweld…", duration: 5000, canCancel: true })) {
    // Apply the server-side result now.
}
```

### Contest strip

A contest strip is a thin bar at the bottom of the screen for a two-sided struggle, such as a wand
clash: the viewer's name on the left, the opponent's on the right, a tug bar between them, and under it
a key hint or the result. It never takes focus or the pointer, so the game keeps its controls, and it
sits under the dimmed overlay of any dialog that opens meanwhile. Each
update moves the bar with a short transition (none for players who ask for reduced motion), and the
strip closes itself after `timeoutMs` without one, so a resource that stops updating leaves nothing on
screen. `close(player)` leaves it alone; `contest(player, null)` closes it.

```js
UI.contest(player, {
    title: "Wand clash",
    left: "Poppy Sweeting",   // always the player who sees it
    right: "Natsai Onai",
    value: 0.62,              // how far the left side leads, 0-1
    key: "e",                 // shown by the player's keyboard layout (Key.getLabel)
    hint: "Press to push",
});
UI.contest(player, { left: "Poppy Sweeting", right: "Natsai Onai", value: 1, result: "won" });
UI.contest(player, null);
```

`result` (`"won"`, `"lost"` or `"draw"`) shows the outcome in words, with an optional `detail` line,
and closes the strip after 4 s by default; without a result it closes after 10 s with no update. The
strip names its key by the player's own layout, so a resource passes the key as `Key.bind` names it,
never a letter it guessed. `?dev=contest` on the bundled page previews it.

## Client usage

Client resources receive the same export names and promise shapes through `Imports.get("hmp-ui")`. This is useful for presentation-only flows; authoritative decisions should originate on the server.

## World text fonts

`hmp-ui` registers the Arcanum fonts it already ships for the game's world text, so any resource can draw a
server `TextLabel` in them. Each client registers them once, when the server says so:

| Family | Font | Use |
|---|---|---|
| `arcanum-display` | Cinzel | Titles and short signs. Its `{b}` face is synthesized. |
| `arcanum-body` | Spectral, with SemiBold as its `{b}` face | Reading text. |

```js
const UI = Imports.get("hmp-ui");

TextLabel.create(x, y, z, "The Three Broomsticks", {
    font: UI.fonts().display,
    fontSize: 28,
});
```

`fonts()` returns both family names, or `""` for both when `worldFonts` is off, which draws in the game's
font. A label that names a family a client never registered also draws in the game's font, so labels stay
readable on any host. Nothing changes on screen until a label asks for a family.

`worldFonts` in `data/hmp-ui.json` (or `HMP_UI_WORLD_FONTS`) is on by default. Turned off, clients register
nothing; a client that already registered them keeps them until it leaves, because the game has no way to
drop a family. `Fonts` needs HogwartsMP `1.14` or newer; an older host registers nothing. The client's
`status().worldFonts` lists the families it registered.

## Contract and safety

- All rendered text is plain text, length-limited and control-character cleaned.
- One player can have multiple server requests pending, but the client presents them sequentially.
- Every response carries an opaque request ID and is accepted only from its intended player.
- Input values and context selections are validated again on the server, live edits included.
- Timeouts and disconnects settle Promises rather than leaving gameplay coroutines hanging. A request that
  times out also leaves the player's screen, so the requests queued behind it are shown.
- A full `close(player)` settles and clears that player's outstanding requests.

## Exports

- `notify(player?, notification)`
- `alert(player?, dialog)`
- `input(player?, dialog, options?)`
- `context(player?, menu)`
- `progress(player?, progress)`
- `contest(player?, contest | null)`
- `close(player?, reason?)`
- `status()`
- `fonts()` (server): the world text font families, see [World text fonts](#world-text-fonts)

Server exports take a player first. Client exports omit it.
