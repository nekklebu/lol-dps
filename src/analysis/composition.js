/**
 * Enemy teams to measure a build against.
 *
 * One dummy at one set of resistances answers "how fast do I kill this" and not
 * much else: percentage penetration is worth far more into a tank than into a
 * support, and a single armour value cannot show that. These are level-18
 * approximations of what each role walks around with on a full build. They are
 * assumptions in the same sense as `ENGINE_ASSUMPTIONS`: written down so they
 * can be argued with.
 */
/*
 * `bonusHealth` is stated rather than inferred. Several items scale on it, and
 * a target that cannot say how much of its health it bought makes all of them
 * behave identically: Lord Dominik's Giant Slayer read every enemy here at its
 * 15% cap while their totals ranged from 2,200 to 4,200, which is precisely the
 * distinction this file exists to draw. Roughly a level-18 base plus what the
 * role's items carry.
 */
export const ARCHETYPES = {
  carry: { name: 'Carry', health: 2200, bonusHealth: 1100, armor: 90, magicResist: 60 },
  mage: { name: 'Mage', health: 2400, bonusHealth: 1250, armor: 80, magicResist: 70 },
  support: { name: 'Support', health: 2600, bonusHealth: 1450, armor: 110, magicResist: 90 },
  bruiser: { name: 'Bruiser', health: 3400, bonusHealth: 2150, armor: 180, magicResist: 120 },
  tank: { name: 'Tank', health: 4200, bonusHealth: 2850, armor: 280, magicResist: 180 },
};

const { carry, mage, support, bruiser, tank } = ARCHETYPES;

/**
 * `priority` indexes the enemy the player is trying to kill. All single-target
 * damage lands there; it is the carry in every composition.
 */
export const COMPOSITIONS = {
  /** The historical single dummy, so old numbers stay reproducible. */
  dummy: {
    label: 'one dummy',
    priority: 0,
    enemies: [{ name: 'Dummy', health: 2400, bonusHealth: 1200, armor: 180, magicResist: 110 }],
  },
  /*
   * A small fight, which is what the first items are actually bought for.
   * Nobody buys a second item for a five-man teamfight: early purchases are
   * decided in lane and in skirmishes, against one target and whoever is stood
   * next to them. An item ranked on five-target damage at that stage is being
   * ranked for a fight that has not happened yet.
   */
  skirmish: {
    label: 'a skirmish, three enemies',
    priority: 0,
    enemies: [carry, bruiser, support],
  },
  standard: {
    label: 'five enemies, mixed',
    priority: 0,
    enemies: [carry, mage, support, bruiser, tank],
  },
  armoured: {
    label: 'five enemies, armoured',
    priority: 0,
    enemies: [carry, bruiser, bruiser, tank, tank],
  },
  squishy: {
    label: 'five enemies, squishy',
    priority: 0,
    enemies: [carry, carry, mage, mage, support],
  },
};

/** Fight lengths worth measuring, in seconds. */
export const FIGHT_LENGTHS = {
  burst: { label: 'burst', seconds: 3 },
  skirmish: { label: 'skirmish', seconds: 10 },
  teamfight: { label: 'teamfight', seconds: 35 },
};
