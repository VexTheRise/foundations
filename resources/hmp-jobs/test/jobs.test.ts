import assert = require("node:assert");
import { test } from "node:test";
import normalizeModule = require("../shared/normalize");
import schemaModule = require("../server/schema");
import repositoryModule = require("../server/repository");
import serviceModule = require("../server/service");
import type { HmpBankAccount, HmpBankTransaction } from "../../hmp-banking/types";
import type { HmpEmployment, HmpJobAuditEntry } from "../types";
import type { AuditDraft, Database, EmploymentMutation, JobsRepository, Player } from "../server/internal";

const { normalizeJob } = normalizeModule;
const { migrations } = schemaModule;
const { createJobsService } = serviceModule;
const { createRepository } = repositoryModule;

function definition() {
    return {
        id: "professor",
        resource: "hmp-school",
        label: "Hogwarts Faculty",
        grades: [
            { level: 0, label: "Assistant", salary: 10, permissions: ["class.attend"], bankPermissions: ["view"] },
            { level: 5, label: "Professor", salary: 25, permissions: ["class.teach"] },
            { level: 10, label: "Headmaster", salary: 50, permissions: ["employees.manage"], bankPermissions: ["manage"] },
        ],
        banking: { organizationId: "hogwarts", currency: "galleons" },
        payroll: { intervalMs: 60_000, requireDuty: true },
        dutyPoints: [{ id: "hall", position: { x: 1, y: 2, z: 3 } }],
    } as const;
}

/** Same job, but the middle grade may manage employees: the Manager-below-Head shape from the shop design. */
function managed() {
    const base = definition();
    return { ...base, grades: [base.grades[0], { ...base.grades[1], permissions: ["employees.manage"] }, base.grades[2]] };
}

test("keeps generated active-job uniqueness compatible with MySQL foreign keys", () => {
    const employmentSchema = migrations[0].statements[0];
    assert.match(employmentSchema, /active_character_id BIGINT UNSIGNED GENERATED ALWAYS/);
    assert.match(employmentSchema, /fk_hmp_job_employment_character[\s\S]+ON DELETE RESTRICT/);
    assert.doesNotMatch(employmentSchema, /fk_hmp_job_employment_character[\s\S]+ON DELETE CASCADE/);
});

function setup() {
    let clock = 100_000;
    let nextAudit = 1;
    let nextTransaction = 1;
    const player = { id: 7, nickname: "Minerva", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as Player;
    const activeCharacters = new Map<number, { id: number; name: string }>([[7, { id: 12, name: "Minerva McGonagall" }]]);
    const employments = new Map<string, HmpEmployment>();
    const audit: HmpJobAuditEntry[] = [];
    const groups = new Map<string, number>();
    const interactions = new Map<string, { handler?: (context: { player: Player }) => unknown }>();
    const organizations = new Map<string, unknown>();
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const notifications: unknown[] = [];
    const uiRequests: unknown[] = [];
    const uiAnswers: unknown[] = [];
    const answer = async (_player: Player, request: unknown) => { uiRequests.push(request); return uiAnswers.shift() ?? null; };
    const deletedCharacters = new Set<number>();
    const gone = new Set<unknown>();
    const accounts = new Map<string, HmpBankAccount>();
    const transactions: HmpBankTransaction[] = [];
    let ledgerReads = 0;
    let transfersFail = false;
    const key = (characterId: number, jobId: string) => `${characterId}:${jobId}`;
    const copy = (employment: HmpEmployment) => ({ ...employment });

    function appendAudit(draft: AuditDraft): HmpJobAuditEntry {
        const entry: HmpJobAuditEntry = { id: nextAudit++, characterId: draft.characterId, jobId: draft.jobId, action: draft.action, actorCharacterId: draft.actorCharacterId ?? null, fromGrade: draft.fromGrade ?? null, toGrade: draft.toGrade ?? null, resource: draft.resource || "hmp-jobs", reason: draft.reason || "", metadata: draft.metadata || {}, createdAt: new Date(clock) };
        audit.push(entry);
        return entry;
    }

    const repository: JobsRepository = {
        async migrate() {},
        async get(characterId, jobId) { const value = employments.get(key(characterId, jobId)); return value ? copy(value) : null; },
        async payable(characterId, jobId) { const value = employments.get(key(characterId, jobId)); return value?.status === "employed" && !deletedCharacters.has(characterId) ? copy(value) : null; },
        async list(characterId) { return [...employments.values()].filter((entry) => entry.characterId === characterId).map(copy); },
        async employees(jobId, includeTerminated = false) { return [...employments.values()].filter((entry) => entry.jobId === jobId && (includeTerminated || entry.status === "employed")).map(copy); },
        async hire(mutation: EmploymentMutation) {
            const hasActive = [...employments.values()].some((entry) => entry.characterId === mutation.characterId && entry.active && entry.status === "employed");
            const employment: HmpEmployment = { characterId: mutation.characterId, characterName: mutation.characterId === 12 ? "Minerva McGonagall" : `Character ${mutation.characterId}`, jobId: mutation.jobId, grade: mutation.grade!, status: "employed", active: !hasActive, hiredBy: mutation.actorCharacterId, hiredAt: new Date(clock), updatedAt: new Date(clock), terminatedAt: null, lastPaidAt: new Date(clock) };
            employments.set(key(mutation.characterId, mutation.jobId), employment);
            appendAudit({ ...mutation, action: "hired", toGrade: mutation.grade });
            return copy(employment);
        },
        async fire(mutation, check) {
            const employment = employments.get(key(mutation.characterId, mutation.jobId))!;
            const refusal = check?.(employments.get(key(mutation.actorCharacterId!, mutation.jobId)) ?? null, employment);
            if (refusal) return refusal;
            employment.status = "terminated"; employment.active = false; employment.terminatedAt = new Date(clock);
            appendAudit({ ...mutation, action: "fired", fromGrade: employment.grade });
            return copy(employment);
        },
        async setGrade(mutation, check) {
            const employment = employments.get(key(mutation.characterId, mutation.jobId))!;
            const refusal = check?.(employments.get(key(mutation.actorCharacterId!, mutation.jobId)) ?? null, employment);
            if (refusal) return refusal;
            const previous = employment.grade; employment.grade = mutation.grade!; employment.updatedAt = new Date(clock);
            appendAudit({ ...mutation, action: "grade", fromGrade: previous, toGrade: mutation.grade });
            return copy(employment);
        },
        async setActive(mutation) {
            for (const entry of employments.values()) if (entry.characterId === mutation.characterId) entry.active = false;
            const employment = employments.get(key(mutation.characterId, mutation.jobId))!; employment.active = true;
            appendAudit({ ...mutation, action: "active", fromGrade: employment.grade, toGrade: employment.grade });
            return copy(employment);
        },
        async markPaid(characterId, jobId, resource, metadata) {
            const employment = employments.get(key(characterId, jobId))!; employment.lastPaidAt = new Date(clock);
            appendAudit({ characterId, jobId, action: "paid", resource, metadata });
            return copy(employment);
        },
        async audit(draft) { return appendAudit(draft); },
        async history(characterId, jobId, limit) { return audit.filter((entry) => entry.characterId === characterId && (!jobId || entry.jobId === jobId)).slice(-limit).reverse(); },
    };

    function account(id: number, type: "personal" | "organization", owner: number | string, balance: number): HmpBankAccount {
        return { id, number: `HMP-${id}`, type, characterId: type === "personal" ? Number(owner) : null, organizationId: type === "organization" ? String(owner) : null, label: String(owner), currency: "galleons", balance, status: "active", createdAt: new Date(0), updatedAt: new Date(0) };
    }
    accounts.set("organization:hogwarts", account(1, "organization", "hogwarts", 500));

    const banking = {
        organizations: {
            register(value: { id: string }) { organizations.set(value.id, value); return () => organizations.delete(value.id); },
        },
        accounts: {
            async organization(id: string) { return accounts.get(`organization:${id}`) || null; },
            async personal(characterId: number) {
                const accountKey = `personal:${characterId}`;
                if (!accounts.has(accountKey)) accounts.set(accountKey, account(accounts.size + 1, "personal", characterId, 0));
                return accounts.get(accountKey)!;
            },
        },
        transactions: {
            async get(reference: string) { ledgerReads++; return transactions.find((entry) => entry.reference === reference) || null; },
            async transfer(from: HmpBankAccount, to: HmpBankAccount, amount: number, options: { reference: string; resource: string; memo: string; metadata: Record<string, unknown> }) {
                const used = transactions.find((entry) => entry.reference === options.reference);
                if (used?.status === "completed" && used.amount === amount) return used;
                if (used) throw Object.assign(new Error(`Transaction reference '${options.reference}' has already been used.`), { code: "HMP_BANK_REFERENCE" });
                if (transfersFail || from.balance < amount) {
                    transactions.push({ id: nextTransaction++, reference: options.reference, type: "transfer", actorCharacterId: null, fromAccountId: from.id, toAccountId: to.id, currency: "galleons", amount, memo: options.memo, metadata: options.metadata, resource: options.resource, status: "failed", error: "bank account has insufficient funds", createdAt: new Date(clock), appliedAt: null, completedAt: null });
                    throw Object.assign(new Error("bank account has insufficient funds"), { code: "HMP_BANK_FUNDS" });
                }
                from.balance -= amount; to.balance += amount;
                const transaction: HmpBankTransaction = { id: nextTransaction++, reference: options.reference, type: "transfer", actorCharacterId: null, fromAccountId: from.id, toAccountId: to.id, currency: "galleons", amount, memo: options.memo, metadata: options.metadata, resource: options.resource, status: "completed", error: "", createdAt: new Date(clock), appliedAt: new Date(clock), completedAt: new Date(clock) };
                transactions.push(transaction); return transaction;
            },
            async credit(to: HmpBankAccount, amount: number, options: { reference: string; resource: string; memo: string; metadata: Record<string, unknown> }) {
                to.balance += amount;
                const transaction: HmpBankTransaction = { id: nextTransaction++, reference: options.reference, type: "credit", actorCharacterId: null, fromAccountId: null, toAccountId: to.id, currency: "galleons", amount, memo: options.memo, metadata: options.metadata, resource: options.resource, status: "completed", error: "", createdAt: new Date(clock), appliedAt: new Date(clock), completedAt: new Date(clock) };
                transactions.push(transaction); return transaction;
            },
        },
    };

    const service = createJobsService({
        repository,
        core: {
            characters: { active: (value: Player) => activeCharacters.get(value.id) || null },
            groups: {
                async setCharacter(characterId: number, group: string, grade: number) { groups.set(`${characterId}:${group}`, grade); return { scope: "character", key: group, grade, metadata: {} }; },
                async removeCharacter(characterId: number, group: string) { return groups.delete(`${characterId}:${group}`); },
            },
        } as never,
        banking: banking as never,
        interact: { register(value: { id: string; handler?: (context: { player: Player }) => unknown }) { interactions.set(value.id, value); return () => interactions.delete(value.id); } } as never,
        ui: { notify(_player: Player, value: unknown) { notifications.push(value); return true; }, context: answer, input: answer, alert: answer, close() { return true; } } as never,
        // Refuses an event that names a player marked as gone.
        events: { emit(name, payload) { if (gone.has((payload as { player?: unknown }).player)) throw new Error("Entity handle '7' is not valid!"); emitted.push({ name, payload }); } },
        logger: { info: () => true, warn: () => true, error: () => true },
        migrations: [], now: () => clock,
        setInterval: (() => ({})) as never,
        clearInterval: (() => undefined) as never,
    });

    return { service, player, activeCharacters, deletedCharacters, gone, repository, employments, audit, groups, interactions, organizations, emitted, accounts, transactions, uiRequests, uiAnswers,
        advance(milliseconds: number) { clock += milliseconds; },
        ledgerReads: () => ledgerReads,
        failTransfers(value: boolean) { transfersFail = value; },
        failedTransaction(reference: string) {
            transactions.push({ id: nextTransaction++, reference, type: "transfer", actorCharacterId: null, fromAccountId: 1, toAccountId: 2, currency: "galleons", amount: 25, memo: "", metadata: {}, resource: "hmp-jobs", status: "failed", error: "", createdAt: new Date(clock), appliedAt: null, completedAt: null });
        },
    };
}

test("normalizes jobs, cumulative grades, payroll and duty points", () => {
    const job = normalizeJob(definition());
    assert.strictEqual(job.group, "job:professor");
    assert.strictEqual(job.payroll?.source, "organization");
    assert.strictEqual(job.dutyPoints?.[0].radius, 250);
    assert.throws(() => normalizeJob({ ...definition(), grades: [definition().grades[0], definition().grades[0]] }), /duplicated/);
    assert.strictEqual(normalizeJob({ ...definition(), banking: false, payroll: { intervalMs: 60_000, source: "system" } }).payroll?.source, "system");
    assert.throws(() => normalizeJob({ ...definition(), banking: false, payroll: { intervalMs: 60_000, source: "organization" } }), /needs banking/);
});

test("registers banking and duty integrations and cleans them by owner", async () => {
    const state = setup();
    await state.service.start();
    const dispose = state.service.jobs.register(definition());
    assert.ok(state.organizations.has("hogwarts"));
    assert.ok(state.interactions.has("job:professor:duty:hall"));
    assert.strictEqual(dispose(), true);
    assert.strictEqual(dispose(), false);
    assert.strictEqual(state.organizations.size, 0);
    assert.strictEqual(state.interactions.size, 0);
});

test("persists employment, mirrors core groups and inherits permissions", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    const hired = await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    assert.strictEqual(hired.active, true);
    assert.strictEqual(state.groups.get("12:job:professor"), 5);
    assert.strictEqual(await state.service.permissions.has(state.player, "class.attend"), true);
    assert.strictEqual(await state.service.permissions.has(state.player, "class.teach"), true);
    assert.strictEqual(await state.service.permissions.has(state.player, "employees.manage"), false);
    await state.service.employment.setGrade(12, "professor", 10, { resource: "test" });
    assert.strictEqual(state.groups.get("12:job:professor"), 10);
    assert.strictEqual(await state.service.permissions.has(12, "employees.manage", "professor"), true);
    const fired = await state.service.employment.fire(12, "professor", { resource: "test" });
    assert.strictEqual(fired.status, "terminated");
    assert.strictEqual(state.groups.has("12:job:professor"), false);
});

test("tracks one duty job, audits transitions and clocks out only when a switch goes ahead", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    const duty = await state.service.duty.set(state.player, "professor", true);
    assert.strictEqual(duty?.characterId, 12);
    assert.strictEqual(state.service.duty.isOnDuty(state.player, "professor"), true);
    await state.service.maySwitch({ player: state.player, allow: false, reason: "a bank operation is running" });
    assert.strictEqual(state.service.duty.isOnDuty(state.player, "professor"), true);
    assert.ok(!state.audit.some((entry) => entry.action === "duty_off"), "a refused switch ended the duty");
    await state.service.maySwitch({ player: state.player, allow: true });
    state.service.disconnect(state.player);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(state.service.duty.get(state.player), null);
    assert.ok(state.audit.some((entry) => entry.action === "duty_on"));
    assert.ok(state.audit.some((entry) => entry.action === "duty_off"));
});

test("a job switch audits and announces the duty it ends, once", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    state.service.jobs.register({ ...definition(), id: "auror", label: "Aurors", group: "job:auror", banking: { organizationId: "ministry", currency: "galleons" } });
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.employment.hire(state.player, "auror", 5, { resource: "test" });
    const duties = () => state.emitted.filter((entry) => entry.name === "hmp:jobs:duty").map((entry) => entry.payload as { player: unknown; job: { id: string }; onDuty: boolean }).map((entry) => [entry.job.id, entry.onDuty, entry.player === state.player]);
    const ended = () => state.audit.filter((entry) => entry.action === "duty_off").map((entry) => [entry.jobId, entry.metadata.switchedTo]);

    await state.service.duty.set(state.player, "professor", true);
    await state.service.employment.setActive(state.player, "auror", { resource: "test" });
    assert.strictEqual(state.service.duty.get(state.player), null);
    assert.deepStrictEqual(duties(), [["professor", true, true], ["professor", false, true]]);
    assert.deepStrictEqual(ended(), [["professor", "auror"]]);

    await state.service.duty.set(state.player, "auror", true);
    await state.service.duty.set(state.player, "professor", true);
    assert.deepStrictEqual(duties().slice(2), [["auror", true, true], ["auror", false, true], ["professor", true, true]]);
    assert.deepStrictEqual(ended().slice(1), [["auror", "professor"]], "going on duty for another job ended the old duty twice");
});

test("announces the end of duty while the player can still be named", async () => {
    const endings: Array<[string, (state: ReturnType<typeof setup>) => unknown]> = [
        ["they leave the server", (state) => state.service.disconnect(state.player)],
        ["they clock out", (state) => state.service.duty.set(state.player, "professor", false)],
        ["they take up another job", (state) => state.service.employment.setActive(state.player, "auror", { resource: "test" })],
        ["they are dismissed", (state) => state.service.employment.fire(state.player, "professor", { resource: "test" })],
    ];
    for (const [label, end] of endings) for (const auditFails of [false, true]) {
        const state = setup();
        await state.service.start();
        state.service.jobs.register(definition());
        state.service.jobs.register({ ...definition(), id: "auror", label: "Aurors", group: "job:auror", banking: { organizationId: "ministry", currency: "galleons" } });
        await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
        await state.service.employment.hire(state.player, "auror", 5, { resource: "test" });
        await state.service.duty.set(state.player, "professor", true);
        state.emitted.length = 0;
        const audit = state.repository.audit;
        // The player is gone by the time the audit is written.
        state.repository.audit = async (draft) => { state.gone.add(state.player); if (auditFails) throw new Error("database went away"); return audit(draft); };
        await Promise.resolve(end(state)).catch((error: Error) => { assert.match(error.message, /database went away/, label); });
        await new Promise((resolve) => setImmediate(resolve));
        const duties = state.emitted.filter((entry) => entry.name === "hmp:jobs:duty").map((entry) => entry.payload as { player: unknown; job: { id: string }; onDuty: boolean });
        assert.deepStrictEqual(duties.map((entry) => [entry.job.id, entry.onDuty, entry.player === state.player]), [["professor", false, true]], `${label}${auditFails ? ", the audit fails" : ""}`);
        assert.strictEqual(state.audit.some((entry) => entry.action === "duty_off"), !auditFails, label);
    }
});

test("announces going on duty before anything that ends it again", async () => {
    const endings: Array<[string, ((state: ReturnType<typeof setup>) => unknown) | null, boolean[]]> = [
        ["the audit is slow", null, [true]],
        ["they clock out", (state) => state.service.duty.set(state.player, "professor", false), [true, false]],
        ["they leave the server", (state) => state.service.disconnect(state.player), [true, false]],
        ["they take up another job", (state) => state.service.employment.setActive(state.player, "auror", { resource: "test" }), [true, false]],
        ["they are dismissed", (state) => state.service.employment.fire(state.player, "professor", { resource: "test" }), [true, false]],
    ];
    for (const [label, end, expected] of endings) for (const auditFails of [false, true]) {
        const state = setup();
        await state.service.start();
        state.service.jobs.register(definition());
        state.service.jobs.register({ ...definition(), id: "auror", label: "Aurors", group: "job:auror", banking: { organizationId: "ministry", currency: "galleons" } });
        await state.service.employment.hire(state.player, "auror", 5, { resource: "test" });
        await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
        state.emitted.length = 0;
        const duties = () => state.emitted.filter((entry) => entry.name === "hmp:jobs:duty").map((entry) => (entry.payload as { onDuty: boolean }).onDuty);
        const audit = state.repository.audit;
        const writing = new Promise<() => void>((reached) => {
            state.repository.audit = async (draft) => {
                if (draft.action === "duty_on") { await new Promise<void>(reached); if (auditFails) throw new Error("database went away"); }
                return audit(draft);
            };
        });
        const going = state.service.duty.set(state.player, "professor", true).then(() => null, (error: Error) => error.message);
        const finishWriting = await writing;
        await end?.(state);
        assert.deepStrictEqual(duties(), expected, `${label}, while the audit is being written`);
        finishWriting();
        assert.strictEqual(await going, auditFails ? "database went away" : null, label);
        assert.deepStrictEqual(duties(), expected, `${label}, once the audit is ${auditFails ? "refused" : "written"}`);
    }
});

test("an event that cannot be sent does not stop what raised it", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    state.gone.add(state.player);
    await state.service.duty.set(state.player, "professor", false);
    assert.ok(state.audit.some((entry) => entry.action === "duty_off"));
});

test("nobody goes on duty after they left or changed character", async () => {
    const state = setup();
    await state.service.start();
    let during = () => {};
    state.service.jobs.register({ ...definition(), canDuty: async () => { await Promise.resolve(); during(); return true; } });
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    for (const now of [null, { id: 13, name: "Pomona Sprout" }]) {
        state.activeCharacters.set(7, { id: 12, name: "Minerva McGonagall" });
        during = () => { if (now) state.activeCharacters.set(7, now); else state.activeCharacters.delete(7); state.service.disconnect(state.player); };
        assert.strictEqual(await state.service.duty.set(state.player, "professor", true), null);
        assert.deepStrictEqual(state.service.duty.list(), [], now ? "the old character went on duty" : "an offline character went on duty");
    }
    assert.ok(!state.audit.some((entry) => entry.action === "duty_on"));
});

test("pays funded salaries only when due and on duty", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await assert.rejects(state.service.payroll.pay(12, "professor"), /on duty/);
    await state.service.duty.set(state.player, "professor", true);
    state.advance(60_000);
    const paid = await state.service.payroll.run("professor");
    assert.strictEqual(paid.length, 1);
    assert.strictEqual(paid[0].transaction.amount, 25);
    assert.strictEqual(state.accounts.get("organization:hogwarts")?.balance, 475);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 25);
    assert.ok(state.audit.some((entry) => entry.action === "paid"));
    assert.strictEqual((await state.service.payroll.run("professor")).length, 0);
});

test("refuses a direct payment to a deleted character", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    state.deletedCharacters.add(12);
    await assert.rejects(state.service.payroll.pay(12, "professor"), { code: "HMP_JOBS_EMPLOYMENT" });
    assert.strictEqual(state.transactions.length, 0);
    assert.strictEqual(state.accounts.get("personal:12")?.balance ?? 0, 0);
});

test("leaves the ledger alone while the employer is short and pays after the top-up", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    state.accounts.get("organization:hogwarts")!.balance = 10;
    for (let tick = 0; tick < 30; tick++) {
        state.advance(60_000);
        assert.strictEqual((await state.service.payroll.run("professor")).length, 0);
    }
    assert.strictEqual(state.transactions.length, 0);
    state.accounts.get("organization:hogwarts")!.balance = 500;
    state.advance(60_000);
    const paid = await state.service.payroll.run("professor");
    assert.strictEqual(paid.length, 1);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 25);
    assert.doesNotMatch(paid[0].transaction.reference, /:r\d+$/);
});

test("records a completed salary after a grade change and uses the new rate next period", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    state.advance(60_000);

    const markPaid = state.repository.markPaid;
    state.repository.markPaid = async () => { throw new Error("employment update timed out"); };
    assert.strictEqual((await state.service.payroll.run("professor")).length, 0);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 25);
    assert.strictEqual(state.audit.filter((entry) => entry.action === "paid").length, 0);

    state.repository.markPaid = markPaid;
    await state.service.employment.setGrade(state.player, "professor", 10, { resource: "test" });
    const recovered = await state.service.payroll.run("professor");
    assert.strictEqual(recovered[0]?.transaction.id, state.transactions[0].id);
    assert.strictEqual(state.transactions.length, 1);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 25);
    assert.deepStrictEqual(state.audit.filter((entry) => entry.action === "paid").map((entry) => entry.metadata.amount), [25]);
    assert.strictEqual((await state.service.payroll.run("professor")).length, 0);

    state.advance(60_000);
    const next = await state.service.payroll.run("professor");
    assert.strictEqual(next[0]?.transaction.amount, 50);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 75);
    assert.strictEqual(state.accounts.get("organization:hogwarts")?.balance, 425);
    assert.strictEqual(state.emitted.filter((entry) => entry.name === "hmp:jobs:paid").length, 2);
});

test("retries a failed salary transfer once per pay interval", async () => {
    const state = setup();
    await state.service.start();
    const job = definition();
    state.service.jobs.register({ ...job, payroll: { ...job.payroll, intervalMs: 600_000 } });
    await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    state.failTransfers(true);
    state.advance(600_000);
    for (let tick = 0; tick < 30; tick++) {
        assert.strictEqual((await state.service.payroll.run("professor")).length, 0);
        state.advance(60_000);
    }
    assert.strictEqual(state.transactions.length, 3);
    state.failTransfers(false);
    const paid = await state.service.payroll.run("professor");
    assert.strictEqual(paid.length, 1);
    assert.match(paid[0].transaction.reference, /:r3$/);
    assert.strictEqual(state.accounts.get("personal:12")?.balance, 25);
    state.advance(600_000);
    const next = await state.service.payroll.run("professor");
    assert.strictEqual(next.length, 1);
    assert.doesNotMatch(next[0].transaction.reference, /:r\d+$/);
});

test("finds the next payroll attempt after a restart in a few reads", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(definition());
    const employment = await state.service.employment.hire(state.player, "professor", 5, { resource: "test" });
    await state.service.duty.set(state.player, "professor", true);
    const due = new Date(employment.lastPaidAt!).getTime() + 60_000;
    const base = `jobpay:professor:12:${Math.floor(due / 1000).toString(36)}`;
    for (let attempt = 0; attempt < 1_000; attempt++) state.failedTransaction(attempt ? `${base}:r${attempt.toString(36)}` : base);
    state.advance(60_000);
    const before = state.ledgerReads();
    const paid = await state.service.payroll.run("professor");
    assert.strictEqual(paid[0]?.transaction.reference, `${base}:r${(1_000).toString(36)}`);
    assert.ok(state.ledgerReads() - before <= 24, `${state.ledgerReads() - before} reads`);
});

test("rank decisions use the employments at the write and audit the locked grades", async () => {
    const s = setup();
    await s.service.start();
    s.service.jobs.register(managed());
    const api = s.service.employment;
    await api.hire(10, "professor", 10, { resource: "test" });
    await api.hire(20, "professor", 0, { resource: "test" });
    const manager = s.employments.get("10:professor")!;
    const target = s.employments.get("20:professor")!;
    const actor = { resource: "test", actor: 10 };
    const fire = s.repository.fire;
    s.repository.fire = (...args) => {
        target.grade = 10;
        return fire(...args);
    };
    await assert.rejects(api.fire(20, "professor", actor), { code: "HMP_JOBS_RANK" });
    assert.strictEqual(target.status, "employed");
    assert.strictEqual(s.audit.at(-1)?.fromGrade, 10);
    target.grade = 0;
    const change = s.repository.setGrade;
    s.repository.setGrade = (...args) => {
        manager.grade = 5;
        return change(...args);
    };
    await assert.rejects(api.setGrade(20, "professor", 5, actor), /appoint/);
    assert.strictEqual(target.grade, 0);
    assert.strictEqual(s.audit.at(-1)?.metadata.actorGrade, 5);
    s.repository.setGrade = change;
    manager.grade = 10;
    assert.strictEqual((await api.setGrade(20, "professor", 5, actor)).grade, 5);
    s.repository.fire = fire;
    assert.strictEqual((await api.fire(20, "professor", actor)).status, "terminated");
});

test("caps hiring, grade changes and dismissal below the actor's own grade", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(managed());
    const employment = state.service.employment;

    // hmp-admin seats the Head; a resource passing no actor seats the Manager.
    assert.strictEqual((await employment.hire(10, "professor", 10, { resource: "hmp-admin", actor: 99, reason: "Seat the Head" })).grade, 10);
    assert.strictEqual((await employment.hire(20, "professor", 5, { resource: "test" })).grade, 5);

    // Manager hires at 0 (ok), at 5 and 10 (refused).
    assert.strictEqual((await employment.hire(30, "professor", 0, { resource: "test", actor: 20 })).grade, 0);
    await assert.rejects(employment.hire(31, "professor", 5, { resource: "test", actor: 20 }), { code: "HMP_JOBS_RANK", message: /appoint a grade at or above your own/ });
    await assert.rejects(employment.hire(31, "professor", 10, { resource: "test", actor: 20 }), /appoint a grade at or above your own/);
    assert.strictEqual(await employment.get(31, "professor"), null);

    // Manager fires the Assistant (ok) but not the Head, and cannot promote themselves.
    assert.strictEqual((await employment.fire(30, "professor", { resource: "test", actor: 20 })).status, "terminated");
    await assert.rejects(employment.fire(10, "professor", { resource: "test", actor: 20 }), /dismiss an employee at or above your own grade/);
    await assert.rejects(employment.setGrade(20, "professor", 10, { resource: "test", actor: 20 }), /manage an employee at or above your own grade/);
    assert.strictEqual((await employment.get(10, "professor"))?.status, "employed");
    assert.strictEqual((await employment.get(20, "professor"))?.grade, 5);

    // Head promotes the Manager to 10 (refused, ties) but may demote them.
    await assert.rejects(employment.setGrade(20, "professor", 10, { resource: "test", actor: 10 }), /appoint a grade at or above your own/);
    assert.strictEqual((await employment.setGrade(20, "professor", 0, { resource: "test", actor: 10 })).grade, 0);

    // Non-employees have no rank to act from; hmp-admin bypasses the cap entirely.
    await assert.rejects(employment.setGrade(20, "professor", 5, { resource: "test", actor: 40 }), /not employed by/);
    assert.strictEqual((await employment.setGrade(20, "professor", 5, { resource: "hmp-admin", actor: 40 })).grade, 5);

    // Every refusal is a denied ledger row against the target naming the probing actor.
    const denied = state.audit.filter((entry) => entry.action === "denied");
    assert.deepStrictEqual(denied.map((entry) => [entry.actorCharacterId, entry.characterId, entry.metadata.attempted]), [[20, 31, "hire"], [20, 31, "hire"], [20, 10, "fire"], [20, 20, "grade"], [10, 20, "grade"], [40, 20, "grade"]]);
    assert.strictEqual(denied[0].toGrade, 5);
    assert.strictEqual(denied[0].fromGrade, null);
    assert.strictEqual(denied[0].metadata.actorGrade, 5);
    assert.strictEqual(denied[0].resource, "test");
    assert.match(denied[0].reason, /appoint a grade at or above your own/);
    assert.strictEqual(denied[2].fromGrade, 10);
    assert.strictEqual(denied[4].fromGrade, 5);
    assert.strictEqual(denied[4].toGrade, 10);
    assert.strictEqual(denied[5].metadata.actorGrade, null);
    assert.strictEqual(state.groups.get("10:job:professor"), 10);
});

test("management menu hides grades and greys out employees at or above the manager's own", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(managed());
    const employment = state.service.employment;
    await employment.hire(10, "professor", 10, { resource: "test" });
    await employment.hire(12, "professor", 5, { resource: "test" });
    await employment.hire(30, "professor", 0, { resource: "test" });

    state.uiAnswers.push("hire", { characterId: 31, grade: "0", reason: "Intake" });
    const hired = await state.service.ui.manage(state.player, "professor") as HmpEmployment;
    assert.strictEqual(hired.characterId, 31);
    assert.strictEqual(hired.grade, 0);
    assert.strictEqual(hired.hiredBy, 12);

    const [staff, form] = state.uiRequests as [{ options: Array<{ id: string; disabled?: boolean }> }, { fields: Array<{ name: string; default?: string; options?: Array<{ value: string }> }> }];
    const option = (id: string) => staff.options.find((entry) => entry.id === id)!;
    assert.strictEqual(option("hire").disabled, false);
    assert.strictEqual(option("employee:10").disabled, true);
    assert.strictEqual(option("employee:12").disabled, true);
    assert.strictEqual(option("employee:30").disabled, false);
    const gradeField = form.fields.find((field) => field.name === "grade")!;
    assert.deepStrictEqual(gradeField.options!.map((entry) => entry.value), ["0"]);
    assert.strictEqual(gradeField.default, "0");

    // Selecting an outranked employee is refused even when a client ignores `disabled`.
    state.uiAnswers.push("employee:10");
    await assert.rejects(state.service.ui.manage(state.player, "professor"), { code: "HMP_JOBS_RANK" });
    assert.strictEqual((await employment.get(10, "professor"))?.status, "employed");
});

test("the management menu reaches every employee of a job too big for one menu", async () => {
    const state = setup();
    await state.service.start();
    state.service.jobs.register(managed());
    await state.service.employment.hire(12, "professor", 5, { resource: "test" });
    for (let id = 100; id < 130; id++) await state.service.employment.hire(id, "professor", 0, { resource: "test" });
    const ids = (index: number) => (state.uiRequests[index] as { options: Array<{ id: string }> }).options.map((entry) => entry.id);
    await state.service.ui.manage(state.player, "professor");
    assert.strictEqual(ids(0).length, 32, "31 employees and Hire still fit one menu");
    assert.ok(!ids(0).some((id) => id.startsWith("page:")));

    for (let id = 130; id < 170; id++) await state.service.employment.hire(id, "professor", 0, { resource: "test" });
    state.uiRequests.length = 0;
    state.uiAnswers.push("page:1", "page:2", "page:1", "page:2", "employee:169", "fire", "confirm");
    await state.service.ui.manage(state.player, "professor");
    const seen = [0, 1, 2].flatMap(ids);
    assert.ok([0, 1, 2].every((index) => ids(index).length <= 32));
    assert.strictEqual(new Set(seen.filter((id) => id.startsWith("employee:"))).size, 71, "some employees were on no page");
    assert.deepStrictEqual([0, 1, 2].map((index) => ids(index).filter((id) => id.startsWith("page:"))), [["page:1"], ["page:2", "page:0"], ["page:1"]]);
    assert.strictEqual((await state.service.employment.get(169, "professor"))?.status, "terminated");
});

test("reads the last payday as the stored instant, whatever the session time zone", async () => {
    const paidAt = Date.UTC(2026, 11, 12, 10, 0, 0);
    const queries: string[] = [];
    const database = {
        transaction() { throw new Error("not used"); },
        async query(sql: string) {
            queries.push(sql);
            return [{
                character_id: "12", character_name: "Minerva McGonagall", job_id: "professor", grade: "5", status: "employed", is_active: 1, hired_by: null,
                hired_at: "2026-12-01 09:00:00", updated_at: "2026-12-01 09:00:00", terminated_at: null,
                last_paid_at: "2026-12-12 19:00:00", last_paid_epoch: String(paidAt / 1000),
            }];
        },
    } as unknown as Database;

    const [employment] = await createRepository(database).employees("professor");
    assert.match(queries[0]!, /UNIX_TIMESTAMP\(employment\.last_paid_at\) AS last_paid_epoch/);
    assert.strictEqual(new Date(employment!.lastPaidAt!).getTime(), paidAt);
});

test("leaves a deleted character out of a job's current employees, and so out of payroll", async () => {
    const queries: string[] = [];
    const repository = createRepository({ transaction() { throw new Error("not used"); }, async query(sql: string) { queries.push(sql); return []; } } as unknown as Database);
    await repository.employees("professor");
    await repository.employees("professor", true);
    assert.match(queries[0]!, /employment\.status = 'employed' AND character_row\.status = 'active'/);
    assert.doesNotMatch(queries[1]!, /character_row\.status/, "the full history still names them");
});

test("reads only current employment of a character that still exists as payable", async () => {
    const statements: string[] = [];
    const repository = createRepository({ transaction: async () => undefined, single: async (sql: string) => { statements.push(sql); return null; } } as unknown as Database);
    assert.strictEqual(await repository.payable(12, "professor"), null);
    assert.match(statements[0], /employment\.status = 'employed' AND character_row\.status = 'active'/);
});
