import normalizeModule = require("../shared/normalize");
import messagesModule = require("./messages");
import type {
    HmpInteractPlayer,
    HmpInteractionContext,
    HmpInteractionDefinition,
    HmpInteractionOption,
    HmpInteractionRequirements,
} from "../types";
import type { InteractCharacter, InteractCharacters, InteractDependencies, InteractEntities, InteractService } from "./internal";

const { clean, normalizeInteraction, publicZone } = normalizeModule;
const { DEFAULT_MESSAGES, fillMessage, normalizeMessages } = messagesModule;

interface InteractionFlow {
    handlerSince: number | null;
    characterId: number | undefined;
}

interface GateResult {
    ok: boolean;
    reason: string;
}

function distance(left: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }): number {
    return Math.hypot(Number(left.x) - Number(right.x), Number(left.y) - Number(right.y), Number(left.z) - Number(right.z));
}

function worldObjectKey(id: string): string {
    return `hmp-interact:${id}`;
}

/** Centimetres over the pawn origin for a character's nameplate; matches the mod's player nameplates. */
const CHARACTER_LABEL_HEIGHT = 100;

/** How long a running handler keeps its player from another interaction, so one that never settles cannot lock them out. */
const HANDLER_HOLD_MS = 10_000;

type InteractionCharacter = NonNullable<HmpInteractionDefinition["character"]>;

/** Refuses a clip or wand the body cannot take, on a host that can tell, before anything is created. */
function fits(characters: InteractCharacters, character: InteractionCharacter, id: string): void {
    if (character.clip && typeof characters.canPlayClip === "function" && !characters.canPlayClip(character.characterId)) {
        throw new TypeError(`interaction '${id}' character '${character.characterId}' cannot play a clip`);
    }
    if (character.wand && typeof characters.canHoldWand === "function" && !characters.canHoldWand(character.characterId)) {
        throw new TypeError(`interaction '${id}' character '${character.characterId}' cannot hold a wand`);
    }
}

/** Loops the idle clip and puts the wand and prop in hand; a host before character clips shows none of them. */
function hold(handle: InteractCharacter, character: InteractionCharacter): void {
    if (character.clip && typeof handle.playClip === "function") handle.playClip(character.clip);
    if (character.wand && typeof handle.setWand === "function") {
        handle.setWand(true, typeof character.wand === "string" ? character.wand : undefined);
    }
    const prop = character.prop;
    if (prop && typeof handle.equipProp === "function") {
        handle.equipProp(prop.path, prop.offset ? { socket: prop.socket, offset: prop.offset } : { socket: prop.socket });
    }
}

function createInteractService<P extends HmpInteractPlayer>(dependencies: InteractDependencies<P>): InteractService<P> {
    const messages = normalizeMessages(dependencies.messages);
    const { core, inventory, ui, events, logger } = dependencies;
    const now = dependencies.now || Date.now;
    const startedAt = now();
    const entityPrompts = dependencies.entityPrompts !== false && Boolean(dependencies.entities);
    const interactions = new Map<string, HmpInteractionDefinition<P>>();
    const activePlayers = new Map<number, InteractionFlow>();
    const lockedInteractions = new Set<string>();
    const cooldowns = new Map<string, number>();
    const lastTriggers = new Map<number, number>();
    /** Interaction id -> the player seated on it, until their client reports them standing. */
    const seats = new Map<string, number>();
    /** Players whose snapshots carry each zone's radius, for the closed-test outlines. */
    const outlined = new Set<number>();
    /** Player id -> the snapshot their client was last sent, without its revision: the same one is not sent again. */
    const sentSnapshots = new Map<number, string>();
    /** Player id -> the moving interactions last reported within their prompt distance, id -> rounded cm. */
    const nearby = new Map<number, Map<string, number>>();
    /** Players whose client was sent a snapshot since their last scan: a restarted client has no list, so it is sent again. */
    const resendNearby = new Set<number>();
    /** During a scan, each followed entity as resolved once for every player; null outside a scan. */
    let scanResolved: Map<string, ReturnType<InteractEntities["resolve"]>> | null = null;
    let warnedEntities = false;
    let warnedRides = false;
    let entityTimer: unknown;
    let revision = 0;
    let stopped = false;

    function playerId(player: P): number {
        const id = Number(player?.id);
        if (!Number.isSafeInteger(id) || id < 0 || typeof player?.emit !== "function") throw new TypeError("a connected player is required");
        return id;
    }

    function emit(player: P, eventName: string, payload: unknown): boolean {
        try { player.emit(eventName, JSON.stringify(payload)); return true; }
        catch (_) { return false; }
    }

    function locationContext(player: P): HogwartsMpPlayerLocation | null | undefined {
        if (typeof player.location !== "function") return undefined;
        try { return player.location(); }
        catch (_) { return null; }
    }

    function matchesContext(definition: HmpInteractionDefinition<P>, location: ReturnType<typeof locationContext>): boolean {
        if (location === null) return false;
        if (!definition.areaId && !definition.regionId) return true;
        if (!location) return false;
        if (definition.areaId && definition.areaId.toLowerCase() !== location.areaId.toLowerCase()) return false;
        return !definition.regionId || definition.regionId.toLowerCase() === location.regionId.toLowerCase();
    }

    /** Whether a moving interaction is live for this server at all. */
    function followable(definition: HmpInteractionDefinition<P>): boolean {
        return !definition.entity || entityPrompts;
    }

    /** A seat on a world object, which its sitter rides. */
    function ridden(definition: HmpInteractionDefinition<P>): boolean {
        return Boolean(definition.seat && definition.entity?.kind === "worldObject");
    }

    /** Whether the host can carry this player on the seat's object; before ArcaneMP 1.17 the seat stays inert, with one warning. */
    function canRide(player: P, definition: HmpInteractionDefinition<P>): boolean {
        if (!ridden(definition) || (typeof player.attachTo === "function" && typeof player.detach === "function" && typeof player.attachment === "function")) return true;
        if (!warnedRides) {
            warnedRides = true;
            logger.warn(`[hmp-interact] '${definition.id}' seats players on a world object, which needs ArcaneMP 1.17 or newer; it stays inert`);
        }
        return false;
    }

    /** Where the interaction is for this player now: its position, or its entity's while it shares their world. */
    function anchorOf(player: P, definition: HmpInteractionDefinition<P>): { x: number; y: number; z: number } | null {
        const followed = definition.entity;
        if (!followed) return definition.position || null;
        if (!entityPrompts || (followed.kind === "player" && followed.id === Number(player.id))) return null;
        // A scan measures every player against every followed entity; the host lists a kind's entities on each
        // resolve, so a scan resolves each entity once.
        const key = `${followed.kind}:${followed.id}`;
        let found: ReturnType<InteractEntities["resolve"]> = null;
        if (scanResolved?.has(key)) found = scanResolved.get(key) || null;
        else {
            try { found = dependencies.entities?.resolve(followed.kind, followed.id) || null; }
            catch (_) { found = null; }
            scanResolved?.set(key, found);
        }
        const position = found?.position;
        if (!position || ![position.x, position.y, position.z].every((value) => Number.isFinite(Number(value)))) return null;
        if (Number(found?.virtualWorld || 0) !== Number(player.virtualWorld || 0)) return null;
        return { x: Number(position.x), y: Number(position.y), z: Number(position.z) };
    }

    function snapshot(player: P) {
        const virtualWorld = Number(player.virtualWorld || 0);
        const outlines = outlined.has(player.id);
        const location = locationContext(player);
        return {
            ...(outlines ? { outlines } : {}),
            ...(dependencies.swallowKey === false ? { swallowKey: false } : {}),
            ...(messages.standUp === DEFAULT_MESSAGES.standUp ? {} : { standUp: messages.standUp }),
            interactions: [...interactions.values()]
                .filter((definition) => definition.virtualWorld === undefined || definition.virtualWorld === virtualWorld)
                .filter((definition) => followable(definition) && canRide(player, definition) && matchesContext(definition, location))
                .filter((definition) => !(definition.entity?.kind === "player" && definition.entity.id === Number(player.id)))
                .map((definition) => outlines ? { ...publicZone(definition), radius: definition.radius } : publicZone(definition)),
        };
    }

    /** Sends a player their snapshot, unless `changedOnly` and their client was sent the same one last; says if it went out. */
    function sendSnapshot(player: P, changedOnly: boolean): boolean {
        const owner = playerId(player);
        const current = snapshot(player);
        const json = JSON.stringify(current);
        if (changedOnly && sentSnapshots.get(owner) === json) return false;
        const sent = emit(player, "hmp-interact:snapshot", { revision, ...current });
        if (sent) sentSnapshots.set(owner, json);
        else sentSnapshots.delete(owner);
        return sent;
    }

    function sync(player: P): boolean {
        const owner = playerId(player);
        if (entityPrompts) resendNearby.add(owner);
        return sendSnapshot(player, false);
    }

    /** The player's area or region changed: sends their snapshot when that shows them other interactions. */
    function relocated(player: P): boolean {
        const sent = sendSnapshot(player, true);
        if (sent && entityPrompts) resendNearby.add(playerId(player));
        return sent;
    }

    function setOutlines(player: P, enabled?: boolean): boolean {
        const owner = playerId(player);
        const next = enabled ?? !outlined.has(owner);
        if (next) outlined.add(owner);
        else outlined.delete(owner);
        sync(player);
        return next;
    }

    // Registration is synchronous. Send only the final static registry from a burst of changes.
    // Seats and moving prompts need the snapshot before their seat and proximity messages.
    let pendingBroadcast: ReturnType<typeof setImmediate> | undefined;
    function broadcast(): void {
        if (pendingBroadcast) clearImmediate(pendingBroadcast);
        pendingBroadcast = undefined;
        if (stopped) return;
        for (const player of dependencies.players()) {
            try { sendSnapshot(player, true); }
            catch (error) { logger.warn("[hmp-interact] could not build snapshot", error); }
        }
    }

    function registryChanged(definition: HmpInteractionDefinition<P>, previous?: HmpInteractionDefinition<P>): void {
        if (definition.seat || definition.entity || previous?.seat || previous?.entity) return broadcast();
        if (!pendingBroadcast) pendingBroadcast = setImmediate(() => {
            pendingBroadcast = undefined;
            try { broadcast(); }
            catch (error) { logger.error("[hmp-interact] registry broadcast failed", error); }
        });
    }

    function owns(definition: HmpInteractionDefinition<P> | undefined): boolean {
        return Boolean(definition && (definition.object || definition.character));
    }

    function publish(definition: HmpInteractionDefinition<P>): void {
        // A prop and a character stand at a fixed position; a moving interaction never takes either.
        const at = definition.position;
        if (!at) return;
        const object = definition.object;
        if (object && dependencies.worldObjects) {
            const created = dependencies.worldObjects.create(worldObjectKey(definition.id), object.model, {
                ...at,
                pitch: object.pitch,
                yaw: object.yaw,
                roll: object.roll,
                scale: object.scale,
                collision: object.collision,
                streamRange: object.streamRange,
                drawDistance: object.drawDistance,
                animation: object.animation,
                material: object.material,
                startFx: object.startFx,
            });
            // A server that warns-and-returns instead of throwing would otherwise leave a registered zone
            // whose prompt works and whose mesh never appears.
            if (!created) throw new Error(`world object for '${definition.id}' was refused (model: ${String(object.model)})`);
        }
        const character = definition.character;
        const characters = dependencies.characters;
        if (character && characters) {
            fits(characters, character, definition.id);
            // The optional nameplate sits at player-nameplate height, independent of the chest-level prompt.
            const created = characters.create(worldObjectKey(definition.id), character.characterId, {
                ...at,
                yaw: character.yaw,
                scale: character.scale,
                label: character.label,
                promptHeight: CHARACTER_LABEL_HEIGHT,
                ...(character.look === undefined ? {} : { look: character.look }),
            });
            if (!created) throw new Error(`character for '${definition.id}' was refused (id: ${character.characterId})`);
            try { hold(created, character); }
            catch (error) {
                characters.destroy(worldObjectKey(definition.id));
                throw error;
            }
        }
    }

    function unpublish(definition: HmpInteractionDefinition<P>): void {
        if (definition.object && dependencies.worldObjects) dependencies.worldObjects.destroy(worldObjectKey(definition.id));
        if (definition.character && dependencies.characters) dependencies.characters.destroy(worldObjectKey(definition.id));
    }

    function register(raw: HmpInteractionDefinition<P>): () => boolean {
        if (stopped) throw new Error("hmp-interact is stopped");
        const definition = normalizeInteraction(raw);
        if (definition.entity && !entityPrompts && !warnedEntities) {
            warnedEntities = true;
            logger.warn(`[hmp-interact] '${definition.id}' follows an entity, but moving interactions are off on this server; it stays inert`);
        }
        const existing = interactions.get(definition.id);
        if (existing && existing.resource !== definition.resource) {
            throw new Error(`interaction '${definition.id}' is already owned by '${existing.resource}'`);
        }
        if (existing && owns(existing)) unpublish(existing);
        try { publish(definition); }
        catch (error) {
            if (existing && owns(existing)) {
                try { publish(existing); }
                catch (restoreError) { logger.error(`[hmp-interact] could not restore '${existing.id}' after replacement failed`, restoreError); }
            }
            throw error;
        }
        // A replacement that no longer seats its rider on the same object takes them off it first.
        if (existing && ridden(existing) && !(ridden(definition) && definition.entity?.id === existing.entity?.id)) vacate(existing);
        interactions.set(definition.id, definition);
        revision++;
        scheduleEntities();
        registryChanged(definition, existing);
        let registered = true;
        return () => {
            if (!registered || interactions.get(definition.id) !== definition) return false;
            registered = false;
            return unregister(definition.id, definition.resource);
        };
    }

    function unregister(rawId: string, resource?: string): boolean {
        const id = String(rawId || "").trim();
        const definition = interactions.get(id);
        if (!definition || (resource && definition.resource !== resource)) return false;
        interactions.delete(id);
        if (owns(definition)) unpublish(definition);
        release(definition);
        lockedInteractions.delete(id);
        seats.delete(id);
        for (const reported of nearby.values()) reported.delete(id);
        scheduleEntities();
        for (const key of [...cooldowns.keys()]) if (key.includes(`:${id}:`)) cooldowns.delete(key);
        revision++;
        registryChanged(definition);
        return true;
    }

    function unregisterResource(resource: string): number {
        let removed = 0;
        for (const definition of [...interactions.values()]) {
            if (definition.resource === resource && unregister(definition.id, resource)) removed++;
        }
        return removed;
    }

    function contextFor(player: P, definition: HmpInteractionDefinition<P>, option: HmpInteractionOption<P> | null): HmpInteractionContext<P> {
        const character = core.characters.active(player) as HmpInteractionContext<P>["character"];
        const anchor = anchorOf(player, definition);
        return { player, character, interaction: definition, option, distance: anchor ? distance(player.position, anchor) : Number.POSITIVE_INFINITY };
    }

    async function gate(requirements: HmpInteractionRequirements<P> | undefined, context: HmpInteractionContext<P>): Promise<GateResult> {
        if (!requirements) return { ok: true, reason: "" };
        if (requirements.character && !context.character) return { ok: false, reason: messages.characterRequired };
        const groups = requirements.groups || [];
        if (groups.length) {
            const results = await Promise.all(groups.map((entry) => core.groups.has(context.player, entry.key, entry.minimumGrade || 0)));
            const allowed = requirements.groupMode === "any" ? results.some(Boolean) : results.every(Boolean);
            if (!allowed) return { ok: false, reason: messages.groupRequired };
        }
        for (const item of requirements.items || []) {
            if (!await inventory.inventory.has(context.player, item.name, item.amount || 1, { metadata: item.metadata })) {
                return { ok: false, reason: fillMessage(messages.itemRequired, { amount: item.amount || 1, item: item.name }) };
            }
        }
        if (requirements.allow) {
            const result = await requirements.allow(context);
            if (result !== true) return { ok: false, reason: typeof result === "string" ? clean(result, 160) || messages.unavailable : messages.unavailable };
        }
        return { ok: true, reason: "" };
    }

    function inRange(player: P, definition: HmpInteractionDefinition<P>): number | null {
        if (!player.position || ![player.position.x, player.position.y, player.position.z].every((value) => Number.isFinite(Number(value)))) return null;
        if (definition.virtualWorld !== undefined && Number(player.virtualWorld || 0) !== definition.virtualWorld) return null;
        if (!canRide(player, definition) || !matchesContext(definition, locationContext(player))) return null;
        // A moving interaction is measured from where its entity is on the server now, never from the client.
        const anchor = anchorOf(player, definition);
        if (!anchor) return null;
        const measured = distance(player.position, anchor);
        return measured <= (definition.radius || 250) ? measured : null;
    }

    function cooldownKey(owner: number, definition: HmpInteractionDefinition<P>, option: HmpInteractionOption<P> | null): string {
        return `${owner}:${definition.id}:${option?.id || "default"}`;
    }

    function seatTaken(player: P, definition: HmpInteractionDefinition<P>): boolean {
        const occupant = seats.get(definition.id);
        if (occupant === undefined || occupant === playerId(player)) return false;
        if (ridden(definition) && !stillRides(occupant, definition)) {
            // The host ended or moved the ride without a playerDetached this resource could match.
            seats.delete(definition.id);
            const rider = dependencies.players().find((candidate) => Number(candidate?.id) === occupant);
            if (rider) emit(rider, "hmp-interact:unseat", { id: definition.id });
            return false;
        }
        ui.notify(player, { description: messages.seatTaken, tone: "warning" });
        return true;
    }

    /** Whether the seat's occupant is connected and the host still has them on the seat's object. */
    function stillRides(occupant: number, definition: HmpInteractionDefinition<P>): boolean {
        const rider = dependencies.players().find((candidate) => Number(candidate?.id) === occupant);
        if (!rider) return false;
        try { return typeof rider.attachment !== "function" || Number(rider.attachment()?.object?.id) === definition.entity?.id; }
        catch (_) { return true; }
    }

    function sit(player: P, definition: HmpInteractionDefinition<P>): boolean {
        const seat = definition.seat;
        if (!seat || stopped || interactions.get(definition.id) !== definition || seatTaken(player, definition)) return false;
        const owner = playerId(player);
        if (riding(owner)) return false;
        for (const [id, occupant] of seats) if (occupant === owner) seats.delete(id);
        seats.set(definition.id, owner);
        if (ridden(definition) ? ride(player, definition) : emit(player, "hmp-interact:seat", { id: definition.id, ...seat })) return true;
        seats.delete(definition.id);
        return false;
    }

    /** Carries the player on the seat's world object on every client, holding the seat's clip as the pose while it moves. */
    function ride(player: P, definition: HmpInteractionDefinition<P>): boolean {
        const seat = definition.seat;
        let object: unknown;
        try { object = dependencies.entities?.resolve("worldObject", Number(definition.entity?.id))?.handle; }
        catch (_) { object = undefined; }
        if (!seat || !object || typeof player.attachTo !== "function") return false;
        if (heldElsewhere(player) || cannotRide(player)) {
            ui.notify(player, { description: messages.unavailable, tone: "warning" });
            return false;
        }
        let attached = false;
        try {
            attached = player.attachTo(object, {
                offset: seat.position,
                ...(seat.yaw === undefined ? {} : { yaw: seat.yaw }),
                ...(seat.clip ? { pose: seat.clip } : {}),
            }) === true;
        } catch (error) {
            logger.warn(`[hmp-interact] '${definition.id}' could not seat a rider`, error);
        }
        if (!attached) {
            // The host refuses a player on a broom, among others, which the server cannot see beforehand.
            ui.notify(player, { description: messages.unavailable, tone: "warning" });
            return false;
        }
        if (emit(player, "hmp-interact:seat", { id: definition.id, ridden: true })) return true;
        unride(player, definition);
        return false;
    }

    /** Whether the host has the player on any object already: attaching again would move another resource's ride. */
    function heldElsewhere(player: P): boolean {
        try { return typeof player.attachment !== "function" || player.attachment() !== null; }
        catch (_) { return true; }
    }

    /** Whether the host says the player cannot ride now, so the seat is refused before its handler runs: dead, or on a beast. */
    function cannotRide(player: P): boolean {
        try { return player.isDead?.() === true || (typeof player.beastSeat === "function" && player.beastSeat() !== null); }
        catch (_) { return false; }
    }

    /** Whether the host says the player rides no object at all; false when it cannot tell. */
    function ridesNothing(player: P): boolean {
        try { return typeof player.attachment === "function" && player.attachment() === null; }
        catch (_) { return false; }
    }

    /** Whether the player holds a seat on a world object that the host has not yet reported them off. */
    function riding(owner: number): boolean {
        for (const [id, occupant] of seats) {
            const held = interactions.get(id);
            if (occupant === owner && held && ridden(held)) return true;
        }
        return false;
    }

    /** Takes the player off the seat's object, only while the host says they ride that object: another resource's ride stays. */
    function unride(player: P, definition: HmpInteractionDefinition<P>): boolean {
        try {
            const current = typeof player.attachment === "function" ? player.attachment() : null;
            if (!current || Number(current.object?.id) !== definition.entity?.id) return false;
            return player.detach?.() === true;
        } catch (_) { return false; }
    }

    /** Takes the rider off a seat on a world object that goes away; their client drops the seat with the next snapshot. */
    function release(definition: HmpInteractionDefinition<P>): void {
        const occupant = seats.get(definition.id);
        if (occupant === undefined || !ridden(definition)) return;
        const rider = dependencies.players().find((candidate) => Number(candidate?.id) === occupant);
        if (rider) unride(rider, definition);
    }

    /** Takes the rider off a seat on a world object and frees it now, telling their client: the host's report may never match it again. */
    function vacate(definition: HmpInteractionDefinition<P>): void {
        const occupant = seats.get(definition.id);
        if (occupant === undefined) return;
        release(definition);
        // A playerDetached raised inside detach already freed the seat and told the client.
        if (seats.get(definition.id) !== occupant) return;
        seats.delete(definition.id);
        const rider = dependencies.players().find((candidate) => Number(candidate?.id) === occupant);
        if (rider) emit(rider, "hmp-interact:unseat", { id: definition.id });
    }

    function stand(player: P, rawId: string): boolean {
        const id = String(rawId || "").trim();
        const owner = playerId(player);
        const definition = interactions.get(id);
        if (!definition || !ridden(definition)) return seats.get(id) === owner && seats.delete(id);
        // The client only asks: the seat is free once the host reports playerDetached, which detach raises. A player
        // who no longer rides its object loses the seat at once.
        if (seats.get(id) === owner && unride(player, definition)) return true;
        if (seats.get(id) === owner) seats.delete(id);
        emit(player, "hmp-interact:unseat", { id });
        return false;
    }

    /** The host ended a ride: a stand-up, the object destroyed, a death, a teleport or a disconnect. */
    function detached(player: P, objectId: number): boolean {
        const owner = Number(player?.id);
        // A destroyed object may report no id; then the seat goes only once the host says the player rides nothing.
        const unknown = !Number.isFinite(objectId);
        if (unknown && !ridesNothing(player)) return false;
        for (const [id, occupant] of seats) {
            const definition = interactions.get(id);
            if (occupant !== owner || !definition || !ridden(definition) || (!unknown && definition.entity?.id !== objectId)) continue;
            seats.delete(id);
            emit(player, "hmp-interact:unseat", { id });
            return true;
        }
        return false;
    }

    // A gate may finish after a disconnect, character change or replacement of the zone.
    function currentFlow(player: P, definition: HmpInteractionDefinition<P>, flow: InteractionFlow): boolean {
        return !stopped && activePlayers.get(Number(player.id)) === flow && interactions.get(definition.id) === definition
            && core.characters.active(player)?.id === flow.characterId;
    }

    async function execute(player: P, definition: HmpInteractionDefinition<P>, option: HmpInteractionOption<P> | null, flow: InteractionFlow): Promise<boolean> {
        const owner = playerId(player);
        if (!currentFlow(player, definition, flow)) return false;
        const measured = inRange(player, definition);
        if (measured === null) return false;
        const context = contextFor(player, definition, option);
        context.distance = measured;
        const topGate = await gate(definition.requirements, context);
        if (!currentFlow(player, definition, flow)) return false;
        if (!topGate.ok) { ui.notify(player, { description: topGate.reason, tone: "warning" }); return false; }
        if (option?.requirements) {
            const optionGate = await gate(option.requirements, context);
            if (!currentFlow(player, definition, flow)) return false;
            if (!optionGate.ok) { ui.notify(player, { description: optionGate.reason, tone: "warning" }); return false; }
        }
        const key = cooldownKey(owner, definition, option);
        const remaining = (cooldowns.get(key) || 0) - now();
        if (remaining > 0) {
            ui.notify(player, { description: fillMessage(messages.cooldown, { seconds: Math.max(1, Math.ceil(remaining / 1000)) }), tone: "warning" });
            return false;
        }
        if (definition.seat && seatTaken(player, definition)) return false;
        if (definition.exclusive && lockedInteractions.has(definition.id)) {
            ui.notify(player, { description: messages.inUse, tone: "warning" });
            return false;
        }
        if (definition.exclusive) lockedInteractions.add(definition.id);
        try {
            const progress = option?.progress || definition.progress;
            if (progress) {
                const completed = await ui.progress(player, {
                    label: progress.label || option?.label || definition.label,
                    duration: progress.duration,
                    canCancel: progress.canCancel,
                    cancelLabel: progress.cancelLabel,
                });
                if (!completed || !currentFlow(player, definition, flow) || inRange(player, definition) === null) return false;
                const repeatedTopGate = await gate(definition.requirements, contextFor(player, definition, option));
                if (!currentFlow(player, definition, flow)) return false;
                const repeatedOptionGate = await gate(option?.requirements, contextFor(player, definition, option));
                if (!repeatedTopGate.ok || !repeatedOptionGate.ok || !currentFlow(player, definition, flow)) return false;
            }
            const handler = option?.handler || definition.handler;
            if ((!handler && !definition.seat) || inRange(player, definition) === null) return false;
            flow.handlerSince = now();
            if (handler) await handler(contextFor(player, definition, option));
            if (definition.seat && !sit(player, definition)) return false;
            cooldowns.set(key, now() + (option?.cooldownMs ?? definition.cooldownMs ?? 0));
            void Promise.resolve(events.emit("hmp:interact:used", contextFor(player, definition, option))).catch((error: unknown) => logger.warn("[hmp-interact] a used listener failed", error));
            return true;
        } catch (error) {
            logger.error(`[hmp-interact] '${definition.id}' handler failed`, error);
            ui.notify(player, { description: messages.failed, tone: "error" });
            return false;
        } finally {
            if (definition.exclusive) lockedInteractions.delete(definition.id);
        }
    }

    async function trigger(player: P, rawId: string): Promise<boolean> {
        const owner = playerId(player);
        const triggeredAt = now();
        if (triggeredAt - (lastTriggers.get(owner) || 0) < 200) return false;
        lastTriggers.set(owner, triggeredAt);
        const id = String(rawId || "").trim();
        const definition = interactions.get(id);
        const running = activePlayers.get(owner);
        const held = running && (running.handlerSince === null || triggeredAt - running.handlerSince < HANDLER_HOLD_MS);
        if (!definition || held || inRange(player, definition) === null) return false;
        // A rider stands up before taking another seat; the host reports when they are off.
        if (definition.seat && riding(owner)) return false;
        if (ridden(definition) && (heldElsewhere(player) || cannotRide(player))) {
            ui.notify(player, { description: messages.unavailable, tone: "warning" });
            return false;
        }
        const initial = contextFor(player, definition, null);
        const flow: InteractionFlow = { handlerSince: null, characterId: initial.character?.id };
        activePlayers.set(owner, flow);
        try {
            const initialGate = await gate(definition.requirements, initial);
            if (!currentFlow(player, definition, flow)) return false;
            if (!initialGate.ok) { ui.notify(player, { description: initialGate.reason, tone: "warning" }); return false; }
            if (!definition.options?.length) return await execute(player, definition, null, flow);
            const evaluated = await Promise.all(definition.options.map(async (option) => ({ option, gate: await gate(option.requirements, contextFor(player, definition, option)) })));
            if (!currentFlow(player, definition, flow)) return false;
            const selectedId = await ui.context(player, {
                title: definition.label,
                description: definition.description,
                options: evaluated.map(({ option, gate: result }) => ({
                    id: option.id,
                    title: option.label,
                    description: result.ok ? option.description : result.reason,
                    disabled: !result.ok,
                })),
                canClose: true,
            });
            if (!selectedId) return false;
            const selected = definition.options.find((option) => option.id === selectedId) || null;
            return selected ? await execute(player, definition, selected, flow) : false;
        } finally {
            if (activePlayers.get(owner) === flow) activePlayers.delete(owner);
        }
    }

    /** Sends a player the moving interactions within their prompt distance when the set, or a distance by 50 cm, changes. */
    function scanEntities(): number {
        if (stopped || !entityPrompts) return 0;
        const followed = [...interactions.values()].filter((definition) => definition.entity);
        scanResolved = new Map();
        try { return scanPlayers(followed); }
        finally { scanResolved = null; }
    }

    function scanPlayers(followed: HmpInteractionDefinition<P>[]): number {
        let sent = 0;
        for (const player of dependencies.players()) {
            const owner = Number(player?.id);
            if (!Number.isSafeInteger(owner)) continue;
            const current = new Map<string, number>();
            const virtualWorld = Number(player.virtualWorld || 0);
            let location: ReturnType<typeof locationContext>;
            let locationRead = false;
            for (const definition of followed) {
                if (definition.virtualWorld !== undefined && definition.virtualWorld !== virtualWorld) continue;
                if (!player.position || !canRide(player, definition)) continue;
                if (!locationRead) {
                    location = locationContext(player);
                    locationRead = true;
                }
                if (!matchesContext(definition, location)) continue;
                const anchor = anchorOf(player, definition);
                if (!anchor) continue;
                const measured = distance(player.position, anchor);
                if (Number.isFinite(measured) && measured <= (definition.promptDistance || definition.radius || 250)) current.set(definition.id, Math.round(measured));
            }
            const previous = nearby.get(owner) || new Map<string, number>();
            const changed = resendNearby.delete(owner)
                || current.size !== previous.size
                || [...current].some(([id, measured]) => !previous.has(id) || Math.abs((previous.get(id) || 0) - measured) >= 50);
            if (!changed) continue;
            if (current.size) nearby.set(owner, current);
            else nearby.delete(owner);
            if (emit(player, "hmp-interact:near", { revision, near: [...current].map(([id, measured]) => ({ id, distance: measured })) })) sent++;
        }
        return sent;
    }

    /** Runs the scan only while a moving interaction is registered, so a server without one keeps no timer. */
    function scheduleEntities(): void {
        const wanted = !stopped && entityPrompts && [...interactions.values()].some((definition) => definition.entity);
        if (wanted && entityTimer === undefined && dependencies.timers) {
            entityTimer = dependencies.timers.setInterval(() => {
                try { scanEntities(); }
                catch (error) { logger.error("[hmp-interact] moving interaction scan failed", error); }
            }, Math.min(2000, Math.max(100, Math.trunc(Number(dependencies.entityScanMs) || 250))));
        } else if (!wanted && entityTimer !== undefined) {
            dependencies.timers?.clearInterval(entityTimer);
            entityTimer = undefined;
        }
    }

    function disconnect(player: P): boolean {
        const owner = playerId(player);
        activePlayers.delete(owner);
        lastTriggers.delete(owner);
        for (const key of [...cooldowns.keys()]) if (key.startsWith(`${owner}:`)) cooldowns.delete(key);
        for (const [id, occupant] of seats) if (occupant === owner) seats.delete(id);
        outlined.delete(owner);
        sentSnapshots.delete(owner);
        nearby.delete(owner);
        resendNearby.delete(owner);
        return true;
    }

    function stop(): number {
        if (stopped) return 0;
        stopped = true;
        if (pendingBroadcast) clearImmediate(pendingBroadcast);
        pendingBroadcast = undefined;
        scheduleEntities();
        const count = interactions.size;
        for (const definition of interactions.values()) {
            if (owns(definition)) unpublish(definition);
            release(definition);
        }
        interactions.clear();
        activePlayers.clear();
        lockedInteractions.clear();
        cooldowns.clear();
        lastTriggers.clear();
        seats.clear();
        outlined.clear();
        sentSnapshots.clear();
        nearby.clear();
        resendNearby.clear();
        return count;
    }

    return Object.freeze({
        register,
        unregister,
        get: (id: string) => interactions.get(String(id || "").trim()) || null,
        list: (resource?: string) => [...interactions.values()].filter((definition) => !resource || definition.resource === resource),
        trigger,
        sync,
        relocated,
        status: () => ({ state: stopped ? "stopped" as const : "ready" as const, interactions: interactions.size, activePlayers: activePlayers.size, lockedInteractions: lockedInteractions.size, revision, uptimeMs: now() - startedAt }),
        unregisterResource,
        disconnect,
        stand,
        detached,
        setOutlines,
        scanEntities,
        stop,
    });
}

export = { createInteractService, distance };
