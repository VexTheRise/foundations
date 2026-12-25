// Total experience at which each level ends, as the game's ExperienceLevels table has it. Level 40 has no end.
const LEVEL_ENDS = [
    500, 1030, 1595, 2195, 2835, 3515, 4240, 5015, 5840, 6715,
    7650, 8650, 9700, 10825, 12025, 13300, 14660, 16110, 17650, 19290,
    21035, 22885, 24865, 26965, 29205, 31590, 34130, 36830, 39710, 42750,
    46000, 49500, 53000, 56500, 60000, 63500, 67000, 70500, 74000,
];
const MAXIMUM_LEVEL = LEVEL_ENDS.length + 1;

function levelFor(experiencePoints: number): number {
    const reached = LEVEL_ENDS.findIndex((end) => experiencePoints < end);
    return reached < 0 ? MAXIMUM_LEVEL : reached + 1;
}

function levelStart(level: number): number {
    return level <= 1 ? 0 : LEVEL_ENDS[level - 2];
}

function levelNumber(value: unknown): number {
    const level = Number(value);
    if (!Number.isSafeInteger(level) || level < 1 || level > MAXIMUM_LEVEL) throw new TypeError(`level must be a whole number between 1 and ${MAXIMUM_LEVEL}`);
    return level;
}

// The game pays one talent point for each level reached from 5 up.
function talentPointsBetween(paidLevel: number, level: number): number {
    return Math.max(0, level - Math.max(4, paidLevel));
}

export = { MAXIMUM_LEVEL, levelNumber, levelFor, levelStart, talentPointsBetween };
