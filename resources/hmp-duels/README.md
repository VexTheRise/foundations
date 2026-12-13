# hmp-duels

`hmp-duels` is Foundations's consensual, non-lethal one-on-one wizard duel resource. A challenge is a
private `hmp-activities` invitation; accepting creates an exclusive two-player session scoped to the
same game area and virtual world. Its `hmp-pvp` rule governs only that agreed pair, leaving other PvP
resources to own their own matches or zones.

An accepted duel is a host pair override (`Pvp.setPair`): peaceful through the countdown, then hostile
with lock-on and a kneel finish, whatever the server's own PvP rules say. The host decides who may hurt
whom for both clients, and natural health recovery is held off for the fight. When the duel ends the
override is cleared and the two return to the server's own rules.

The duel rule has higher priority than `hmp-pvp`'s open-world lethal fallback, so participants remain
floored and kneel-finished even while staff have lethal mode on for everyone else. Each hit is floored at
`koHp` on the victim's live health. The victim's own client kneels on the finishing hit and the host
reports it as `pvpDefeat`, which ends the duel; nothing trusts the server's possibly stale vitals report.
The client only presents the countdown, the opponent's health meter and the result, and holds dodge
off when the duel's rule says so.

The loser's kneel lasts as long as the server's PvP rules say (`kneelSeconds`, 4 s by default) and ends
by itself. On a server whose rules hold kneels (`kneelSeconds: 0`, down until `player.endKneel`), the duel
stands its loser up 4 s after the knock-out, or at once if `hmp-duels` stops first. This needs HogwartsMP
`1.10` or newer for `kneelSeconds` and `player.endKneel`; an older host's kneel always ends by itself.

`cosmeticGear: true` in `data/hmp-duels.json` (default `false`) makes both duelists' worn gear cosmetic
for the duel: from the countdown on, its Offense, Defense and Cooldown and its traits count for nothing,
as if neither wore any. However the duel ends (a knock-out, a forfeit, a death, a disconnect or
`hmp-duels` stopping), each player gets back the gear rules they had before it. This needs HogwartsMP
`1.10` or newer for `player.setGearStatMultiplier` and `player.setGearTraits`; an older host ignores the
option and worn gear counts as usual.

`dodge: false` (default `true`) keeps both duelists from dodging for the duel: from the countdown on, the
dodge button does nothing, covering the roll, the combat dodge and the Swift dash. Each duelist's client
takes it as `hmp-duels`'s own hold, so holds other resources take are left alone, and however the duel
ends each player can dodge again. This needs HogwartsMP `1.11` or newer for `LocalPlayer.setDodgeEnabled`;
on an older host duelists can still dodge, and each client logs one warning.

`resetCooldowns` (default `true`) ends both duelists' spell cooldowns as the fight starts, after the
countdown, so a spell cast before it carries no cooldown into the fight. It is on by default, so a server on
ArcaneMP `1.18` or newer with `hmp-spells` running gets it without changing anything: each duelist's own client is
sent 0, through `hmp-spells`'s `clearCooldowns`, for every spell on their saved loadouts and every defined spell
they may cast. That ends the game's own cooldowns from their casts before the fight, and any cooldown a resource set
straight through `player.setSpellCooldown`; a cooldown another resource set through `hmp-spells` (a penalty, say)
stands, and the client is sent what is left of it. A spell on no saved loadout keeps its cooldown. This needs
`player.setSpellCooldown` (ArcaneMP `1.18`) and a running `hmp-spells`, which `hmp-duels` does not require; without
either, cooldowns run on into the fight as before. `false` leaves them alone on every host.

Commands (a player id takes a `#`, as in `/duel #5`):

```text
/duel <#playerId|exact nickname>
/duel accept
/duel decline
/duel cancel
/duel forfeit
/duel status
/duel rank [#playerId|nickname]
/duel top
/duel history [#playerId|nickname]
```

A player may send three challenges in 30 seconds, since each one puts a prompt on the target's screen.

`rank`, `top` and `history` share one bucket of five queries per player in five seconds, so a player
cannot spam database reads from chat.

## Wand clashes

A wand clash is the duel's second mode: the game's own wand link (`WandLink`), where two players' beams
lock and meet at a clash point between their wands. The beams, the clips and the sound are the game's;
`hmp-duels` referees the contest.

```text
/clash <#playerId|exact nickname>
/clash accept [#playerId|nickname]
/clash decline [#playerId|nickname]
/clash cancel
/clash forfeit
/clash status
```

An offer is a private `hmp-activities` invitation, as a duel's challenge is, in its own exclusive
`duel:clash` activity scoped to the same game area and virtual world, so nobody is in a duel and a
clash at once. Neither the challenger nor the target may be in any other activity. The server checks both players again when the target accepts: both connected and up,
neither already in a wand link or resting from the last clash, in the same game area and virtual world,
and between 1.5 m (the game's own minimum) and `maxDistance` apart. Then it starts the link, and both
players face each other while the beams reach out. If the check fails after the target accepted, the
waiting challenger is told why too.

A player with several offers answers one by naming its challenger (`/clash accept <player>`), or the
newest without a name. A challenger may make three offers in 30 seconds, and one whose offer was
declined or left to expire waits 30 seconds before offering that player again.

Once the beams meet (about 3.7 s later), each press of the push key (`E` by default) moves the clash
point toward the opponent. The client sends only the press; the server drops presses closer together
than `minPushIntervalMs` and presses before the beams meet, moves the link's clash point itself, and
reads the winner off it: the first player to drive it all the way to the other's wand, `pushesToWin`
presses ahead of them from the middle, wins. Nothing a client sends can name a winner. A clash whose
beams have not met after `connectTimeoutSeconds` is called off; one still undecided after `maxSeconds`
is a draw.

Each player sees the clash on `hmp-ui`'s contest strip at the bottom of the screen: their own name on
the left, the opponent's on the right, the clash point as a tug bar between them, and under it the push
key, named by the player's own keyboard layout, or the result and the health it cost. The server drives
the strip (at most ten updates a second while presses land) and it closes itself after the result.

On ArcaneMP `1.18` or newer the push key is a **Push in a wand clash** row of the game's Controls page
(group **Duels**), through `hmp-lib`'s shortcuts. The server sends each client its `pushKey` when the
client is ready, and the row's default is that key from the first join. While clashes are off
(`clash.enabled` false, or no `WandLink`) there is no row. A player who rebinds it there pushes with their
own key, which the game keeps on that machine, not with the account. A rebind raises no event, so at each
clash's start the client reads the key it is on and, when it differs from `pushKey`, tells the server,
whose strip then shows that key to that player only. When the row sits on no key `Key.bind` can name, the
strip shows no key and says to bind one under Controls. The server takes a key name of at most 24
letters, digits or underscores, a few times a clash; it changes nothing but the strip, and a press counts
the same whichever key sent it. An older host binds `pushKey` through `Key.bind` for each clash and lets
it go when the clash ends, as before.

The winner's beam surges into the loser, who loses `loserHealthShare` of their maximum health (a quarter
by default) but never the last point of it: the clash is never lethal. When the clash was pushed out,
with beams that met, both are then stunned for `stunSeconds`: the server holds each where they stand
(`player.hold`, which also ends by itself), and each client stops its own input
(`LocalPlayer.stopPlayerInput`) until the server lets go. The host has no stun of its own, so this is
the closest it offers. A stunned player cannot defend themselves, so an `hmp-pvp` rule refuses every
other player's hit on them, and theirs on anyone, until the stun ends; the game's creatures, falls and
the rest still apply, so a stun is no shelter from the world. The health comes from `Pvp.getVitals`: a
reading older than 1.5 s is logged, and the clash never sets more than the latest health it knows, so a
stale reading cannot heal. `/clash forfeit` hands the win to the opponent with the same health cost, but
stuns nobody, so two players cannot offer and forfeit at once to buy themselves the stun's protection. A
player who leaves or falls mid-clash loses it, without further health loss or stun; when the game ends
the link first, the decision waits a tick for hmp-duels' own disconnect or death event. After any clash
whose beams met, or that has a winner (a forfeit, a departure or a fall before the beams meet included),
both characters rest `cooldownSeconds` before another. The rest belongs to the character the clash began
with, so quitting and coming back does not skip it. Stopping `hmp-duels` lets every link go and every
stunned player up.

Every clash with a winner raises `hmp:duels:clashed` on the server, with both player and character ids,
the reason (`push`, `forfeit`, `disconnect` or `died`), the health the loser lost, the presses counted
for each side and how long the beams were locked. Draws and called-off clashes raise nothing.

```js
Events.on("hmp:duels:clashed", ({ winnerPlayerId, loserPlayerId, reason, healthLost }) => { /* ... */ });
const clash = Imports.get("hmp-duels").clash;
await clash.challenge(player, target); // then clash.accept(target)
clash.cooldown(player); // seconds before this player's character may clash again
```

`clash` in `data/hmp-duels.json` (all optional):

```json
{
  "clash": {
    "enabled": true,
    "command": "clash",
    "maxDistance": 1200,
    "pushesToWin": 30,
    "minPushIntervalMs": 75,
    "connectTimeoutSeconds": 10,
    "maxSeconds": 120,
    "loserHealthShare": 0.25,
    "stunSeconds": 4,
    "cooldownSeconds": 300,
    "pushKey": "e"
  }
}
```

`maxDistance` is in centimetres. `enabled: false` registers no clash activity and leaves `/clash` to
other resources. `command` must differ from the duel's. A value out of range stops the resource at startup. The mode needs HogwartsMP `1.9` or
newer for `WandLink`; on an older host it stays off, the server logs one warning, `/clash` says so,
and duels work as before.

## Ranking

Every duel that began and has a winner is recorded against both duelists' characters, and the ones that
end the configured ways after the fight starts move an Elo rating. The characters are captured as the
countdown starts, so a duelist who leaves or switches character mid-duel still answers for that duel.
Ratings live in `hmp_duel_ratings` and every recorded duel in `hmp_duel_matches`, both created by
`hmp-duels`'s own migration. hmp-core soft-deletes characters: a deleted character keeps its row, but
drops out of `rank`, `top` and `history`, while its opponent's history keeps the duel.

- A character starts at `initialRating` (1000). Even ratings move by half of K; an upset moves more than
  an expected win, a win always gains at least one point, and no loss takes a rating below `floor`.
- During a character's first `provisionalMatches` duels it moves by `provisionalKFactor` (48), then by
  `kFactor` (32). Each side uses its own K.
- Only the endings in `ratedReasons` count: a knock-out, a forfeit or a disconnect by default. A duel
  that ends another way (`died`, unless listed) is kept in the history, unrated. A duel finished before
  the countdown ends is unrated, as is one that ends any way but a knock-out within
  `minimumFightSeconds` (3 s) of the fight starting; a quick forfeit or quitting the game cannot buy
  a free win. A duelist who cancels a begun duel through `/activities cancel` forfeits it.
- Two characters who duel each other more than `repeatLimit` rated times within `repeatWindowMinutes`
  play the rest unrated. The same count applies to the two accounts, stored as low and high account ids
  on the match row, so rotating characters does not reset it. `repeatLimit: 0` turns this off. The limit
  is a rolling window: after `repeatWindowMinutes` the pair can rate duels again.
- `dailyPairLimit` caps rated duels for one pair at 10 in 24 hours, character pair and account pair
  alike, so a pair cannot trade 72 wins a day by waiting out each hour. `dailyPairLimit: 0` turns it off.
- A character takes a rank after `minimumMatches` rated duels; ties share a rank. Only active characters
  appear in `rank`, `top` and `history`.
- A duelist without a loaded character fights as before, and the duel is not recorded.

After each recorded duel both duelists see their new rating (or why it was unrated), and the server raises
`hmp:duels:rated` with the match, both player ids and the reason it was left unrated, if it was. A player id
is nulled once that player no longer holds the character that fought: trust the match's character ids.

```js
Events.on("hmp:duels:rated", ({ match, winnerPlayerId, unrated }) => { /* ... */ });
```

The `ranking` export reads the same data for other resources:

```js
const ranking = Imports.get("hmp-duels").ranking;
await ranking.standing(characterId); // { rating, wins, losses, streak, bestStreak, rank, ... }
await ranking.leaderboard(10);
await ranking.history(characterId, 5);
```

`ranking` in `data/hmp-duels.json` (all optional):

```json
{
  "ranking": {
    "enabled": true,
    "initialRating": 1000,
    "kFactor": 32,
    "provisionalKFactor": 48,
    "provisionalMatches": 10,
    "floor": 100,
    "ratedReasons": ["ko", "forfeit", "disconnect"],
    "repeatLimit": 3,
    "repeatWindowMinutes": 60,
    "dailyPairLimit": 10,
    "minimumFightSeconds": 3,
    "leaderboardSize": 10,
    "minimumMatches": 1
  }
}
```

`enabled: false` records nothing, creates no tables, imports no `hmp-mysql` at runtime and answers the
ranking commands with an error. The resource manifest still declares `hmp-mysql` as a dependency, as
`hmp-core` and the rest of the pack do, so a database is required to load this pack. A value out of range
stops the resource at startup, as `hmp-duels`'s other settings do.

Challenge consent uses `hmp-ui`, whose bundled Arcanum renderer remains the default and whose external
renderer contract lets server owners replace the presentation. Input focus and control ownership are
therefore handled by `hmp-ui`/`hmp-lib`, not by duel-specific browser code.

The activity session owns exclusivity, invitation expiry, location compatibility, and disconnect
cleanup. This prevents one challenger from reserving several opponents or an old acceptance from
overwriting a newer duel pair.
