/**
 * STABILITY_TRAITS_LIBRARY
 * Deliberate, limited stability defenses for vertical or hazardous battlefields.
 * Each trait defines an observable cue, cost or limitation, unavailability window,
 * and what player progress persists so displacement and control tactics remain meaningful.
 */
export const STABILITY_TRAITS = {
  SURE_FOOTED: {
    name: "Sure-Footed",
    scope: "partial_resistance" as const,
    description: "The creature has advantage on Strength and Dexterity saving throws made against being knocked prone or moved against its will.",
    cue: "Wide, low-center stance and braced boots visibly dig into the ground before impact.",
    cost_or_limitation: "Grants advantage on saves only; does not grant immunity to forced movement, prone, or attack riders.",
    unavailable_when: "Unavailable while incapacitated, restrained, or airborne.",
    persisting_progress: "Hits still deal full damage and apply non-displacement riders; failed saves still displace or knock the creature prone.",
    negated_tactics: ["Push", "Topple"],
    design_intent: "Readable partial resistance to Topple and Push masteries without negating them."
  },
  ANCHORED: {
    name: "Anchored Stance",
    scope: "costed_counter" as const,
    description: "As a bonus action (or reaction when forced to move), the creature braces against the ground, reducing forced movement against it by up to 15 feet until the start of its next turn.",
    cue: "Drives a weapon, claw, or iron greaves into the floor with a loud scrape.",
    cost_or_limitation: "Costs its bonus action or reaction (1/round) and reduces forced movement rather than granting permanent blanket immunity.",
    unavailable_when: "Unavailable if its bonus action/reaction is already spent, or immediately ends if it moves, is knocked airborne, or becomes incapacitated.",
    persisting_progress: "Spends the creature's bonus action or reaction, reduces remaining mobility/off-turn threats, and leaves damage and other control effects intact.",
    negated_tactics: ["Push"],
    design_intent: "Limited, telegraphed brace for vertical hazards that preserves alternate targets and follow-up displacement."
  },
  REACTIVE_RECOVERY: {
    name: "Reactive Recovery",
    scope: "costed_counter" as const,
    description: "Reaction: When the creature is moved against its will or knocked prone, it can spend its reaction to immediately stand up or move up to 10 feet without provoking opportunity attacks.",
    cue: "Coils its weight and snaps upright in a sharp recovery burst.",
    cost_or_limitation: "Uses its reaction (1/round); does not prevent the initial displacement or hazard trigger.",
    unavailable_when: "Unavailable once its reaction is spent until the start of its next turn, or while incapacitated.",
    persisting_progress: "Consumes the creature's reaction (disabling opportunity attacks or defensive reactions), while initial Push/Topple damage or hazard triggers still resolve.",
    negated_tactics: ["Push", "Topple"],
    design_intent: "Costed recovery that trades the creature's reaction for repositioning and opens follow-up windows."
  },
  UNSTOPPABLE_MOMENTUM: {
    name: "Unstoppable Momentum",
    scope: "costed_counter" as const,
    description: "Once per round at the start of its turn, the creature can spend 15 feet of movement or its bonus action to end the Slowed condition on itself.",
    cue: "Exhales a visible surge of heat or steam as it forces its stride forward.",
    cost_or_limitation: "Costs 15 feet of movement or its bonus action (1/round) and ends Slowed only; does not grant blanket immunity to Restrained or other control effects.",
    unavailable_when: "Unavailable if its speed is 0, while incapacitated, or after spending its once-per-round surge until its next turn.",
    persisting_progress: "Costs enemy movement or bonus action every time Slow lands, limiting gap-closing and offensive bonus actions.",
    negated_tactics: ["Slow"],
    design_intent: "Costed resistance to speed reduction that keeps Slow and Restrained tactics rewarding."
  }
};
