import assert = require("node:assert");
import { test } from "node:test";
import coreModule = require("../server/core");
import repositoryModule = require("../server/repository");
import schemaModule = require("../server/schema");
import configModule = require("../server/config");
import ticketsModule = require("../server/tickets");
import type { HmpCoreAccount, HmpCoreCharacter, HmpCoreGroup, HmpCorePrincipal, HmpCoreTicketConnection } from "../types";
import type { HmpMySQLMigration } from "../../hmp-mysql/types";
import type { CoreConfig, Database, Player, Repository, Scope } from "../server/internal";

const { createCore } = coreModule;
const { createRepository } = repositoryModule;
const { loadConfig } = configModule;
const { createTickets, hostAtLeast } = ticketsModule;
const { migrations } = schemaModule;

interface TestPlayer extends Player { mafiahubId?: string; epicId?: string }
interface IdentityLink { accountId: number; trust: string }
interface OwnedGroup extends HmpCoreGroup { ownerId: number }
interface RecordedEvent { name: string; payload: unknown }

function hasCode(error: unknown, code: string): boolean {
    return error instanceof Error && "code" in error && error.code === code;
}

function player(id: number, nickname: string, ids: Partial<TestPlayer> = {}): TestPlayer {
    return { id, nickname, position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, ...ids };
}

function memoryRepository() {
    let nextAccount = 1;
    let nextCharacter = 1;
    const accounts = new Map<number, HmpCoreAccount>();
    const identities = new Map<string, IdentityLink>();
    const characters = new Map<number, HmpCoreCharacter>();
    const groups: Record<Scope, Map<string, OwnedGroup>> = { account: new Map(), character: new Map() };
    const metadata: Record<Scope, Map<string, unknown>> = { account: new Map(), character: new Map() };
    const ownerKey = (ownerId: number, key: string) => `${ownerId}:${key}`;

    const repository: Repository = {
        async findIdentity(provider: string, subject: string) {
            const link = identities.get(`${provider}:${subject}`);
            const account = link ? accounts.get(link.accountId) : undefined;
            return link && account ? { account, principal: { provider, subject, trust: link.trust } } : null;
        },
        async findOrCreateAccount(principal: HmpCorePrincipal, displayName: string) {
            const found = await this.findIdentity(principal.provider, principal.subject);
            if (found) return found.account;
            const now = new Date().toISOString();
            const account = { id: nextAccount++, displayName, createdAt: now, lastSeenAt: now };
            accounts.set(account.id, account);
            identities.set(`${principal.provider}:${principal.subject}`, { accountId: account.id, trust: principal.trust });
            return account;
        },
        async linkIdentity(accountId: number, principal: HmpCorePrincipal) {
            const key = `${principal.provider}:${principal.subject}`;
            const found = identities.get(key);
            if (found && found.accountId !== accountId) {
                const error = Object.assign(new Error("identity conflict"), { code: "HMP_CORE_IDENTITY_CONFLICT" });
                throw error;
            }
            identities.set(key, { accountId, trust: principal.trust });
            return true;
        },
        async listIdentities(accountId: number) {
            return [...identities.entries()].filter(([, link]) => link.accountId === accountId).map(([key, link]) => {
                const [provider, subject] = key.split(":");
                return { provider, subject, trust: link.trust };
            });
        },
        async findAccountById(id: number) { return accounts.get(id) || null; },
        async touchAccount(id: number, displayName: string) {
            const account = accounts.get(id);
            if (account) account.displayName = displayName;
            return account ? 1 : 0;
        },
        async listCharacters(accountId: number) { return [...characters.values()].filter((item) => item.accountId === accountId && item.status === "active").sort((a, b) => a.slot - b.slot); },
        async findCharacterById(id: number) { return characters.get(id) || null; },
        async createCharacter(accountId: number, input: { name: string; slot: number }) {
            const now = new Date().toISOString();
            const character = { id: nextCharacter++, accountId, slot: input.slot, name: input.name, status: "active", createdAt: now, updatedAt: now, deletedAt: null };
            characters.set(character.id, character);
            return character;
        },
        async deleteCharacter(id: number) {
            const character = characters.get(id);
            if (!character || character.status !== "active") return false;
            character.status = "deleted";
            character.deletedAt = new Date().toISOString();
            return true;
        },
        async listAccountGroups(id: number) { return [...groups.account.values()].filter((group) => group.ownerId === id).map(({ ownerId: _, ...group }) => group); },
        async listCharacterGroups(id: number) { return [...groups.character.values()].filter((group) => group.ownerId === id).map(({ ownerId: _, ...group }) => group); },
        async setGroup(scope: Scope, ownerId: number, key: string, grade: number, details: Record<string, unknown>) {
            const group = { scope, key, grade, metadata: details, ownerId };
            groups[scope].set(ownerKey(ownerId, key), group);
            const { ownerId: _, ...result } = group;
            return result;
        },
        async removeGroup(scope: Scope, ownerId: number, key: string) { return groups[scope].delete(ownerKey(ownerId, key)); },
        async getMetadata(scope: Scope, ownerId: number, key: string) { return metadata[scope].get(ownerKey(ownerId, key)); },
        async setMetadata<T>(scope: Scope, ownerId: number, key: string, value: T) { metadata[scope].set(ownerKey(ownerId, key), value); return value; },
        async deleteMetadata(scope: Scope, ownerId: number, key: string) { return metadata[scope].delete(ownerKey(ownerId, key)); },
    };
    return repository;
}

function setup(overrides: Partial<CoreConfig> = {}, onEmit?: (name: string) => Promise<void> | undefined) {
    const emitted: RecordedEvent[] = [];
    const warnings: string[] = [];
    const migrated: Array<{ resource: string; list: HmpMySQLMigration[] }> = [];
    const repository = memoryRepository();
    const database = {
        ready: async () => true,
        migrate: async (resource: string, list: HmpMySQLMigration[]) => { migrated.push({ resource, list }); },
    } as unknown as Database;
    const core = createCore({
        repository,
        database,
        migrations,
        events: { emit: (name: string, payload: unknown) => { emitted.push({ name, payload }); return onEmit?.(name); } },
        listPlayers: () => [],
        logger: { error: () => true, warn: (message: unknown) => warnings.push(String(message)) > 0 },
        config: {
            maxCharacters: 2,
            autoSelectSingleCharacter: false,
            duplicateSession: "reject-new",
            duplicateSessionGroup: "admin",
            duplicateSessionMinimumGrade: 1,
            kickDuplicateSession: false,
            identityOrder: ["accountId", "steamId", "discordId", "hardwareId", "epicId"],
            requireVerifiedStaff: true,
            ...overrides,
        },
    });
    return { core, repository, emitted, migrated, warnings };
}

test("starts with the resource-owned schema and creates an asserted account session", async () => {
    const { core, emitted, migrated } = setup();
    await core.start();
    assert.strictEqual(core.status().state, "ready");
    assert.strictEqual(migrated[0].resource, "hmp-core");
    assert.strictEqual(migrated[0].list, migrations);

    const connectedPlayer = player(7, "Poppy", { steamId: "76561198000000001" });
    const session = await core.connect(connectedPlayer);
    assert.ok(session);
    assert.strictEqual(session.account.id, 1);
    assert.deepStrictEqual(session.principal, { provider: "client-steam", subject: connectedPlayer.steamId, trust: "asserted" });
    assert.strictEqual(core.accounts.getByPlayer(connectedPlayer), session.account);
    assert.strictEqual(core.sessions.isReady(7), true);
    assert.strictEqual(core.characters.limit(), 2);
    assert.ok(emitted.some((event) => event.name === "hmp:session:ready"));
});

test("keeps the account when a later session announces fewer client identifiers", async () => {
    const { core } = setup();
    await core.start();
    const full = player(1, "Poppy", { steamId: "100", discordId: "200", hardwareId: "300" });
    const account = (await core.connect(full))?.account;
    assert.ok(account);
    const character = await core.characters.create(full, { name: "Poppy Sweeting" });
    await core.disconnect(full);

    for (const ids of [{ hardwareId: "300" }, { discordId: "200" }, { discordId: "200", hardwareId: "300" }]) {
        const partial = player(2, "Player", ids);
        assert.strictEqual((await core.connect(partial))?.account.id, account.id, `matched by ${Object.keys(ids).join("+")}`);
        assert.deepStrictEqual((await core.characters.list(partial)).map((item) => item.id), [character.id]);
        await core.disconnect(partial);
    }
});

test("adopts an account first created from a lower-ranked identifier", async () => {
    const { core, warnings } = setup();
    await core.start();
    const hardwareOnly = player(1, "Player", { hardwareId: "300" });
    const account = (await core.connect(hardwareOnly))?.account;
    assert.ok(account);
    await core.disconnect(hardwareOnly);

    const withSteam = player(2, "Poppy", { steamId: "100", hardwareId: "300" });
    const session = await core.connect(withSteam);
    assert.strictEqual(session?.account.id, account.id);
    assert.deepStrictEqual(session.principal, { provider: "client-steam", subject: "100", trust: "asserted" });
    await core.disconnect(withSteam);

    const steamOnly = player(3, "Poppy", { steamId: "100" });
    assert.strictEqual((await core.connect(steamOnly))?.account.id, account.id);
    assert.deepStrictEqual(warnings, []);
});

test("keeps players who share a machine on separate accounts", async () => {
    const { core, warnings } = setup();
    await core.start();
    const first = player(1, "First", { steamId: "100", hardwareId: "300" });
    const firstAccount = (await core.connect(first))?.account;
    assert.ok(firstAccount);
    await core.disconnect(first);

    const sibling = player(2, "Sibling", { steamId: "101", hardwareId: "300" });
    const siblingAccount = (await core.connect(sibling))?.account;
    assert.ok(siblingAccount);
    assert.notStrictEqual(siblingAccount.id, firstAccount.id);
    assert.deepStrictEqual(warnings, [`[hmp-core] Account ${siblingAccount.id} shares a client-hardware ID with account ${firstAccount.id}; the accounts were not merged`]);
    await core.disconnect(sibling);

    const back = player(3, "First", { steamId: "100", hardwareId: "300" });
    assert.strictEqual((await core.connect(back))?.account.id, firstAccount.id);
});

test("manages character slots, scoped groups and JSON metadata", async () => {
    const { core, emitted } = setup();
    await core.start();
    const connectedPlayer = player(7, "Poppy", { discordId: "123456789" });
    const session = await core.connect(connectedPlayer);
    assert.ok(session);
    const first = await core.characters.create(connectedPlayer, { name: "  Poppy   Sweeting " });
    const second = await core.characters.create(connectedPlayer, { name: "Natsai Onai", slot: 2 });
    assert.deepStrictEqual([first.slot, first.name, second.slot], [1, "Poppy Sweeting", 2]);
    await assert.rejects(() => core.characters.create(connectedPlayer, { name: "Third Character" }), (error) => hasCode(error, "HMP_CORE_CHARACTER_LIMIT"));

    await core.characters.select(connectedPlayer, first.id);
    assert.strictEqual(core.characters.active(connectedPlayer)?.id, first.id);
    await core.groups.setAccount(session.account.id, "staff", 1, { title: "helper" });
    await core.groups.setCharacter(first.id, "staff", 3, { title: "admin" });
    assert.strictEqual((await core.groups.effective(connectedPlayer))[0].grade, 3);
    assert.strictEqual(await core.groups.has(connectedPlayer, "STAFF", 2), true);

    // Groups are projected again on every character load; one that is already so writes and raises nothing.
    const groupChanges = () => emitted.filter((event) => event.name === "hmp:groups:changed").length;
    const changesBefore = groupChanges();
    await core.groups.setCharacter(first.id, "staff", 3, { title: "admin" });
    await core.groups.setCharacter(first.id, "STAFF", 3, { title: "admin" });
    await core.groups.setAccount(session.account.id, "staff", 1, { title: "helper" });
    assert.strictEqual(groupChanges(), changesBefore, "an unchanged group raised hmp:groups:changed");
    await core.groups.setCharacter(first.id, "staff", 3, { title: "admin", since: 1 });
    await core.groups.setCharacter(first.id, "staff", 2, { title: "admin", since: 1 });
    await core.groups.setCharacter(first.id, "house:ravenclaw", 0, { house: "ravenclaw", source: "hmp-houses" });
    assert.strictEqual(groupChanges(), changesBefore + 3, "every real change still raises it");
    await core.groups.setCharacter(first.id, "house:ravenclaw", 0, { source: "hmp-houses", house: "ravenclaw" });
    assert.strictEqual(groupChanges(), changesBefore + 3, "metadata in another key order is the same group");
    assert.strictEqual(await core.groups.removeCharacter(first.id, "house:ravenclaw"), true);
    await core.groups.setCharacter(first.id, "house:ravenclaw", 0, { house: "ravenclaw", source: "hmp-houses" });
    assert.strictEqual(groupChanges(), changesBefore + 5, "a removed group set again is a change");

    await core.metadata.setCharacter(first.id, "appearance", { robe: "blue" });
    assert.deepStrictEqual(await core.metadata.getCharacter(first.id, "appearance"), { robe: "blue" });
    await assert.rejects(() => core.metadata.setAccount(session.account.id, "bad", undefined), (error) => hasCode(error, "HMP_CORE_INVALID_METADATA"));

    assert.strictEqual(await core.characters.delete(connectedPlayer, first.id), true);
    assert.strictEqual(core.characters.active(connectedPlayer), null);
    assert.deepStrictEqual((await core.characters.list(connectedPlayer)).map((item) => item.id), [second.id]);
    assert.ok(emitted.some((event) => event.name === "hmp:character:unloaded"));
});

test("prefers verified providers and rejects duplicate sessions and identity theft", async () => {
    const { core } = setup();
    core.identity.register({
        name: "mafiahub-auth",
        resource: "hmp-auth",
        priority: 100,
        trust: "verified",
        resolve: async (candidate) => {
            const mafiahubId = (candidate as TestPlayer).mafiahubId;
            return mafiahubId ? { provider: "mafiahub", subject: mafiahubId, trust: "verified" } : null;
        },
    });
    await core.start();
    const first = player(1, "One", { steamId: "100", mafiahubId: "mh-1" });
    const duplicate = player(2, "Two", { steamId: "200", mafiahubId: "mh-1" });
    const other = player(3, "Three", { steamId: "300", mafiahubId: "mh-3" });
    const firstSession = await core.connect(first);
    assert.ok(firstSession);
    assert.strictEqual(firstSession.principal.trust, "verified");
    await assert.rejects(() => core.connect(duplicate), (error) => hasCode(error, "HMP_CORE_DUPLICATE_SESSION"));
    const otherSession = await core.connect(other);
    assert.ok(otherSession);

    await core.accounts.linkIdentity(firstSession.account.id, { provider: "mafiahub-alias", subject: "shared", trust: "verified" });
    await assert.rejects(
        () => core.accounts.linkIdentity(otherSession.account.id, { provider: "mafiahub-alias", subject: "shared", trust: "verified" }),
        (error) => hasCode(error, "HMP_CORE_IDENTITY_CONFLICT"),
    );
    assert.strictEqual(await core.disconnect(first), true);
    assert.strictEqual(core.sessions.isReady(first), false);
});

test("raises every disconnect teardown event before yielding", async () => {
    const { core, emitted } = setup();
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const character = await core.characters.create(leaving, { name: "Ominis Gaunt" });
    await core.characters.select(leaving, character.id);
    emitted.length = 0;

    // The engine destroys the player once the disconnect handler yields; events raised later can't carry it.
    const closing = core.disconnect(leaving);
    assert.deepStrictEqual(emitted.map((event) => event.name), ["hmp:character:unloading", "hmp:character:unloaded", "hmp:session:ended"]);
    assert.strictEqual(core.sessions.isReady(leaving), false);
    assert.strictEqual(await closing, true);

    const back = player(2, "Back", { steamId: "100" });
    await core.connect(back);
    assert.strictEqual((await core.characters.select(back, character.id)).id, character.id, "the character's claim was not released");
});

// Holds any event named in `held` until released, so a test can act while a handler is still running.
function gate() {
    const held = new Set<string>();
    const pending: Array<{ name: string; release: () => void }> = [];
    const onEmit = (name: string): Promise<void> | undefined => {
        if (!held.has(name)) return undefined;
        return new Promise<void>((resolve) => { pending.push({ name, release: resolve }); });
    };
    const release = (name?: string) => {
        for (const entry of pending.filter((item) => !name || item.name === name)) {
            pending.splice(pending.indexOf(entry), 1);
            entry.release();
        }
    };
    return { held, pending, onEmit, release };
}

// Fails the test, instead of hanging it, when what it waits for never happens.
async function until(predicate: () => boolean, label: string): Promise<void> {
    for (let turn = 0; turn < 1000; turn += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`timed out waiting for ${label}`);
}

const codeOf = (error: unknown) => (error && typeof error === "object" && "code" in error ? String(error.code) : String(error));

test("releases a character whose player disconnects while it is loading", async () => {
    const g = gate();
    g.held.add("hmp:character:loading");
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const character = await core.characters.create(leaving, { name: "Ominis Gaunt" });

    // Another resource is still loading the character when the player disconnects.
    const selecting = core.characters.select(leaving, character.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the load");
    assert.strictEqual(await core.disconnect(leaving), true);
    g.held.clear();
    g.release();
    assert.strictEqual(await selecting, "HMP_CORE_SESSION_MISSING");
    const names = emitted.map((event) => event.name);
    assert.ok(!names.includes("hmp:character:loaded"), "the character was loaded into an ended session");
    assert.ok(!names.includes("hmp:character:selected"), "the character was selected for an ended session");

    const back = player(2, "Back", { steamId: "100" });
    await core.connect(back);
    assert.strictEqual((await core.characters.select(back, character.id)).id, character.id, "the character's claim was not released");
});

test("takes no claim for a session that ended before the load began", async () => {
    const { core, repository, emitted } = setup();
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const character = await core.characters.create(leaving, { name: "Ominis Gaunt" });

    // The player disconnects while the character's row is still being read.
    const findCharacterById = repository.findCharacterById.bind(repository);
    let finishRead = () => {};
    const read = new Promise<void>((resolve) => { finishRead = resolve; });
    let reading = false;
    repository.findCharacterById = async (id: number) => {
        reading = true;
        await read;
        return findCharacterById(id);
    };
    const selecting = core.characters.select(leaving, character.id).then(() => "selected", codeOf);
    await until(() => reading, "the read");
    await core.disconnect(leaving);
    finishRead();
    assert.strictEqual(await selecting, "HMP_CORE_SESSION_MISSING");
    assert.ok(!emitted.some((event) => event.name === "hmp:character:loading"), "a load began for an ended session");

    repository.findCharacterById = findCharacterById;
    const back = player(2, "Back", { steamId: "100" });
    await core.connect(back);
    assert.strictEqual((await core.characters.select(back, character.id)).id, character.id, "the character's claim was not released");
});

test("runs one select at a time in a session and leaves no claim behind", async () => {
    const g = gate();
    g.held.add("hmp:character:loading");
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const first = await core.characters.create(leaving, { name: "Xavier Ex" });
    const second = await core.characters.create(leaving, { name: "Yara Why" });

    // A double click, then a pick of another character before the first finished loading.
    const picks = [
        core.characters.select(leaving, first.id).then((character) => character.id, codeOf),
        core.characters.select(leaving, first.id).then((character) => character.id, codeOf),
        core.characters.select(leaving, second.id).then((character) => character.id, codeOf),
    ];
    await until(() => g.pending.length === 1, "the load");
    g.held.clear();
    g.release();
    assert.deepStrictEqual(await Promise.all(picks), [first.id, first.id, "HMP_CORE_CHARACTER_LOADING"]);
    assert.strictEqual(emitted.filter((event) => event.name === "hmp:character:loading").length, 1, "two loads ran for one player");

    // Once the first has loaded, the other can be picked, and the first is unloaded for it.
    assert.strictEqual((await core.characters.select(leaving, second.id)).id, second.id);
    await core.disconnect(leaving);

    const back = player(2, "Back", { steamId: "100" });
    await core.connect(back);
    assert.strictEqual(await core.characters.select(back, first.id).then(() => "selected", codeOf), "selected", "the first character stayed claimed");
    assert.strictEqual(await core.characters.select(back, second.id).then(() => "selected", codeOf), "selected", "the second character stayed claimed");
});

test("checks the claim again after unloading the previous character", async () => {
    const g = gate();
    const { core } = setup({ duplicateSession: "allow-group" }, g.onEmit);
    await core.start();
    const first = player(1, "First", { steamId: "100" });
    const second = player(2, "Second", { steamId: "100" });
    const firstSession = await core.connect(first);
    assert.ok(firstSession);
    await core.groups.setAccount(firstSession.account.id, "admin", 1);
    await core.connect(second);
    const current = await core.characters.create(first, { name: "Wanda Double" });
    const wanted = await core.characters.create(first, { name: "Xavier Ex" });
    await core.characters.select(first, current.id);

    // The first session switches to the wanted character and is still saving the current one...
    g.held.add("hmp:character:unloading");
    const switching = core.characters.select(first, wanted.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the first session's unload");
    g.held.clear();
    // ...while the second session picks the same character, which is free at that moment.
    await core.characters.select(second, wanted.id);
    g.release();
    const outcome = await switching;

    assert.strictEqual(core.characters.active(second)?.id, wanted.id);
    assert.notStrictEqual(core.characters.active(first)?.id, wanted.id, "the character is active in both sessions");
    assert.strictEqual(outcome, "HMP_CORE_CHARACTER_IN_USE");
});

test("releases an abandoned load's character at a deadline when its handlers never return", async (t) => {
    const g = gate();
    g.held.add("hmp:character:loading");
    const { core, warnings } = setup({}, g.onEmit);
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const character = await core.characters.create(leaving, { name: "Ominis Gaunt" });

    // A loading handler that waits on the gone client (setLook, waitForRevision) and is never called back.
    void core.characters.select(leaving, character.id).catch(() => undefined);
    await until(() => g.pending.length === 1, "the load");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await core.disconnect(leaving);

    const back = player(2, "Back", { steamId: "100" });
    await core.connect(back);
    g.held.clear();
    // Until the deadline the abandoned load keeps the character, so two loads of it never run together.
    assert.strictEqual(await core.characters.select(back, character.id).then(() => "selected", codeOf), "HMP_CORE_CHARACTER_IN_USE");
    t.mock.timers.tick(29_999);
    assert.strictEqual(await core.characters.select(back, character.id).then(() => "selected", codeOf), "HMP_CORE_CHARACTER_IN_USE");
    t.mock.timers.tick(1);
    assert.strictEqual(await core.characters.select(back, character.id).then(() => "selected", codeOf), "selected");
    assert.ok(warnings.some((line) => line.includes(`Released character ${character.id}`)), "the release was not logged");
});

test("connect answers null when the player leaves during an auto-selected load", async () => {
    const g = gate();
    const { core } = setup({ autoSelectSingleCharacter: true }, g.onEmit);
    await core.start();
    const first = player(1, "First", { steamId: "100" });
    await core.connect(first);
    await core.characters.create(first, { name: "Only Child" });
    await core.disconnect(first);

    g.held.add("hmp:character:loading");
    const again = player(2, "Again", { steamId: "100" });
    const connecting = core.connect(again).then((session) => session, codeOf);
    await until(() => g.pending.length === 1, "the auto-selected load");
    await core.disconnect(again);
    g.release();
    // The host's connect handler logs an error and kicks the player when connect rejects.
    assert.strictEqual(await connecting, null);
});

test("leaves a reconnecting player to pick while their last session's load still holds the character", async () => {
    const g = gate();
    const { core, warnings } = setup({ autoSelectSingleCharacter: true, duplicateSession: "replace-old" }, g.onEmit);
    await core.start();
    const first = player(1, "First", { steamId: "100" });
    await core.connect(first);
    const character = await core.characters.create(first, { name: "Only Child" });
    g.held.add("hmp:character:loading");
    const abandoned = core.characters.select(first, character.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the load");
    g.held.clear();

    // The player reconnects while the old load still runs, and the new session replaces the old one.
    const again = player(2, "Again", { steamId: "100" });
    assert.ok(await core.connect(again), "the reconnecting player was refused");
    assert.strictEqual(core.characters.active(again), null);
    assert.ok(warnings.some((line) => line.includes(`Did not auto-select character ${character.id}`)), "the skipped auto-select was not logged");

    g.release();
    assert.strictEqual(await abandoned, "HMP_CORE_SESSION_MISSING");
    assert.strictEqual((await core.characters.select(again, character.id)).id, character.id);
});

test("raises no hmp:character:selected once the session ended during hmp:character:loaded", async () => {
    const g = gate();
    g.held.add("hmp:character:loaded");
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const character = await core.characters.create(leaving, { name: "Ominis Gaunt" });

    const selecting = core.characters.select(leaving, character.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the loaded handler");
    await core.disconnect(leaving);
    const endedAt = emitted.length;
    g.release();
    const outcome = await selecting;

    assert.deepStrictEqual(emitted.slice(endedAt).map((event) => event.name), [], "events raised after hmp:session:ended");
    assert.strictEqual(outcome, "HMP_CORE_SESSION_MISSING");
});

test("raises each unload event once when the player disconnects during the previous character's unload", async () => {
    const g = gate();
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const leaving = player(1, "Leaving", { steamId: "100" });
    await core.connect(leaving);
    const current = await core.characters.create(leaving, { name: "Wanda Double" });
    const wanted = await core.characters.create(leaving, { name: "Xavier Ex" });
    await core.characters.select(leaving, current.id);

    g.held.add("hmp:character:unloading");
    const switching = core.characters.select(leaving, wanted.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the unload");
    g.held.clear();
    await core.disconnect(leaving);
    g.release();
    assert.strictEqual(await switching, "HMP_CORE_SESSION_MISSING");

    const count = (name: string) => emitted.filter((event) => event.name === name).length;
    assert.deepStrictEqual(
        { unloading: count("hmp:character:unloading"), unloaded: count("hmp:character:unloaded") },
        { unloading: 1, unloaded: 1 },
    );
    const loadedWanted = emitted.some((event) => event.name === "hmp:character:loading" && (event.payload as { character: { id: number } }).character.id === wanted.id);
    assert.ok(!loadedWanted, "a load began for an ended session");
});

test("a player who leaves while the duplicate check yields gets no session", async () => {
    let onEnded: (() => Promise<void>) | null = null;
    const { core, emitted } = setup({ duplicateSession: "replace-old" }, (name) => (name === "hmp:session:ended" && onEnded ? onEnded() : undefined));
    await core.start();
    const first = player(1, "First", { steamId: "100" });
    const second = player(2, "Second", { steamId: "100" });
    assert.ok(await core.connect(first));
    onEnded = async () => { onEnded = null; assert.strictEqual(await core.disconnect(second), false); };
    assert.strictEqual(await core.connect(second), null);
    assert.strictEqual(core.sessions.get(second), null, "no session is left behind for the player who left");
    assert.deepStrictEqual(core.sessions.all(), []);
    assert.strictEqual(emitted.filter((event) => event.name === "hmp:session:ready").length, 1, "only the first session was announced");

    const grouped = setup({ duplicateSession: "allow-group" });
    await grouped.core.start();
    const third = player(3, "Third", { steamId: "200" });
    const fourth = player(4, "Fourth", { steamId: "200" });
    const thirdSession = await grouped.core.connect(third);
    assert.ok(thirdSession);
    await grouped.core.groups.setAccount(thirdSession.account.id, "admin", 1);
    const listAccountGroups = grouped.repository.listAccountGroups;
    grouped.repository.listAccountGroups = async (id: number) => { await grouped.core.disconnect(fourth); return listAccountGroups(id); };
    assert.strictEqual(await grouped.core.connect(fourth), null);
    assert.strictEqual(grouped.core.sessions.get(fourth), null);
    assert.strictEqual(grouped.core.sessions.all().length, 1);
});

test("allows duplicate sessions for an account group and keeps characters exclusive", async () => {
    const { core } = setup({ duplicateSession: "allow-group" });
    await core.start();
    const first = player(1, "First", { steamId: "100" });
    const second = player(2, "Second", { steamId: "100" });
    const firstSession = await core.connect(first);
    assert.ok(firstSession);
    await assert.rejects(() => core.connect(second), (error) => hasCode(error, "HMP_CORE_DUPLICATE_SESSION"));

    await core.groups.setAccount(firstSession.account.id, "admin", 1);
    const secondSession = await core.connect(second);
    assert.ok(secondSession);
    assert.strictEqual(core.sessions.all().length, 2);

    const professor = await core.characters.create(first, { name: "Professor Fig" });
    const student = await core.characters.create(first, { name: "Natsai Onai" });
    await core.characters.select(first, professor.id);
    await assert.rejects(() => core.characters.select(second, professor.id), (error) => hasCode(error, "HMP_CORE_CHARACTER_IN_USE"));
    await assert.rejects(() => core.characters.delete(second, professor.id), (error) => hasCode(error, "HMP_CORE_CHARACTER_IN_USE"));
    await core.characters.select(second, student.id);

    assert.strictEqual(core.characters.active(first)?.id, professor.id);
    assert.strictEqual(core.characters.active(second)?.id, student.id);
    assert.strictEqual(await core.disconnect(first), true);
    await core.characters.select(second, professor.id);
    assert.strictEqual(core.characters.active(second)?.id, professor.id);
});

test("repository refuses to transfer an existing identity", async () => {
    const calls: unknown[][] = [];
    const database = {
        query: async () => [],
        single: async () => ({
            id: 4,
            display_name: "Existing",
            created_at: "now",
            last_seen_at: "now",
            provider: "mafiahub",
            subject: "subject",
            trust_level: "verified",
        }),
        update: async (...args: unknown[]) => { calls.push(args); return 1; },
        insert: async (...args: unknown[]) => { calls.push(args); return 1; },
    } as unknown as Database;
    const repository = createRepository(database);
    await assert.rejects(
        () => repository.linkIdentity(5, { provider: "mafiahub", subject: "subject", trust: "verified" }),
        (error) => hasCode(error, "HMP_CORE_IDENTITY_CONFLICT"),
    );
    assert.strictEqual(calls.length, 0);
});

function joining(ticket: string, ids: Partial<HogwartsMpPendingConnection> = {}) {
    const rejected: string[] = [];
    const connection: HogwartsMpPendingConnection = {
        nickname: "Sebastian",
        steamId: "",
        epicId: "",
        discordId: "",
        hardwareId: "42",
        ip: "203.0.113.5",
        ticket,
        ...ids,
        reject: (reason?: string) => { rejected.push(String(reason)); },
    };
    return { connection, rejected };
}

function ticketSetup(config: Partial<{ required: boolean; rejectMessage: string; repeatSeconds: number }> = {}, supported = true) {
    let clock = 1_000;
    const warnings: string[] = [];
    const tickets = createTickets({
        config: { required: false, rejectMessage: "Join from the website.", repeatSeconds: 120, ...config },
        supported,
        logger: { warn: (message: string) => warnings.push(message) },
        now: () => clock,
    });
    return { tickets, warnings, advance: (ms: number) => { clock += ms; } };
}

test("reads the host release for link tickets", () => {
    assert.strictEqual(hostAtLeast("1.11.0", 1, 11), true);
    assert.strictEqual(hostAtLeast("2.0.0", 1, 11), true);
    assert.strictEqual(hostAtLeast("1.10.3", 1, 11), false);
    assert.strictEqual(hostAtLeast("", 1, 11), false);
    assert.strictEqual(hostAtLeast(undefined, 1, 11), false);
});

test("loads the ticket settings off by default and refuses bad ones", () => {
    let overrides: Record<string, unknown> = {};
    const Hmp = {
        config: {
            load: (_path: string, options: { defaults: Record<string, unknown> }) => ({ ...options.defaults, ...overrides }),
            env: { number: Number, boolean: (value: unknown, fallback?: boolean) => value === undefined ? Boolean(fallback) : value === "true" },
        },
    } as unknown as Parameters<typeof loadConfig>[0];
    assert.deepStrictEqual(loadConfig(Hmp, { env: {} }).tickets, { required: false, rejectMessage: "Join this server from its website.", repeatSeconds: 120 });
    assert.strictEqual(loadConfig(Hmp, { env: { HMP_CORE_REQUIRE_TICKET: "true" } }).tickets.required, true);
    overrides = { tickets: { required: true, rejectMessage: "Use the Join button.", repeatSeconds: 30 } };
    assert.deepStrictEqual(loadConfig(Hmp, { env: {} }).tickets, { required: true, rejectMessage: "Use the Join button.", repeatSeconds: 30 });
    overrides = { tickets: { repeatSeconds: -1 } };
    assert.throws(() => loadConfig(Hmp, { env: {} }), /repeatSeconds/);
    overrides = { tickets: { rejectMessage: " " } };
    assert.throws(() => loadConfig(Hmp, { env: {} }), /rejectMessage/);
});

test("asks redeemers about a link's ticket and hands the accepted one to the joining player", async () => {
    const { tickets, warnings } = ticketSetup();
    const asked: string[] = [];
    tickets.api.register({ name: "broken", resource: "site", priority: 10, redeem: () => { asked.push("broken"); throw new Error("site down"); } });
    tickets.api.register({ name: "other", resource: "site", priority: 5, redeem: () => { asked.push("other"); return null; } });
    const unregister = tickets.api.register({
        name: "website",
        resource: "site",
        redeem: async ({ ticket, hardwareId }) => { asked.push("website"); return ticket === "abc" && { accountId: 7, hardwareId }; },
    });
    assert.throws(() => tickets.api.register({ name: "website", resource: "site", redeem: () => true }), /already registered/);
    assert.deepStrictEqual(tickets.api.list().map((entry) => entry.name), ["broken", "other", "website"]);

    const { connection, rejected } = joining("abc");
    assert.deepStrictEqual(await tickets.connecting(connection), { redeemer: "website", result: { accountId: 7, hardwareId: "42" }, repeat: false });
    assert.deepStrictEqual(asked, ["broken", "other", "website"]);
    assert.deepStrictEqual(rejected, []);
    assert.match(warnings[0], /broken failed for Sebastian: site down/);
    assert.ok(!warnings[0].includes("abc"), "a ticket is never logged");

    const sebastian = player(3, "Sebastian", { hardwareId: "42", getIP: () => "203.0.113.5" });
    const stranger = player(4, "Ominis", { hardwareId: "43", ip: "203.0.113.6" });
    assert.strictEqual(tickets.attach(stranger), null);
    assert.deepStrictEqual(tickets.attach(sebastian), { redeemer: "website", result: { accountId: 7, hardwareId: "42" }, repeat: false });
    assert.deepStrictEqual(tickets.api.get(3)?.result, { accountId: 7, hardwareId: "42" });
    assert.strictEqual(tickets.api.get(stranger), null);
    assert.strictEqual(tickets.detach(sebastian), true);
    assert.strictEqual(tickets.api.get(sebastian), null);

    // A host that proves the account hands its ID to the redeemers; one that does not leaves it out.
    const seen: HmpCoreTicketConnection[] = [];
    const stopSeeing = tickets.api.register({ name: "seen", resource: "site", priority: 20, redeem: (details) => { seen.push(details); return null; } });
    await tickets.connecting(joining("proven", { accountId: "acc-7" }).connection);
    await tickets.connecting(joining("plain").connection);
    assert.strictEqual(seen[0].accountId, "acc-7");
    assert.ok(!("accountId" in seen[1]));
    stopSeeing();

    // Joined from the server list: no ticket, and nobody is asked.
    asked.length = 0;
    assert.strictEqual(await tickets.connecting(joining("").connection), null);
    assert.deepStrictEqual(asked, []);
    assert.strictEqual(unregister(), true);
    assert.strictEqual(tickets.removeForResource("site"), 2);
    assert.deepStrictEqual(tickets.api.list(), []);
});

test("accepts the same join's second presentation of a ticket without asking again", async () => {
    const { tickets, advance } = ticketSetup({ required: true, repeatSeconds: 60 });
    let redeemed = 0;
    tickets.api.register({ name: "website", resource: "site", redeem: () => ++redeemed === 1 });
    assert.strictEqual((await tickets.connecting(joining("once").connection))?.repeat, false);
    advance(30_000);
    const again = joining("once");
    assert.deepStrictEqual(await tickets.connecting(again.connection), { redeemer: "website", result: true, repeat: true });
    assert.deepStrictEqual(again.rejected, []);
    assert.strictEqual(redeemed, 1);
    const elsewhere = joining("once", { hardwareId: "99" });
    assert.strictEqual(await tickets.connecting(elsewhere.connection), null, "another machine is asked, and the spent ticket fails");
    assert.deepStrictEqual(elsewhere.rejected, ["Join from the website."]);
    advance(31_000);
    const late = joining("once");
    assert.strictEqual(await tickets.connecting(late.connection), null);
    assert.deepStrictEqual(late.rejected, ["Join from the website."]);
});

test("turns away a join without an accepted ticket only when required on a host that passes tickets on", async () => {
    const required = ticketSetup({ required: true });
    assert.strictEqual(required.tickets.api.required(), true);
    for (const ticket of ["", "made-up"]) {
        const { connection, rejected } = joining(ticket);
        assert.strictEqual(await required.tickets.connecting(connection), null);
        assert.deepStrictEqual(rejected, ["Join from the website."]);
    }
    assert.strictEqual(required.warnings.filter((message) => /no resource registered a ticket redeemer/.test(message)).length, 1);

    const optional = ticketSetup();
    const allowed = joining("");
    assert.strictEqual(await optional.tickets.connecting(allowed.connection), null);
    assert.deepStrictEqual(allowed.rejected, []);

    // An older host's clients never pass their link's ticket on: required is not enforced there.
    const older = ticketSetup({ required: true }, false);
    assert.strictEqual(older.tickets.api.required(), false);
    const join = joining("");
    assert.strictEqual(await older.tickets.connecting(join.connection), null);
    assert.deepStrictEqual(join.rejected, []);
    assert.deepStrictEqual(older.warnings, []);
});
const EPIC_ID = "0123456789abcdef0123456789abcdef";

test("links an Epic ID below the player's hardware ID", async () => {
    const { core, repository } = setup();
    await core.start();
    const epic = player(1, "Poppy", { epicId: EPIC_ID.toUpperCase(), hardwareId: "300" });
    const session = await core.connect(epic);
    assert.ok(session);
    assert.deepStrictEqual(session.principal, { provider: "client-hardware", subject: "300", trust: "asserted" });
    assert.deepStrictEqual((await repository.listIdentities(session.account.id)).map((identity) => identity.provider).sort(), ["client-epic", "client-hardware"]);
});

test("matches the host's proven account ID ahead of every client-reported ID", async () => {
    const { core, warnings } = setup();
    await core.start();
    const accountId = "acct-9f3a-1";
    const first = player(1, "Poppy", { accountId, steamId: "100", hardwareId: "300" });
    const session = await core.connect(first);
    assert.ok(session);
    // The host chooses the account ID's format; it need not be decimal.
    assert.deepStrictEqual(session.principal, { provider: "host-account", subject: accountId, trust: "verified" });
    const character = await core.characters.create(first, { name: "Poppy Sweeting" });
    await core.disconnect(first);

    // The Epic ID is client-reported; the proven account ID decides the account on another machine.
    const laptop = player(2, "Poppy", { accountId, epicId: EPIC_ID, hardwareId: "999" });
    const again = await core.connect(laptop);
    assert.strictEqual(again?.account.id, session.account.id);
    assert.deepStrictEqual(again?.principal, { provider: "host-account", subject: accountId, trust: "verified" });
    assert.deepStrictEqual((await core.characters.list(laptop)).map((item) => item.id), [character.id]);
    assert.deepStrictEqual(warnings, []);
});

test("does not let a proven account ID take an older account through a client-reported ID", async () => {
    // The victim's account predates the host's account IDs, so it holds no host-account yet.
    const victimIds = { steamId: "100", epicId: EPIC_ID, hardwareId: "300" };
    const forged: Array<Partial<TestPlayer>> = [{ epicId: EPIC_ID }, { steamId: "100" }, { hardwareId: "300" }, { epicId: EPIC_ID, hardwareId: "999" }];
    for (const [index, ids] of forged.entries()) {
        const label = Object.keys(ids).join("+");
        const { core, repository, warnings } = setup();
        await core.start();
        const victim = player(1, "Poppy", victimIds);
        const victimAccount = (await core.connect(victim))?.account;
        assert.ok(victimAccount);
        const character = await core.characters.create(victim, { name: "Poppy Sweeting" });
        await core.disconnect(victim);

        // A modified client sends the victim's IDs alongside its own proven account ID.
        const attacker = player(2, "Attacker", { accountId: `900${index}`, ...ids });
        const session = await core.connect(attacker);
        assert.ok(session);
        assert.notStrictEqual(session.account.id, victimAccount.id, label);
        assert.deepStrictEqual(session.principal, { provider: "host-account", subject: `900${index}`, trust: "verified" }, label);
        assert.deepStrictEqual((await core.characters.list(attacker)).map((item) => item.id), [], label);
        assert.ok(warnings.some((line) => line.includes(`Account ${session.account.id} shares a`) && line.endsWith(`with account ${victimAccount.id}; the accounts were not merged`)), label);
        assert.ok(!(await repository.listIdentities(victimAccount.id)).some((identity) => identity.provider === "host-account"), `${label}: no account ID linked to the victim`);
        assert.deepStrictEqual((await repository.listIdentities(session.account.id)).filter((identity) => identity.provider !== "host-account").map((identity) => identity.subject).sort(), ids.hardwareId === "999" ? ["999"] : [], label);
        await core.disconnect(attacker);

        const back = player(3, "Poppy", victimIds);
        assert.strictEqual((await core.connect(back))?.account.id, victimAccount.id, label);
        assert.deepStrictEqual((await core.characters.list(back)).map((item) => item.id), [character.id], label);
    }
});

test("keeps an account that holds a proven account ID with its owner", async () => {
    const { core, repository, warnings } = setup();
    await core.start();
    const ownerIds = { accountId: "4242", steamId: "100", epicId: EPIC_ID, hardwareId: "300" };
    const owner = player(1, "Poppy", ownerIds);
    const account = (await core.connect(owner))?.account;
    assert.ok(account);
    const character = await core.characters.create(owner, { name: "Poppy Sweeting" });
    await core.disconnect(owner);

    const attacker = player(2, "Attacker", { ...ownerIds, accountId: "9001" });
    const stolen = await core.connect(attacker);
    assert.ok(stolen);
    assert.notStrictEqual(stolen.account.id, account.id);
    assert.deepStrictEqual((await repository.listIdentities(stolen.account.id)).map((identity) => identity.provider), ["host-account"]);
    assert.strictEqual(warnings.length, 3);
    await core.disconnect(attacker);

    const back = player(3, "Poppy", { accountId: "4242" });
    const session = await core.connect(back);
    assert.strictEqual(session?.account.id, account.id);
    assert.deepStrictEqual(session?.principal, { provider: "host-account", subject: "4242", trust: "verified" });
    assert.deepStrictEqual((await core.characters.list(back)).map((item) => item.id), [character.id]);
});

test("gives verified trust only for the host's proven account ID", async () => {
    // The proven ID decides the principal even where a custom identityOrder ranks it last.
    const { core } = setup({ identityOrder: ["steamId", "hardwareId", "accountId"] });
    await core.start();
    const proven = player(1, "Poppy", { accountId: "4242", steamId: "100", hardwareId: "300" });
    const session = await core.connect(proven);
    assert.deepStrictEqual(session?.principal, { provider: "host-account", subject: "4242", trust: "verified" });
    await core.disconnect(proven);

    // A host without account IDs still finds the account through its client-reported IDs, but only asserted.
    const asserted = player(2, "Poppy", { steamId: "100", hardwareId: "300" });
    const again = await core.connect(asserted);
    assert.strictEqual(again?.account.id, session?.account.id);
    assert.deepStrictEqual(again?.principal, { provider: "client-steam", subject: "100", trust: "asserted" });

    // Staff rights go with the proven ID: the same account and group, but not for the asserted session.
    await core.groups.setAccount(session!.account.id, "admin", 2);
    const rules = [{ key: "helper" }, { key: "Admin", minimumGrade: 2 }];
    assert.strictEqual(await core.groups.has(asserted, "admin", 2), true);
    assert.strictEqual(await core.groups.staff(asserted, rules), false);
    await core.disconnect(asserted);
    await core.connect(proven);
    assert.strictEqual(await core.groups.staff(proven, rules), true);
    assert.strictEqual(await core.groups.staff(proven, [{ key: "admin", minimumGrade: 3 }]), false);
    assert.strictEqual(await core.groups.staff(proven, []), false);
});

test("lets an asserted session hold staff rights where the server turns the proof off", async () => {
    const { core } = setup({ requireVerifiedStaff: false });
    await core.start();
    const asserted = player(1, "Poppy", { steamId: "100" });
    const session = await core.connect(asserted);
    await core.groups.setAccount(session!.account.id, "admin", 1);
    assert.strictEqual(await core.groups.staff(asserted, [{ key: "admin", minimumGrade: 1 }]), true);
});

test("does not hand a player who proves an account ID the account they made before it", async () => {
    const { core, repository, warnings } = setup();
    await core.start();
    const before = player(1, "Poppy", { hardwareId: "300" });
    const account = (await core.connect(before))?.account;
    assert.ok(account);
    await core.disconnect(before);

    // Without a staff link the old account is not adopted: client-reported IDs cannot show who owns it.
    const after = player(2, "Poppy", { accountId: "9002", epicId: EPIC_ID, hardwareId: "300" });
    const session = await core.connect(after);
    assert.ok(session);
    assert.notStrictEqual(session.account.id, account.id);
    assert.deepStrictEqual((await repository.listIdentities(session.account.id)).map((identity) => identity.provider).sort(), ["client-epic", "host-account"]);
    assert.deepStrictEqual(warnings, [`[hmp-core] Account ${session.account.id} shares a client-hardware ID with account ${account.id}; the accounts were not merged`]);
    await core.disconnect(after);

    // A server owner who links the account ID to the old account before the player's first proven join moves them.
    const moved = setup();
    await moved.core.start();
    const old = (await moved.core.connect(player(1, "Poppy", { hardwareId: "300" })))?.account;
    assert.ok(old);
    await moved.core.disconnect(player(1, "Poppy"));
    await moved.core.accounts.linkIdentity(old.id, { provider: "host-account", subject: "9002", trust: "verified" });
    const linked = await moved.core.connect(player(2, "Poppy", { accountId: "9002", hardwareId: "300" }));
    assert.strictEqual(linked?.account.id, old.id);
    assert.deepStrictEqual(linked?.principal, { provider: "host-account", subject: "9002", trust: "verified" });
});

test("ignores a malformed Epic Games account ID and one left out of identityOrder", async () => {
    const malformed = setup();
    await malformed.core.start();
    const badIds = ["not-an-epic-id", "1234", `${EPIC_ID}0`];
    for (const [index, epicId] of badIds.entries()) {
        const session = await malformed.core.connect(player(index + 1, "Poppy", { epicId, hardwareId: `30${index + 1}` }));
        assert.strictEqual(session?.principal.provider, "client-hardware", epicId);
        assert.strictEqual(malformed.warnings.filter((line) => line.includes(`'${epicId}'`)).length, 1, `${epicId} logged once`);
    }
    assert.strictEqual(malformed.warnings.length, badIds.length);

    const steamFirst = setup({ identityOrder: ["steamId", "discordId", "hardwareId"] });
    await steamFirst.core.start();
    const session = await steamFirst.core.connect(player(1, "Poppy", { epicId: EPIC_ID, hardwareId: "300" }));
    assert.strictEqual(session?.principal.provider, "client-hardware");
    assert.deepStrictEqual(steamFirst.warnings, []);
});

test("truncates and escapes a malformed Epic Games account ID in the warning", async () => {
    const { core, warnings } = setup();
    await core.start();
    const raw = `${"x".repeat(10)}\n\u0001"${"x".repeat(80)}`;
    const session = await core.connect(player(1, "Poppy", { epicId: raw, hardwareId: "300" }));
    assert.strictEqual(session?.principal.provider, "client-hardware");
    assert.strictEqual(warnings.length, 1);
    const line = warnings[0];
    assert.ok(!line.includes("\n"), "no raw newline in the log line");
    assert.ok(!line.includes("\u0001"), "no raw control character in the log line");
    assert.ok(line.includes("\\n\\u0001\\\""), "control characters and quotes are escaped");
    assert.ok(line.includes("...") && !line.includes("x".repeat(59)), "the client value is cut short");
});

test("puts the proven account ID first and Epic Games last in the default identity order", () => {
    const Hmp = {
        config: { load: (_path: string, options: { defaults: Record<string, unknown> }) => ({ ...options.defaults }), env: {} },
    } as unknown as Parameters<typeof loadConfig>[0];
    assert.deepStrictEqual(loadConfig(Hmp, { env: {} }).identityOrder, ["accountId", "steamId", "discordId", "hardwareId", "epicId"]);
    assert.deepStrictEqual(loadConfig(Hmp, { env: { HMP_CORE_IDENTITY_ORDER: "accountId, epicId" } }).identityOrder, ["accountId", "epicId"]);
});
// Source-level TypeScript tests.

test("refuses to delete a character the player is still loading", async () => {
    const g = gate();
    g.held.add("hmp:character:loading");
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const owner = player(1, "Owner", { steamId: "100" });
    await core.connect(owner);
    const character = await core.characters.create(owner, { name: "Ominis Gaunt" });

    const selecting = core.characters.select(owner, character.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the load");
    const deleting = await core.characters.delete(owner, character.id).then(() => "deleted", codeOf);
    g.held.clear();
    g.release();

    assert.strictEqual(deleting, "HMP_CORE_CHARACTER_IN_USE");
    assert.strictEqual(await selecting, "selected");
    assert.ok(!emitted.some((event) => event.name === "hmp:character:deleted"), "the loading character was deleted");
    assert.deepStrictEqual((await core.characters.list(owner)).map((item) => item.id), [character.id]);
});

test("refuses to delete a character while the previous one is still unloading for it", async () => {
    const g = gate();
    const { core, emitted } = setup({}, g.onEmit);
    await core.start();
    const owner = player(1, "Owner", { steamId: "100" });
    await core.connect(owner);
    const first = await core.characters.create(owner, { name: "Ominis Gaunt" });
    const second = await core.characters.create(owner, { name: "Sebastian Sallow" });
    await core.characters.select(owner, first.id);
    g.held.add("hmp:character:unloading");

    const selecting = core.characters.select(owner, second.id).then(() => "selected", codeOf);
    await until(() => g.pending.length === 1, "the unload");
    const deleting = await core.characters.delete(owner, second.id).then(() => "deleted", codeOf);
    g.held.clear();
    g.release();

    assert.strictEqual(deleting, "HMP_CORE_CHARACTER_IN_USE");
    assert.strictEqual(await selecting, "selected");
    assert.strictEqual(core.characters.active(owner)?.id, second.id);
    assert.ok(!emitted.some((event) => event.name === "hmp:character:deleted"));
    assert.strictEqual(await core.characters.delete(owner, second.id), true);
});

test("does not load a character whose delete is running", async () => {
    const { core, repository, emitted } = setup();
    await core.start();
    const owner = player(1, "Owner", { steamId: "100" });
    await core.connect(owner);
    const character = await core.characters.create(owner, { name: "Ominis Gaunt" });

    const deleteCharacter = repository.deleteCharacter.bind(repository);
    let finishDelete = () => {};
    const written = new Promise<void>((resolve) => { finishDelete = resolve; });
    let writing = false;
    repository.deleteCharacter = async (id: number) => {
        writing = true;
        await written;
        return deleteCharacter(id);
    };
    const deleting = core.characters.delete(owner, character.id);
    await until(() => writing, "the delete");
    const selecting = core.characters.select(owner, character.id).then(() => "selected", codeOf);
    finishDelete();

    assert.strictEqual(await deleting, true);
    assert.strictEqual(await selecting, "HMP_CORE_CHARACTER_NOT_FOUND");
    assert.ok(!emitted.some((event) => event.name === "hmp:character:loaded"), "a deleted character was loaded");
    assert.strictEqual(core.characters.active(owner), null);
});

test("session ids survive value copies and change on reconnect", async () => {
    const { core } = setup();
    await core.start();
    const who = player(7, "Test", { steamId: "100" });
    const first = await core.connect(who);
    assert.ok(first?.sessionId);
    assert.equal(core.sessions.get(who)?.sessionId, first.sessionId);
    await core.disconnect(who);
    const second = await core.connect(who);
    assert.ok(second?.sessionId);
    assert.notEqual(second.sessionId, first.sessionId);
});
