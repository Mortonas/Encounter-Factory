import { MathEngine } from "../services/mathEngine.js";
import { mechanicalBaseline } from "../services/handlers/mechanicalBaseline.fixture.js";
import {
  ZodActorPhaseSchema,
  ZodMcdSchema,
  ZodMechanicsSchema,
  ZodPppSchema,
  type Actor,
  type MathEngineTargets,
} from "../types.js";
import { flowState } from "./flowFixture.js";
import { extractF5MathTargets, type F5VariantInput, type F5WorksheetInput } from "./evaluationWorksheet.js";
import type { LimitedDefense } from "./defensePolicy.js";

/**
 * Fixed A01 (Batch 5) high-level party pacing inputs:
 * Same 4x Level-11 fresh party compared across Short Skirmish, Holdout, and Climax Boss.
 */
export function buildFixedA01PacingScenarios() {
  const { mcd: baseMcd, ppp: basePpp } = mechanicalBaseline();
  const makeMcd = (overrides: {
    setting: string;
    encounter_structure: "Skirmish" | "Boss" | "Siege";
    is_boss_fight: boolean;
    target_rounds: number;
    pc_objective: string;
  }) =>
    ZodMcdSchema.parse({
      ...baseMcd,
      premise: {
        ...baseMcd.premise,
        setting: overrides.setting,
        encounter_structure: overrides.encounter_structure,
        is_boss_fight: overrides.is_boss_fight,
        target_rounds: overrides.target_rounds,
      },
      party: {
        ...baseMcd.party,
        size: 4,
        avg_level: 11,
        tier: 3,
        avg_ac: 18,
        avg_hp_per_pc: 90,
        avg_hp_pool: 360,
        avg_dpr: 45,
        weapon_masteries: ["Push", "Topple"],
      },
      parameters: { ...baseMcd.parameters, pc_objective: overrides.pc_objective },
      terrain_policy: { generateSuggestions: true, existingBattlefieldNotes: "" },
    });

  const ppp = ZodPppSchema.parse({
    ...basePpp,
    power_profile: { ...basePpp.power_profile, tier_classification: "A", nova_potential: "High" },
  });
  return {
    shortSkirmish: { mcd: makeMcd({ setting: "Gatehouse Scout Ambush", encounter_structure: "Skirmish", is_boss_fight: false, target_rounds: 2, pc_objective: "Break through scouts" }), ppp },
    holdout: { mcd: makeMcd({ setting: "Bridgehead Holdout", encounter_structure: "Siege", is_boss_fight: false, target_rounds: 5, pc_objective: "Hold the causeway" }), ppp },
    climaxBoss: { mcd: makeMcd({ setting: "Bell-Tower Climax", encounter_structure: "Boss", is_boss_fight: true, target_rounds: 4, pc_objective: "Stop the warden before collapse" }), ppp },
  };
}

function buildIntegratedActors(
  baseActors: Actor[],
  targets: MathEngineTargets
): { actors: Actor[]; anchorHp: number; guardHp: number } {
  const limitedDefense: LimitedDefense = {
    name: "Braced Footing",
    category: "displacement_resistance",
    scope: "costed_counter",
    cue: "Drives spiked boot heels into the bridge flagstones.",
    cost_or_limitation: "Costs its 1/round Reaction; reduces forced movement by 10 ft or stands up from prone.",
    unavailable_when: "Unavailable after its Reaction is spent this round, or while Incapacitated or Restrained.",
    persisting_progress: "Attack damage, rider conditions, and displacement beyond 10 ft remain in effect.",
    negated_tactics: ["Push", "Topple"],
  };

  const anchorHp = Math.max(targets.target_anchor_hp_min, Math.round(targets.target_roster_hp * 0.65));
  const guardHp = Math.max(1, targets.target_roster_hp - anchorHp);
  const anchorDpr = Math.round(targets.sustained_dpr * 0.6);
  const guardDpr = Math.max(0, targets.sustained_dpr - anchorDpr);

  const captainPhase = ZodActorPhaseSchema.parse({
    phase_id: "phase_2_cornered",
    trigger: { type: "HP_THRESHOLD", value: 0.5 },
    narrative_beat: "The Captain discards the broken shield and shifts to a guarded counter-stance.",
    hp_pool_behavior: "CONTINUOUS",
    state_overrides: { ac_override: 16, added_traits: ["Custom"], removed_traits: [], new_actions: [] },
    counter_play: {
      trigger: "Intercept the Captain at the gate chain before its next turn",
      effect: "Denies the cutting attempt while keeping spent reactions and chain damage intact.",
    },
    environment_shift: null,
  });

  const actors: Actor[] = [
    {
      ...baseActors[0],
      type: "Anchor",
      hp: anchorHp,
      dpr: anchorDpr,
      traits: ["Braced Footing (Reaction): Reduce forced movement by 10 ft or stand up from prone."],
      defenses: [limitedDefense],
      spent_resources: ["Reaction: Braced Footing (Round 1)"],
      completed_objectives: ["Chain damaged for 6 HP"],
      resolved_consequences: ["Gate warning bell silenced"],
      phases: [captainPhase],
      action_economy: [{ kind: "action", uses_per_round: 1, ability_indices: [0, 1], trigger: "Captain's turn" }],
      behavior_script:
        "Motive: Wants the prisoner delivered intact without losing the garrison. Unacceptable cost: losing control of the gate chain or being cut off from the river exit. Leverage: securing the chain or presenting the warden's writ lets any PC open negotiation with an Action (DC 14 Persuasion or Intimidation, or Insight/Investigation assist). Failed negotiation: Captain refuses terms, tightens formation, and spends its normal action to Dodge or hold the chain without gaining extra actions. Fallback when gate is bypassed: Disengage toward the river exit using existing movement; never automatic surrender.",
      design_justification: "Deliberate single reaction defense plus clear motive and legal fallback.",
    },
    {
      ...baseActors[1],
      type: "Skirmisher",
      hp: guardHp,
      dpr: guardDpr,
      actions: ["Spear Thrust: +5 to hit, 8 piercing damage."],
      defenses: [],
      action_economy: [{ kind: "action", uses_per_round: 1, ability_indices: [0], trigger: "Guard's turn" }],
      behavior_script:
        "Motive: Follow the Captain's orders and survive the crossing. Cooperation: protects the Captain's flank; if the Captain is incapacitated or parley opens, holds position with Dodge using normal actions only.",
      design_justification: "Undefended escort target so Push and Topple masteries work cleanly.",
    },
  ];
  return { actors, anchorHp, guardHp };
}

function buildIntegratedMechanics(targets: MathEngineTargets) {
  return ZodMechanicsSchema.parse({
    chain_of_thought_scratchpad: "Deterministic math, limited defense, and separated social exit stages.",
    section_7:
      "Social exit stages: (1) Acquire leverage by securing the gate chain or presenting the warden's writ (Athletics, Sleight of Hand, or Investigation). (2) Open negotiation as an Action (DC 14 Persuasion or Intimidation; allies may Help via Insight or Investigation). (3) On failed negotiation, the Captain rejects the truce, keeps normal action economy, and presses the crossing objective. (4) Terminal exit occurs only when the prisoner is rescued or the Captain accepts formal surrender under the declared exit condition.",
    mechanics: {
      tier: 2,
      xp_budget_raw: 2000,
      encounter_multiplier: 1.5,
      xp_budget_adjusted: 3000,
      action_ratio_target: "1:1",
      max_ac: 16,
      max_attack_bonus: 6,
      max_save_dc: 14,
      anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
      minion_hp_range: { min: 20, max: 45 },
      total_roster_hp: targets.target_roster_hp,
      damage_per_round_target: targets.sustained_dpr,
      max_safe_dpr: targets.max_safe_dpr,
      legendary_actions_required: 0,
      surrender_threshold: 0.2,
      mastery_zone_type: "Tactical",
      mastery_interactions: [
        "Push displaces the undefended Guard or baits the Captain's 1/round Braced Footing reaction.",
        "Topple knocks the Guard prone cleanly or forces the Captain to spend its reaction.",
      ],
      resource_drain_target: 0.3,
      mythic_encounter: false,
      estimated_lifespan_rounds: 2,
      nova_risk_flag: false,
      nova_dpr_estimated: targets.nova_dpr,
      max_single_action_damage: 20,
      is_boss_archetype: true,
      is_fragile: false,
      pacing_estimate_minutes: 35,
      slog_risk_warning: false,
      resilience_factor: targets.resilience_factor,
      pacing_overrides: targets.pacing_overrides,
      complexity_budget: targets.complexity_budget,
      social_out_threshold:
        "Securing the gate chain or presenting the warden's writ opens a DC 14 Persuasion/Intimidation Action parley.",
      defense_budget_rationale:
        "Single reaction-costed stability defense on the Anchor; escort guard remains undefended.",
      action_budget: {
        target_effective_actions: targets.target_action_budget,
        legendary_actions: 0,
        reaction_pressure: "low",
        reaction_budget: targets.reaction_budget,
      },
    },
  });
}

/**
 * Fixed enriched evaluation state built directly on canonical `flowState()`
 * (immutable CombatPlanV2 + Batch 6 limited defenses + Batch 7 social/motive exit + Batch 4 setup audit context).
 */
export function buildFixedIntegratedEvaluationState(): ReturnType<typeof flowState> {
  const base = flowState();
  const { mcd: baselineMcd, ppp: baselinePpp } = mechanicalBaseline();
  const mcd = ZodMcdSchema.parse({
    ...baselineMcd,
    premise: { ...baselineMcd.premise, setting: "River Crossing Gatehouse", encounter_structure: "Boss", is_boss_fight: true, target_rounds: 2 },
    party: { ...baselineMcd.party, weapon_masteries: ["Push", "Topple"] },
    parameters: {
      ...baselineMcd.parameters,
      pc_objective: "Rescue the prisoner and secure the gate crossing",
      social_out_required: true,
      social_out_context: "Securing the gate chain or showing the warden's writ creates non-HP leverage to open parley before defeat.",
    },
    terrain_policy: { generateSuggestions: true, existingBattlefieldNotes: "Stone river crossing with a chained iron portcullis." },
  });

  const targets = MathEngine.generateTargets(mcd, baselinePpp.power_profile);
  if (!base.section_5_actors_structured || !base.section_4_zones_structured) throw new Error("Flow fixture requires actors and zones.");
  const { actors, anchorHp, guardHp } = buildIntegratedActors(base.section_5_actors_structured.actors, targets);
  const mechanics = buildIntegratedMechanics(targets);

  const section4 = {
    ...base.section_4_zones_structured,
    suggestions: [
      {
        name: "Loose Bridge Buttress (T-01)",
        purpose: "Low-exposure one-shot kinetic push from the sheltered bridge pier.",
        placement: "Place beside the sheltered stone pier behind half cover on the west bank.",
        setup_check: "Confirm a character behind half cover can reach the buttress without provoking opportunity attacks.",
        mechanics: {
          trigger: "A creature uses Utilize on the cracked masonry wedge.",
          cost: "1 Utilize action from half cover.",
          tell: "Cracked masonry leaning toward the shallow ford.",
          timing: "Immediately when released.",
          resolution: "DC 13 Dexterity saving throw in a 10-ft burst.",
          damage: "7 bludgeoning damage and pushed 10 ft.",
          success: "Half damage and no push.",
          failure: "Full damage and pushed 10 ft toward the bank.",
          limit: "Single use; rubble clears into difficult terrain.",
        },
      },
      {
        name: "Sluice Counterweight Pillar (T-01)",
        purpose: "High-exposure repeatable kinetic push inside the contested central sluice lane.",
        placement: "Place at the center gatehouse sluice within sightlines of the Guard and Captain.",
        setup_check: "Confirm crossing 15 ft into the open sluice exposes the responder to enemy reach or ranged pressure.",
        mechanics: {
          trigger: "A creature pulls the iron release lever or forces a target into the swinging weight.",
          cost: "1 Utilize action plus 15 ft exposed movement in the open sluice lane.",
          tell: "Swaying iron counterweight suspended on a taut chain above the center lane.",
          timing: "Immediately upon release; resets at end of round.",
          resolution: "DC 13 Strength saving throw in a 10-ft radius.",
          damage: "9 bludgeoning damage and pushed 10 ft.",
          success: "Half damage and no push.",
          failure: "Full damage, pushed 10 ft, and knocks Prone if pushed into the water.",
          limit: "Once per round while chain remains intact; optional feature may be omitted.",
        },
      },
    ],
  };

  const actorIndependentPlan = {
    ...base.combat_plan,
    observations: [
      ...base.combat_plan.observations,
      { id: "parley_agreed", description: "Captain accepts formal truce terms after leverage and successful parley" },
    ],
    terminals: [
      ...base.combat_plan.terminals,
      {
        id: "truce",
        condition: "Formal truce agreed",
        when: { facts: [{ fact: "parley_agreed", equals: true }], events: [] },
        outcome: "End combat immediately via negotiated truce; Captain releases the prisoner and withdraws.",
      },
    ],
    rounds: base.combat_plan.rounds.map(r => ({
      ...r,
      primary: { ...r.primary, terrain: [] },
      overrides: r.overrides.map(o => ({ ...o, node: { ...o.node, terrain: [] } })),
    })),
  };

  return {
    ...base,
    combat_plan: actorIndependentPlan,
    mcd,
    ppp: baselinePpp,
    math_engine_targets: targets,
    mechanics,
    section_4_zones_structured: section4,
    section_5_actors_structured: { ...base.section_5_actors_structured, actors },
    publisher_output:
      `<!-- TACTICAL BRIEFING START --><section class="briefing"><h2>Tactical Briefing</h2><p>River crossing rescue.</p></section><!-- TACTICAL BRIEFING END -->\n` +
      `<div class="stat-block"><h3 class="stat-block-name">Captain</h3><p>AC 15, HP ${anchorHp}</p></div>\n` +
      `<div class="stat-block"><h3 class="stat-block-name">Guard</h3><p>AC 15, HP ${guardHp}</p></div>\n` +
      `<!-- MECHANICAL APPENDIX START --><section class="appendix"><h2>Mechanical Appendix</h2><p>Target HP ${targets.target_roster_hp}, Target DPR ${targets.sustained_dpr}.</p></section><!-- MECHANICAL APPENDIX END -->`,
    styled_output:
      `<article class="encounter"><h1>River Crossing Gatehouse</h1>` +
      `<div class="stat-block"><h3 class="stat-block-name">Captain</h3><p>AC 15, HP ${anchorHp}</p></div>` +
      `<div class="stat-block"><h3 class="stat-block-name">Guard</h3><p>AC 15, HP ${guardHp}</p></div></article>`,
  };
}

function openingAttack(
  source_name: "Captain" | "Guard", declared_damage: number, id: string, ability: string, notes: string
): F5VariantInput["sources"][number] {
  return {
    id, source_name, source_kind: "actor_attack", ability, declared_damage,
    resolution_assumption: "on_hit", window: `Round 1 ${source_name} turn`,
    counts_toward_base_roster_dpr: true, notes,
  };
}

function buildFocusedVariant(captainDpr: number, guardDpr: number): F5VariantInput {
  return {
    variant_id: "A12-V1-focused-opening",
    kind: "focused_opening",
    title: "Variant 1: Focused Opening Against Exposed PC",
    exposed_pc_count: 1,
    sources: [
      openingAttack("Captain", captainDpr, "captain-opening", "Axe Focus Strike (declared round DPR share)",
        "Declared on-hit damage assuming all Captain attacks connect on the exposed PC."),
      openingAttack("Guard", guardDpr, "guard-opening", "Spear Follow-Up (declared round DPR share)",
        "Declared on-hit damage assuming Guard focuses the same exposed PC."),
    ],
    defensive_and_exposure_assumptions: [
      "Assumes 100% hit rate against AC 14 with no cover or defensive reaction applied yet.",
      "Shows declared actor-budget ceiling focused onto one PC, not expected hit-weighted DPR.",
    ],
    available_responses: [
      {
        id: "resp-shield",
        responder: "Exposed PC",
        response: "Cast Shield (+5 AC until start of next turn)",
        action_or_resource_cost: "1 Reaction + 1st-level spell slot",
        timing_window: "When first attack hits",
        effect_type: "mitigate",
        mitigation_scope: "Turns marginal hits into misses across remaining Round 1 attacks.",
        specialist_dependency: "Requires arcane caster with Shield prepared.",
        assumptions: "Reaction unspent and not surprised.",
      },
      {
        id: "resp-ally-interpose",
        responder: "Frontline Ally (Fighter/Paladin)",
        response: "Interception / Protection or grapple/shove Guard away before follow-up",
        action_or_resource_cost: "1 Reaction (Interception) or Action on ally turn",
        timing_window: "Between enemy turns or on hit within 5 ft",
        effect_type: "mitigate",
        mitigation_scope: "Reduces incoming hit damage (1d10 + PB) or breaks focus-fire adjacency.",
        specialist_dependency: "None for shove/interpose; Fighting Style optional.",
        assumptions: "Frontline ally positioned within 5 ft of exposed PC.",
      },
      {
        id: "resp-stabilize",
        responder: "Support Ally",
        response: "Healing Word / potion / cover reposition",
        action_or_resource_cost: "1 Bonus Action + 1st-level slot (or Action)",
        timing_window: "Before exposed PC's next turn / death save",
        effect_type: "stabilize",
        mitigation_scope: "Restores standing consciousness if focused opening drops PC to 0 HP.",
        specialist_dependency: "Requires healing feature or healer's kit.",
        assumptions: "Ally within 60 ft with line of sight.",
      },
    ],
  };
}

function buildOverlappingHazardVariant(captainDpr: number, guardDpr: number): F5VariantInput {
  return {
    variant_id: "A12-V2-overlapping-hazard",
    kind: "overlapping_hazard",
    title: "Variant 2: Focused Opening + Overlapping Environmental Hazard",
    exposed_pc_count: 1,
    sources: [
      openingAttack("Captain", captainDpr, "captain-opening-v2", "Axe Focus Strike", "Base roster DPR share."),
      openingAttack("Guard", guardDpr, "guard-opening-v2", "Spear Follow-Up", "Base roster DPR share."),
      {
        id: "optional-ash-burst",
        source_name: "Falling Ember Brazier (optional terrain suggestion)",
        source_kind: "optional_terrain_hazard",
        ability: "DC 13 Dex save fire splash",
        declared_damage: 14,
        resolution_assumption: "failed_save",
        window: "Round 1 hazard trigger / end of turn",
        counts_toward_base_roster_dpr: false,
        notes: "Optional terrain hazard damage is NOT included in base roster DPR; GM placement determines overlap.",
      },
    ],
    defensive_and_exposure_assumptions: [
      "Assumes exposed PC starts inside the optional hazard zone AND takes full focused actor attacks.",
      "Demonstrates why base roster DPR compliance does not account for unbudgeted overlapping hazards.",
    ],
    available_responses: [
      {
        id: "resp-gm-omit-relocate",
        responder: "GM (Pre-play setup)",
        response: "Relocate or omit optional hazard so it does not stack with Round 1 spawn zone",
        action_or_resource_cost: "Pre-play placement check (no combat action)",
        timing_window: "Before encounter begins",
        effect_type: "cancel",
        mitigation_scope: "Eliminates unavoidable Round 1 overlap while keeping base encounter legal.",
        specialist_dependency: null,
        assumptions: "Optional terrain suggestions are never mandatory.",
      },
      {
        id: "resp-reposition-escape",
        responder: "Exposed PC or Ally",
        response: "Misty Step / Disengage / ally shove out of hazard zone before hazard window",
        action_or_resource_cost: "Bonus Action + 2nd-level slot or 1 Action / movement",
        timing_window: "Before hazard trigger resolves",
        effect_type: "escape",
        mitigation_scope: "Removes the 14 declared hazard damage entirely.",
        specialist_dependency: "None for Disengage or ally reposition; Misty Step optional.",
        assumptions: "Clear exit lane verified during GM setup.",
      },
    ],
  };
}

function buildAreaExposureVariant(): F5VariantInput {
  return {
    variant_id: "A12-V3-area-exposure",
    kind: "area_exposure",
    title: "Variant 3: Area Exposure Across Clustered Party (3 PCs)",
    exposed_pc_count: 3,
    sources: [
      {
        id: "area-sweep-burst",
        source_name: "Captain + Gatehouse Oil Keg (area exposure)",
        source_kind: "gm_supplied_hazard",
        ability: "15-ft Cone / 10-ft Radius Ignition (DC 13 Dex save)",
        declared_damage: 18,
        resolution_assumption: "failed_save",
        window: "Round 1 area trigger",
        counts_toward_base_roster_dpr: false,
        notes: "18 declared damage per exposed PC on failed save (9 on half-damage success); 3 clustered PCs = 54 total party exposure.",
      },
    ],
    defensive_and_exposure_assumptions: [
      "Assume 3 of 4 PCs are exposed to fire, fail the DC 13 Dexterity save for half damage, and have no mitigation: 18 each, 54 total. A success would take 9.",
      "Responses are conditional alternatives, not assumed party abilities. The GM determines placement, cover and whether a turn occurs before ignition.",
    ],
    available_responses: [
      {
        id: "resp-spread-cover",
        responder: "All PCs",
        response: "Spread out past 10 ft or use half cover after observing the visible tell",
        action_or_resource_cost: "Normal movement",
        timing_window: "During positioning before ignition due window",
        effect_type: "reposition",
        mitigation_scope: "May reduce the number exposed or grant +2 to the Dexterity save if half cover applies.",
        specialist_dependency: null,
        assumptions: "Requires a turn after the tell, enough movement and a viable position on the GM's map.",
      },
      {
        id: "resp-dodge",
        responder: "Exposed PC",
        response: "Dodge",
        action_or_resource_cost: "1 Action",
        timing_window: "On a prior turn before ignition, effective until the start of the PC's next turn",
        effect_type: "mitigate",
        mitigation_scope: "Advantage on the Dexterity save; no direct damage reduction.",
        specialist_dependency: null,
        assumptions: "Requires a prior action opportunity, nonzero speed and no incapacitation. Unavailable if ignition precedes the PC's first turn.",
      },
      {
        id: "resp-absorb-elements",
        responder: "Exposed spellcaster",
        response: "Absorb Elements",
        action_or_resource_cost: "1 Reaction + 1st-level spell slot",
        timing_window: "When taking fire damage from ignition",
        effect_type: "mitigate",
        mitigation_scope: "Resistance to fire applies to the triggering damage (18 to 9, or 9 to 4 on a successful save).",
        specialist_dependency: "Requires access to Absorb Elements.",
        assumptions: "Assumes the spell is castable, reaction and slot are available, and no existing fire resistance applies.",
      },
      {
        id: "resp-evasion",
        responder: "Exposed PC with Evasion",
        response: "Evasion",
        action_or_resource_cost: "Passive; no action or reaction",
        timing_window: "When resolving the Dexterity save for half damage",
        effect_type: "mitigate",
        mitigation_scope: "No damage on success; half on failure (9 instead of 18).",
        specialist_dependency: "Requires the Evasion feature; not assumed on the level-5 caster.",
        assumptions: "Only if the PC has an applicable feature, is not incapacitated and this effect allows a Dexterity save for half damage.",
      },
    ],
  };
}

/**
 * Fixed A12 (Batch 9) F5 Damage / Overlapping Hazard / Area Exposure Worksheet input,
 * anchored to deterministic MathEngine targets for the baseline Level-5 party.
 */
export function buildFixedA12F5WorksheetInput(): F5WorksheetInput {
  const { mcd, ppp } = mechanicalBaseline();
  const targets = MathEngine.generateTargets(mcd, ppp.power_profile);
  const anchorHp = Math.max(targets.target_anchor_hp_min, Math.round(targets.target_roster_hp * 0.6));
  const escortHp = Math.max(1, targets.target_roster_hp - anchorHp);
  const captainDpr = Math.round(targets.sustained_dpr * 0.6);
  const guardDpr = Math.max(0, targets.sustained_dpr - captainDpr);

  return {
    worksheet_id: "A12-F5-baseline-gate-crossing",
    encounter_id: "fixture:flowState-baseline-v2",
    provenance: "synthetic_fixture",
    provenance_note: "Derived deterministically from mechanicalBaseline() (4x Lv5 party, 160 HP pool) and MathEngine.generateTargets; synthetic software worksheet, not a playtest or generated packet.",
    party_hp_pool: mcd.party.avg_hp_pool,
    math_targets: extractF5MathTargets(targets),
    roster: [
      { name: "Captain", role: "Anchor", hp: anchorHp, dpr: captainDpr },
      { name: "Guard", role: "Skirmisher", hp: escortHp, dpr: guardDpr },
    ],
    exposed_pc: {
      label: "Exposed Level-5 Caster / Controller (forward without cover)",
      max_hp: 34,
      current_hp: 34,
      ac: 14,
      save_assumption: "Dexterity save +2 (assumes failed save for declared upper-bound pressure)",
      defensive_assumptions: [
        "No pre-cast temporary HP or damage resistance active at Round 1 start.",
        "Reaction is available before enemy turns unless already spent.",
      ],
      exposure_assumptions: [
        "PC starts within 30 ft of the Captain and Guard without hard cover.",
        "Both enemies act before the PC's first turn (plausible unfavourable initiative opening).",
      ],
    },
    variants: [buildFocusedVariant(captainDpr, guardDpr), buildOverlappingHazardVariant(captainDpr, guardDpr), buildAreaExposureVariant()],
  };
}
