// Hogwarts Legacy talent tree from Talents.list() on ArcaneMP 1.20 (Steam build 20773316).
// General and ChallengeReward rows are granted outside the tree.
const nonTree = new Set([
    "SKILL_Stupefy1", "GEN_Inventory_1", "GEN_Inventory_2", "GEN_Inventory_3", "GEN_Inventory_4",
    "SKILL_AMUpgrade1", "SKILL_AMUpgrade2", "SKILL_AMUpgrade3",
].map(id => id.toLowerCase()));

const RAW_TALENTS: ReadonlyArray<readonly [string, 5 | 16 | 22, string]> = [
    // Core (16)
    ["Talent_Core_JinxCooldown", 5, ""],
    ["SKILL_FocusGain", 5, "Spell_Protego"],
    ["Talent_Core_OppugnoQuick", 5, "Spell_Oppugno"],
    ["Talent_Core_DodgeFast", 5, ""],
    ["GEN_SpellLoadouts_1", 5, ""],
    ["GEN_SpellLoadouts_2", 5, ""],
    ["LOW_WoundCleaningUpgrade1", 5, ""],
    ["Talent_Core_JinxAM", 16, ""],
    ["DUEL_Deflect1", 16, "Spell_Protego"],
    ["Talent_Core_RevelioUpgrade", 16, ""],
    ["Talent_Core_DodgeAM", 16, ""],
    ["GEN_SpellLoadouts_3", 16, ""],
    ["Talent_Core_StupefyStun", 16, ""],
    ["LOW_WoundCleaningUpgrade2", 16, ""],
    ["Talent_Core_ProtegoBlast", 22, ""],
    ["Talent_Core_StupefyAOE", 22, ""],
    // Spells (10)
    ["Talent_Spell_Diffindo", 5, "Spell_Diffindo"],
    ["Talent_Spell_Incendio", 5, "Spell_Incendio"],
    ["Talent_Spell_Accio", 5, "Spell_Accio"],
    ["Talent_Spell_Depulso", 5, "Spell_Depulso"],
    ["Talent_Spell_Confringo", 5, "Spell_Confringo"],
    ["Talent_Spell_Levioso", 5, "Spell_Levioso"],
    ["Talent_Spell_Bombarda", 16, "Spell_Expulso"],
    ["Talent_Spell_Descendo", 16, "Spell_Descendo"],
    ["Talent_Spell_Glacius", 16, "Spell_Glacius"],
    ["Talent_Spell_Transformation", 22, "Spell_TransformationOverland"],
    // DarkWizard (10)
    ["Talent_Curse_CurseStupefy", 5, ""],
    ["Talent_Spell_Expelliarmus", 5, "Spell_Expelliarmus"],
    ["DAC_CurseReflect1", 5, ""],
    ["Talent_Spell_Flippendo", 5, "Spell_Flipendo"],
    ["Talent_Curse_Crucio", 16, "Spell_Crucio"],
    ["Talent_Spell_Arresto", 16, "Spell_ArrestoMomentum"],
    ["Talent_Curse_CurseLong", 16, ""],
    ["Talent_Curse_Imperio", 16, "Spell_Imperius"],
    ["Talent_Curse_AvadaKedavra", 22, "Spell_Avadakedavra"],
    ["Talent_Curse_CurseHealth", 22, ""],
    // Infiltrator (4)
    ["INF_Swift", 5, "Spell_Disillusionment"],
    ["Talent_Infil_Evasion1", 5, "Spell_Disillusionment"],
    ["Talent_Infil_Evasion2", 16, ""],
    ["Talent_Infil_PetrificusTotalus", 22, ""],
    // SancWheel (8)
    ["Talent_Sanc_EdurusPotion", 5, "SancWheel_Edurus"],
    ["Talent_Sanc_InvisibilityPotion", 5, "SancWheel_InvisibilityPotion"],
    ["Talent_Sanc_Cabbage", 5, "SancWheel_ChompingCabbage_Byproduct"],
    ["Talent_Sanc_MaximaPotion", 16, "SancWheel_Maxima"],
    ["Talent_Sanc_Mandrake", 16, "SancWheel_Mandrake_Byproduct"],
    ["Talent_Sanc_AMPotion", 22, "SancWheel_AMFillPotion"],
    ["Talent_Sanc_AutoDamagePotion", 22, "SancWheel_AutoDamagePotion"],
    ["Talent_Sanc_Venomous", 22, "SancWheel_VenomousTentacula_Byproduct"],
];

const byId = new Map(RAW_TALENTS.map(([id, levelRequirement, lockId]) =>
    [id.toLowerCase(), { id, levelRequirement, lockId }] as const));

function talentDefinition(id: string) {
    const key = id.toLowerCase();
    if (nonTree.has(key)) throw new TypeError(`Non-purchasable talent '${id}'`);
    return byId.get(key);
}

export = { talentDefinition };
