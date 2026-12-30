import assert = require("node:assert");
import configModule = require("../server/config");
import serviceModule = require("../server/service");
import clientModule = require("../client/service");

const { normalizeConfig } = configModule;
const { createWorldService } = serviceModule;
const { createWorldClient, parsePolicy } = clientModule;

const config = normalizeConfig({
    environment: {
        weather: "Clear",
        time: { hour: 9, minute: 15, second: 30, scale: 2 },
        date: { day: 1, month: 9, year: 0 },
        season: "autumn",
    },
    policy: { removeBoundaryVolumes: true, ambientPopulation: false },
});
assert.strictEqual(config.environment.season, "autumn");
assert.strictEqual(config.policy.encounters, "suppressed");
assert.strictEqual(config.policy.playerCollision, false);
assert.strictEqual(config.policy.fastTravel, true);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, fastTravel: "no" } }), /fastTravel must be a boolean/);
assert.strictEqual(config.policy.keepHealthOnTravel, false);
assert.strictEqual(config.policy.jump, true);
assert.strictEqual(config.policy.sprint, true);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, jump: "off" } }), /jump must be a boolean/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, keepHealthOnTravel: 1 } }), /keepHealthOnTravel must be a boolean/);
assert.deepStrictEqual(config.policy.population, { density: 1, exclusions: { names: [], types: [] } }, "the game's own crowd by default");
const thinned = normalizeConfig({ ...config, policy: { ...config.policy, population: { density: 0.25, exclusions: { types: ["vendors", "vendors", "T3Student"], names: [" FatLady "] } } } });
assert.deepStrictEqual(thinned.policy.population, { density: 0.25, exclusions: { names: ["FatLady"], types: ["vendors", "T3Student"] } });
assert.deepStrictEqual(normalizeConfig({ ...config, policy: { ...config.policy, population: { exclusions: {} } } }).policy.population, { density: 1, exclusions: { names: [], types: [] } });
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, population: { density: 1.5 } } }), /population\.density must be a number from 0 to 1/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, population: { exclusions: { types: ["Shopkeeper"] } } } }), /unknown type 'Shopkeeper'/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, population: { exclusions: { names: "FatLady" } } } }), /names must be an array/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, population: 0.5 } }), /population must be an object/);
assert.strictEqual(normalizeConfig({ ...config, policy: { ...config.policy, encounters: "server" } }).policy.encounters, "server");
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, encounters: "native" } }), /"suppressed" or "server"/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, removeBoundaryVolumes: "yes" } }), /boolean/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, playerCollision: "yes" } }), /playerCollision must be a boolean/);
assert.deepStrictEqual(config.policy.sanctuaryStations, { planter: true, potionStation: true, loom: true }, "the game's own stations by default");
assert.deepStrictEqual(normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: { loom: false } } }).policy.sanctuaryStations, { planter: true, potionStation: true, loom: false });
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: { cauldron: false } } }), /unknown station 'cauldron'/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: { planter: "off" } } }), /sanctuaryStations\.planter must be a boolean/);
assert.throws(() => normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: false } }), /sanctuaryStations must be an object/);
assert.throws(() => normalizeConfig({ ...config, environment: { ...config.environment, time: { ...config.environment.time, hour: 24 } } }), /0 to 23/);

const nativeCalls: Array<[string, ...unknown[]]> = [];
let environmentState = {
    weather: "Default_PHY", hour: 12, minute: 0, second: 0, day: 1, month: 1, year: 0,
    season: 0 as 0 | 1 | 2 | 3, timeScale: 1, revision: 0,
};
const native = {
    get weather() { return environmentState.weather; },
    get hour() { return environmentState.hour; },
    get minute() { return environmentState.minute; },
    get second() { return environmentState.second; },
    get day() { return environmentState.day; },
    get month() { return environmentState.month; },
    get year() { return environmentState.year; },
    get season() { return environmentState.season; },
    get timeScale() { return environmentState.timeScale; },
    get revision() { return environmentState.revision; },
    setWeather(value: string) { nativeCalls.push(["weather", value]); environmentState.weather = value; environmentState.revision++; return true; },
    setTime(hour: number, minute: number, second = 0) { nativeCalls.push(["time", hour, minute, second]); Object.assign(environmentState, { hour, minute, second }); environmentState.revision++; return true; },
    setDate(day: number, month: number, year = 0) { nativeCalls.push(["date", day, month, year]); Object.assign(environmentState, { day, month, year }); environmentState.revision++; return true; },
    setSeason(season: number) { nativeCalls.push(["season", season]); environmentState.season = season as 0 | 1 | 2 | 3; environmentState.revision++; return true; },
    setTimeScale(scale: number) { nativeCalls.push(["scale", scale]); environmentState.timeScale = scale; environmentState.revision++; return true; },
    setEncounterPolicy(policy: string) { nativeCalls.push(["encounters", policy]); return true; },
    setPlayerCollision(on: boolean) { nativeCalls.push(["collision", on]); return true; },
};
const players = [{ id: 4, nickname: "Tester", connected: true, emitted: [] as unknown[], emit(name: string, payload?: unknown) { this.emitted.push({ name, payload }); } }];
const broadcasts: Array<{ name: string; payload: unknown }> = [];
const service = createWorldService({ config, native, players: () => players, events: { emitAllClients: (name, payload) => broadcasts.push({ name, payload }) } });
assert.deepStrictEqual(nativeCalls.map(([name]) => name), ["scale", "weather", "date", "season", "time", "scale", "encounters", "collision"]);
assert.deepStrictEqual(nativeCalls.slice(-2), [["encounters", "suppressed"], ["collision", false]]);
assert.strictEqual(service.environment.state()?.weather, "Clear");
assert.strictEqual(service.environment.state()?.season, 2);
assert.strictEqual(service.policy.sync(players[0]), 1);
assert.strictEqual(players[0].emitted.length, 1);
// Clients apply only what they own; encounters stay on the server.
assert.deepStrictEqual(JSON.parse(String((players[0].emitted[0] as { payload: unknown }).payload)), { contract: "hmp.world.policy/v4", removeBoundaryVolumes: true, ambientPopulation: false, jump: true, sprint: true, population: { density: 1, exclusions: { names: [], types: [] } } });
service.policy.set({ encounters: "server" });
assert.strictEqual(service.policy.current().encounters, "server");
assert.deepStrictEqual(nativeCalls.at(-1), ["encounters", "server"]);
assert.strictEqual(broadcasts.length, 1);
assert.throws(() => service.policy.set({ encounters: "native" as never }), /"suppressed" or "server"/);
const encounterCalls = () => nativeCalls.filter(([name]) => name === "encounters").length;
const encountersBefore = encounterCalls();
service.policy.set({ removeBoundaryVolumes: false });
assert.strictEqual(encounterCalls(), encountersBefore);
service.policy.reset();
assert.strictEqual(service.policy.current().encounters, "suppressed");
assert.deepStrictEqual(nativeCalls.at(-1), ["encounters", "suppressed"]);
assert.strictEqual(broadcasts.length, 3);
service.policy.set({ playerCollision: true });
assert.deepStrictEqual(nativeCalls.at(-1), ["collision", true]);
// The host applies player collision for every client, like encounters.
assert.ok(!("playerCollision" in JSON.parse(String(broadcasts.at(-1)?.payload))));
assert.throws(() => service.policy.set({ playerCollision: "yes" as never }), /playerCollision must be a boolean/);
service.policy.reset();
assert.deepStrictEqual(nativeCalls.at(-1), ["collision", false]);
// Jump and sprint are each client's own hold, so they ride the client policy.
service.policy.set({ jump: false, sprint: false });
assert.deepStrictEqual(JSON.parse(String(broadcasts.at(-1)?.payload)), { contract: "hmp.world.policy/v4", removeBoundaryVolumes: true, ambientPopulation: false, jump: false, sprint: false, population: { density: 1, exclusions: { names: [], types: [] } } });
assert.throws(() => service.policy.set({ sprint: "no" as never }), /sprint must be a boolean/);
service.policy.reset();
// The crowd rides the client policy too; a population patch merges, and exclusions replace both lists.
service.policy.set({ population: { exclusions: { types: ["vendors"], names: ["FatLady"] } } });
service.policy.set({ population: { density: 0.3 } });
assert.deepStrictEqual(JSON.parse(String(broadcasts.at(-1)?.payload)).population, { density: 0.3, exclusions: { names: ["FatLady"], types: ["vendors"] } });
service.policy.set({ population: { exclusions: { types: ["students"] } } });
assert.deepStrictEqual(service.policy.current().population, { density: 0.3, exclusions: { names: [], types: ["students"] } });
service.policy.current().population.exclusions.types.push("vendors");
assert.deepStrictEqual(service.policy.current().population.exclusions.types, ["students"], "current() is a copy");
assert.throws(() => service.policy.set({ population: { density: -1 } }), /world policy population\.density must be a number from 0 to 1/);
assert.throws(() => service.policy.set({ population: { exclusions: { types: ["Wizard" as never] } } }), /unknown type 'Wizard'/);
service.policy.reset();
assert.deepStrictEqual(service.policy.current().population, { density: 1, exclusions: { names: [], types: [] } });
service.environment.setSeason("winter");
assert.strictEqual(environmentState.season, 3);

// A host without World.setPlayerCollision still starts and keeps the policy; players walk through each other.
const callsBeforeOlderHost = nativeCalls.length;
const olderHost = createWorldService({
    config: normalizeConfig({ ...config, policy: { ...config.policy, playerCollision: true } }),
    native: Object.create(native, { setPlayerCollision: { value: undefined } }),
    players: () => players,
    events: { emitAllClients: () => {} },
});
assert.strictEqual(olderHost.policy.current().playerCollision, true);
assert.strictEqual(olderHost.policy.set({ playerCollision: false }).playerCollision, false);
assert.ok(!nativeCalls.slice(callsBeforeOlderHost).some(([name]) => name === "collision"));
olderHost.stop();

// Fast travel is held per connection, and a connection starts allowed, so only a refusal is sent on connect.
const travellers = [
    { id: 7, nickname: "Floo", connected: true, fastTravel: [] as boolean[], emit() {}, setFastTravelEnabled(on: boolean) { this.fastTravel.push(on); } },
    { id: 8, nickname: "OlderHost", connected: true, emit() {} },
    { id: 9, nickname: "Leaving", connected: true, emit() {}, setFastTravelEnabled() { throw new Error("Player is not connected"); } },
];
const traveller = travellers[0];
const travel = createWorldService({
    config: normalizeConfig({ ...config, policy: { ...config.policy, fastTravel: false } }),
    native,
    players: () => travellers,
    events: { emitAllClients: () => {} },
});
assert.deepStrictEqual(traveller.fastTravel, [false], "players already online when the resource starts are switched off");
travel.connect(traveller);
assert.deepStrictEqual(traveller.fastTravel, [false, false]);
travel.policy.set({ fastTravel: true });
assert.deepStrictEqual(traveller.fastTravel, [false, false, true]);
travel.connect(traveller);
travel.policy.set({ ambientPopulation: true });
assert.deepStrictEqual(traveller.fastTravel, [false, false, true], "an allowed connection and other policy changes send nothing");
assert.throws(() => travel.policy.set({ fastTravel: "no" as never }), /fastTravel must be a boolean/);
travel.policy.reset();
assert.deepStrictEqual(traveller.fastTravel.at(-1), false);
travel.stop();
assert.deepStrictEqual(traveller.fastTravel.at(-1), true, "stopping gives online players their fast travel back");
travel.connect(traveller);
assert.deepStrictEqual(traveller.fastTravel.length, 5);

// Keeping health over map loads is held per connection too, and a connection starts without it.
const delver = { id: 10, nickname: "Delver", connected: true, keepHealth: [] as boolean[], emit() {}, setKeepHealthOnTravel(on: boolean) { this.keepHealth.push(on); } };
const health = createWorldService({
    config,
    native,
    players: () => [delver, { id: 11, nickname: "OlderHost", connected: true, emit() {} }],
    events: { emitAllClients: () => {} },
});
health.connect(delver);
assert.deepStrictEqual(delver.keepHealth, [], "the default sends nothing");
health.policy.set({ keepHealthOnTravel: true });
health.connect(delver);
assert.deepStrictEqual(delver.keepHealth, [true, true]);
assert.throws(() => health.policy.set({ keepHealthOnTravel: 1 as never }), /keepHealthOnTravel must be a boolean/);
health.stop();
assert.deepStrictEqual(delver.keepHealth, [true, true, false], "stopping switches it off for those online");

// The Room of Requirement's stations are held by the host for every room and client; only the kinds that change are sent.
const stationCalls: Array<[boolean, string[]]> = [];
const sanctuary = { setNativeStations(enabled: boolean, types?: Array<"planter" | "potionStation" | "loom">) { stationCalls.push([enabled, [...(types || [])]]); } };
const stationBroadcasts: unknown[] = [];
const gameStations = createWorldService({ config, native, sanctuary, players: () => [], events: { emitAllClients: (_name, payload) => stationBroadcasts.push(payload) } });
assert.deepStrictEqual(stationCalls, [], "the game's own stations send nothing at start");
gameStations.policy.set({ sanctuaryStations: { loom: false, potionStation: false } });
assert.deepStrictEqual(stationCalls, [[false, ["potionStation", "loom"]]]);
assert.deepStrictEqual(gameStations.policy.current().sanctuaryStations, { planter: true, potionStation: false, loom: false });
gameStations.policy.set({ sanctuaryStations: { potionStation: true } });
assert.deepStrictEqual(stationCalls.at(-1), [true, ["potionStation"]], "a patch merges and sends only the change");
gameStations.policy.set({ jump: false });
assert.strictEqual(stationCalls.length, 2, "other policy changes send nothing");
assert.ok(!("sanctuaryStations" in JSON.parse(String(stationBroadcasts.at(-1)))), "clients are not sent the stations");
assert.throws(() => gameStations.policy.set({ sanctuaryStations: { loom: "no" as never } }), /sanctuaryStations\.loom must be a boolean/);
assert.throws(() => gameStations.policy.set({ sanctuaryStations: { bench: false } as never }), /unknown station 'bench'/);
gameStations.policy.reset();
assert.deepStrictEqual(stationCalls.at(-1), [true, ["loom"]]);
gameStations.stop();
assert.strictEqual(stationCalls.length, 3, "stopping at the game's own sends nothing");

stationCalls.length = 0;
const noPotting = createWorldService({ config: normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: { planter: false } } }), native, sanctuary, players: () => [], events: { emitAllClients: () => {} } });
assert.deepStrictEqual(stationCalls, [[false, ["planter"]]], "a configured kind goes off at start");
noPotting.stop();
assert.deepStrictEqual(stationCalls.at(-1), [true, ["planter"]], "stopping hands the stations back to the game");

// A host without Sanctuary.setNativeStations (before ArcaneMP 1.16) starts, keeps the policy and sends nothing.
for (const olderSanctuary of [null, {} as never]) {
    const olderStations = createWorldService({ config: normalizeConfig({ ...config, policy: { ...config.policy, sanctuaryStations: { loom: false } } }), native, sanctuary: olderSanctuary, players: () => [], events: { emitAllClients: () => {} } });
    assert.strictEqual(olderStations.policy.set({ sanctuaryStations: { planter: false } }).sanctuaryStations.planter, false);
    olderStations.stop();
}
assert.strictEqual(stationCalls.length, 2);

assert.strictEqual(parsePolicy("bad"), null);
assert.deepStrictEqual(parsePolicy(JSON.stringify(config.policy)), { removeBoundaryVolumes: true, ambientPopulation: false, jump: true, sprint: true, population: { density: 1, exclusions: { names: [], types: [] } } });
assert.strictEqual(parsePolicy({ removeBoundaryVolumes: true, ambientPopulation: false }), null, "a v2 policy carries no jump or sprint");
assert.strictEqual(parsePolicy({ removeBoundaryVolumes: true, ambientPopulation: false, jump: true, sprint: true }), null, "a v3 policy carries no population");
assert.strictEqual(parsePolicy({ ...config.policy, population: { density: 2, exclusions: { names: [], types: [] } } }), null);
const clientCalls: Array<[string, unknown]> = [];
let ready = 0;
const clientNative = {
    setBoundaryPolicy: (value: boolean) => { clientCalls.push(["boundaries", value]); return 12; },
    setAmbientPopulation: (value: boolean) => { clientCalls.push(["population", value]); return true; },
};
const client = createWorldClient({
    emitReady: () => { ready++; },
    native: clientNative,
    player: {
        setJumpEnabled: (value) => { clientCalls.push(["jump", value]); },
        setSprintEnabled: (value) => { clientCalls.push(["sprint", value]); },
    },
});
assert.strictEqual(ready, 1);
assert.strictEqual(client.apply(config.policy), true);
assert.deepStrictEqual(clientCalls, [["boundaries", true], ["population", false], ["jump", true], ["sprint", true]]);
assert.strictEqual(client.status().boundaryVolumesChanged, 12);
assert.deepStrictEqual(client.policy.current(), { removeBoundaryVolumes: true, ambientPopulation: false, jump: true, sprint: true, population: { density: 1, exclusions: { names: [], types: [] } } });
assert.strictEqual(client.policy.restore(), true);
assert.strictEqual(clientCalls.length, 8);
assert.strictEqual(client.apply({ ...config.policy, jump: false, sprint: false }), true);
assert.deepStrictEqual(clientCalls.slice(-2), [["jump", false], ["sprint", false]]);
client.stop();
// A host without the jump and sprint holds still takes the rest of the policy.
const olderClient = createWorldClient({ emitReady: () => {}, native: clientNative, player: {} });
assert.strictEqual(olderClient.apply({ ...config.policy, jump: false }), true);
assert.deepStrictEqual(clientCalls.slice(-2), [["boundaries", true], ["population", false]]);
olderClient.stop();
assert.strictEqual(client.policy.restore(), false);
assert.strictEqual(client.apply(config.policy), false);

// At the game's own crowd hmp-world leaves density and exclusions alone, so a resource that sets its own
// keeps it; another policy writes them, and a return to the game's own or a stop hands them back.
const crowdCalls: Array<[string, unknown]> = [];
const crowdNative = {
    ...clientNative,
    setPopulationDensity: (value: number) => { crowdCalls.push(["density", value]); return value; },
    setPopulationExclusions: (value: unknown) => { crowdCalls.push(["exclusions", value]); return value; },
};
const crowdWarnings: string[] = [];
const crowd = createWorldClient({ emitReady: () => {}, native: crowdNative, player: {}, warn: (message) => crowdWarnings.push(message) });
crowd.apply(config.policy);
crowd.policy.restore();
assert.strictEqual(crowdCalls.length, 0);
const thin = { ...config.policy, population: { density: 0.3, exclusions: { names: ["FatLady"], types: ["vendors"] } } };
crowd.apply(JSON.stringify(thin));
assert.deepStrictEqual(crowdCalls.splice(0), [["density", 0.3], ["exclusions", { names: ["FatLady"], types: ["vendors"] }]]);
assert.deepStrictEqual(crowd.status().policy?.population, thin.population);
crowd.policy.restore();
assert.deepStrictEqual(crowdCalls.splice(0).map(([name]) => name), ["density", "exclusions"], "restore reapplies hmp-world's own crowd");
crowd.apply(config.policy);
assert.deepStrictEqual(crowdCalls.splice(0), [["density", 1], ["exclusions", { names: [], types: [] }]], "a return to the game's own hands it back once");
crowd.apply(config.policy);
assert.strictEqual(crowdCalls.length, 0);
crowd.apply(thin);
crowdCalls.length = 0;
crowd.stop();
assert.deepStrictEqual(crowdCalls, [["density", 1], ["exclusions", { names: [], types: [] }]], "stopping hands it back");
assert.strictEqual(crowdWarnings.length, 0);
// A host without them warns once when the policy asks for them, and still takes the rest.
const olderCrowd = createWorldClient({ emitReady: () => {}, native: clientNative, player: {}, warn: (message) => crowdWarnings.push(message) });
assert.strictEqual(olderCrowd.apply(thin), true);
assert.strictEqual(olderCrowd.apply(thin), true);
assert.strictEqual(crowdWarnings.length, 1);
assert.match(crowdWarnings[0], /World\.setPopulationDensity/);
assert.deepStrictEqual(olderCrowd.policy.current()?.population, thin.population);
olderCrowd.stop();
service.stop();

{
    const departed = { id: 99, nickname: "Gone", connected: false, emit() { throw new Error("should not emit"); } };
    const throwingPlayer = { id: 100, nickname: "Leaving", connected: true, emit() { throw new Error("disconnected"); } };
    const testService = createWorldService({ config, native, players: () => [departed, throwingPlayer], events: { emitAllClients: () => {} } });
    const patched = testService.policy.set({ removeBoundaryVolumes: undefined, encounters: undefined });
    assert.strictEqual(patched.removeBoundaryVolumes, true);
    assert.strictEqual(patched.encounters, "suppressed");

    testService.environment.setSeason("Winter" as never);
    assert.strictEqual(environmentState.season, 3);
    assert.throws(() => testService.environment.setSeason("monsoon" as never), /season/);
    assert.throws(() => testService.environment.setSeason("constructor" as never), /season/);
    assert.throws(() => testService.environment.setSeason("" as never), /season/);
    assert.throws(() => testService.environment.setSeason(9 as never), /season/);

    assert.strictEqual(testService.clientReady(departed), 0);
    assert.strictEqual(testService.clientReady(throwingPlayer), 0);
    assert.strictEqual(testService.status().readyClients, 0);
    assert.strictEqual(testService.policy.sync(throwingPlayer), 0);
    testService.stop();
}

{
    const scales: number[] = [];
    let failWeather = false;
    let failCollision = false;
    const flakyNative = {
        ...native,
        get timeScale() { return environmentState.timeScale; },
        setTimeScale(scale: number) { scales.push(scale); environmentState.timeScale = scale; return true; },
        setWeather(value: string) { if (failWeather) return false; environmentState.weather = value; return true; },
        setPlayerCollision() { if (failCollision) return false; return true; },
    };
    const flaky = createWorldService({ config, native: flakyNative, players: () => [], events: { emitAllClients: () => {} } });
    environmentState.timeScale = 3;
    scales.length = 0;
    failWeather = true;
    assert.throws(() => flaky.environment.reset(), /rejected weather/);
    assert.deepStrictEqual(scales, [0, 3]);
    failCollision = true;
    assert.throws(() => flaky.policy.set({ encounters: "server", playerCollision: true }), /player collision/);
    assert.strictEqual(flaky.policy.current().encounters, "server");
    assert.strictEqual(flaky.policy.current().playerCollision, false);
    flaky.stop();
}

console.log("hmp-world tests passed");
