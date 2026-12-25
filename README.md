# HMP Foundations

HMP Foundations is a set of thirty server resources for [ArcaneMP](https://arcane.mp), the multiplayer mod for
Hogwarts Legacy. It gives a server accounts, characters, inventory, money, jobs, houses, spells, administration
and more, so you can build your own gameplay on top instead of starting from zero.

The resources share the `hmp-` prefix, are built and tested together, and release under one version. Each one can
also be used without the full pack, as long as the resources it depends on are installed.

| I want to | Start here |
|---|---|
| Install Foundations on a server | [Installation guide](INSTALL.md) and [database setup](DATABASE.md) |
| See which versions work together | [Compatibility](COMPATIBILITY.md) |
| Configure it | [Example configuration](examples/config) and the README of each resource |
| Add ready-made games | [Gamemodes](#gamemodes) |
| Write my own resource | [Building on Foundations](#building-on-foundations) and the [ArcaneMP docs](https://docs.arcane.mp) |
| Update an existing server | [Upgrade steps](INSTALL.md#upgrade-and-rollback) and the [changelog](CHANGELOG.md) |

## Installing

You need an ArcaneMP dedicated server on Windows x64 or Linux x86-64, and MySQL 8 or MariaDB 10.6 or newer.

1. Download `hmp-foundations-v<version>.zip` from the
   [latest release](https://github.com/arcane-mp/foundations/releases/latest).
2. Copy the `hmp-*` directories from its `resources` directory into the server's `resources` directory.
3. Copy `examples/config/data` into the server's `data` directory and enter your database details.
4. Start the server. Foundations creates and updates its own tables.

Release archives are already built, so a server does not need Node.js, npm or this repository. The
[installation guide](INSTALL.md) covers each step, the first start and troubleshooting.

## Resources

### Base

| Resource | Purpose |
|---|---|
| [`hmp-mysql`](resources/hmp-mysql) | Pooled, promise-based MySQL and MariaDB access. |
| [`hmp-lib`](resources/hmp-lib) | Shared utilities: commands, validation, targeting, shortcuts, input ownership, localization and logging. |
| [`hmp-core`](resources/hmp-core) | Persistent accounts, identity links, characters, groups and metadata. |
| [`hmp-ui`](resources/hmp-ui) | Notifications, dialogs, context menus, input and progress. |
| [`hmp-audio`](resources/hmp-audio) | Game sound playback with aliases, audience helpers and shared soundbanks. |
| [`hmp-webhooks`](resources/hmp-webhooks) | Named webhook destinations with queued delivery, retries and optional gameplay events. |

### Players and characters

| Resource | Purpose |
|---|---|
| [`hmp-characters`](resources/hmp-characters) | Character creation, selection and appearance. |
| [`hmp-spawn`](resources/hmp-spawn) | Spawn selection and the last location of each character. |
| [`hmp-houses`](resources/hmp-houses) | Character houses, matching robes and crests, and an audited House Cup ledger. |
| [`hmp-inventory`](resources/hmp-inventory) | Custom item slots, safe container transfers and one view of the game's own items. |
| [`hmp-spells`](resources/hmp-spells) | Spell grants per character, group rules, bonus loadouts and cast events. |
| [`hmp-progression`](resources/hmp-progression) | Experience, levels, talent points, managed talents and rewards. |
| [`hmp-emotes`](resources/hmp-emotes) | Synchronized emotes with favorites and a replaceable picker. |
| [`hmp-beasts`](resources/hmp-beasts) | Beast bags kept across reconnects, and a `/beasts` menu to rename or free them. |

### World

| Resource | Purpose |
|---|---|
| [`hmp-world`](resources/hmp-world) | Weather, time, season, mount boundaries, ambient population and native encounters. |
| [`hmp-worldstate`](resources/hmp-worldstate) | Saved world changes, such as objects repaired with Reparo, and a keyed store for other systems. |
| [`hmp-interact`](resources/hmp-interact) | World zones, prompts, requirements and interaction handlers. |
| [`hmp-doors`](resources/hmp-doors) | Door and lock access by group or character. |
| [`hmp-blips`](resources/hmp-blips) | Markers for the map, minimap and compass, search areas and player tracking. |
| [`hmp-loot`](resources/hmp-loot) | Chests, moonstones and foragables placed by the server, with respawns. |
| [`hmp-npcs`](resources/hmp-npcs) | A verified enemy catalog, and NPC spawning that cleans up after itself. |
| [`hmp-express`](resources/hmp-express) | The Hogwarts Express on a timetable, with stops, dwell times and speeds. |

### Economy

| Resource | Purpose |
|---|---|
| [`hmp-banking`](resources/hmp-banking) | Character and organization accounts, cash exchange, transfers and an audited ledger. |
| [`hmp-shops`](resources/hmp-shops) | Shop catalogs, Galleons, saved stock and audited buying and selling. |
| [`hmp-jobs`](resources/hmp-jobs) | Employment, grades, duty, permissions, management and payroll. |
| [`hmp-business`](resources/hmp-business) | Player-run businesses with their own prices, stock, staff and books. |

### Activities, PvP and administration

| Resource | Purpose |
|---|---|
| [`hmp-activities`](resources/hmp-activities) | Group finding, roles and teams, readiness and activity sessions. |
| [`hmp-pvp`](resources/hmp-pvp) | PvP rules that several resources can add to, and a server-wide lethal mode. |
| [`hmp-duels`](resources/hmp-duels) | Consensual, non-lethal wizard duels with a ranking. |
| [`hmp-admin`](resources/hmp-admin) | Moderation, corrective actions and recovery tools by capability, with an audit history. |

## Gamemodes

Gamemodes are complete games built on Foundations. They are optional and ship in their own archive,
`hmp-gamemodes-v<version>.zip`, which must have the same version as the core pack. See the
[gamemodes guide](gamemodes/README.md) to install them.

| Gamemode | What it is |
|---|---|
| [`hmp-quidditch`](gamemodes/resources/hmp-quidditch) | Quidditch matches with house lineups, practice and Snitch hunts. |
| [`hmp-racing`](gamemodes/resources/hmp-racing) | Broom races with courses built in game, laps and track records. |
| [`hmp-expeditions`](gamemodes/resources/hmp-expeditions) | A party fights through stages of enemies to a final boss. |
| [`hmp-gauntlet`](gamemodes/resources/hmp-gauntlet) | A party survives waves of enemies for a place on the leaderboard. |
| [`hmp-housewars`](gamemodes/resources/hmp-housewars) | Houses fight non-lethal elimination rounds for House Cup points. |

## Building on Foundations

Keep your own gameplay in separate resources, so that you can update Foundations without losing your changes.
Declare the resources you need under `mafiahub.resourceDependencies` in your `package.json`, with the version of
the pack you installed, and use their exports:

```js
const UI = Imports.get("hmp-ui");

UI.notify(player, {
    title: "Owl Post",
    description: "A new letter has arrived.",
    tone: "success",
});
```

Every resource documents its exports, events and configuration in its own README, with types in `types.d.ts`. For
the scripting API itself, read the [ArcaneMP docs](https://docs.arcane.mp).

## Development

You need Node.js 22 or newer to build Foundations.

```sh
npm ci
npm test
npm run verify
```

`npm run verify` runs the release checks, tests, type checks, builds and bundle tests, then writes the packs to
`build/hmp-foundations` and `build/hmp-gamemodes`.

- Resources are strict TypeScript in `server/`, `client/` and `shared/`. Unit tests run the source with `tsx`,
  and smoke tests run the built bundles.
- Builds go to `dist/`: CommonJS for the server and IIFE for the client, with dependencies bundled in.
- A manifest lists its scripts in `mafiahub.serverScripts` and `mafiahub.clientScripts`, and everything the client
  downloads in `mafiahub.files`. Paths are relative to the resource and point at built files:

```json
"mafiahub": {
  "serverScripts": ["dist/server.js"],
  "clientScripts": ["dist/client.js"],
  "files": ["dist/client.js", "dist/index.html", "dist/fonts/**", "dist/icons/**"]
}
```

Do not use `dist/**` or `dist/*.js` in `files`, because that would also send the server bundle to players. Client
pages load their assets from `fw://resources/<resource>/<file>`.

The workflows also publish the pack as a container image, with `edge` built from `main` and one tag per release. It
only holds files for building a server image and does not run by itself. Server owners should use the release ZIP.

## Contributing

Bug reports and pull requests are welcome. Before you open a pull request, run `npm run verify` and describe the
change under `Unreleased` in the [changelog](CHANGELOG.md). Contributions are made under the [license](#license) of this repository. The
[beta testing guide](BETA_TESTING.md) lists what to try in game and what to put in a report.

For help, join the [ArcaneMP Discord](https://discord.gg/RzqENjGe99).

## Versioning

The pack and every resource in it share one version, so install, upgrade and roll them back together. Before
`1.0.0`, a minor release may change APIs, configuration or the database, and patch releases are meant to stay
compatible. See the [version policy](COMPATIBILITY.md#version-policy).

## License

HMP Foundations is available under the [MafiaHub OSS license v2](LICENSE). You do not need to ask for permission:

- You can use it on public and private servers, including servers that make money.
- You can change it, translate it and share your version for free. Keep the copyright notice and the license with it.
- You cannot sell it, even if you changed or translated it.
- Resources you write yourself on top of Foundations are yours, and you can sell them.

The ArcaneMP client and server and the [MafiaHub Framework](https://github.com/MafiaHub/Framework) are separate
projects with their own licenses. The Cinzel and Spectral fonts stay under the
[SIL Open Font License](https://openfontlicense.org).

### Server monetization

You choose how to monetize your server, and running Foundations on it needs no extra permission. The
[ArcaneMP terms](https://arcane.mp/terms) still apply to every server:

- Never give access to Warner Bros. content in exchange for a payment, whether you sell it or offer it as a
  reward for a donation or subscription. A cat or hippogriff companion model from Hogwarts Legacy is one example.
- You can sell or reward original content, such as a companion you designed yourself and deliver through a
  server-streamed mod.

The Foundations license covers the code in this repository only. It gives no rights to Hogwarts Legacy or the Wizarding
World. If this section and the terms ever differ, follow the terms.
