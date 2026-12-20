import { describe, it, expect } from "vitest";
import { MathEngine } from "../mathEngine.js";
import { calculateHpTargets } from "./rules/calculateHpTargets.js";
import { calculateComplexityBudget, validateLethality } from "./utils.js";
import { maxConsequentialEvents, maxTerrainSuggestions } from "../../combat/terrainPolicy.js";
import { validateCombatPlan } from "../../combat/validation.js";
import { flowFixture, flowState } from "../../combat/flowFixture.js";
import { buildVttMarkdown } from "../../utils/exportBuilders.js";
import { CartographerHandler } from "../handlers/cartographerHandler.js";
import { PublisherHandler } from "../handlers/publisherHandler.js";
import { BalanceHandler } from "../handlers/balanceHandler.js";
import { LeadMechanistHandler } from "../handlers/mechanistHandler.js";
import { buildPrompt } from "../../constants/prompts.js";
import { SimulationHooks } from "../simulation/simulationHooks.js";
import { inputFingerprint, resumeEncounter } from "../../combat/checkpoints.js";
import { PIPELINE_DEFINITION } from "../../pipelineDefinition.js";
import { ZodMechanicsSchema, type MasterContextDocument, type PowerProfile } from "../../types.js";
import type { MathContext } from "./types.js";

function highLevelPartyMcd(overrides: {
  encounter_structure?: MasterContextDocument["premise"]["encounter_structure"];
  combat_style?: MasterContextDocument["premise"]["combat_style"];
  target_rounds?: number;
  is_boss_fight?: boolean;
  failure_consequence?: MasterContextDocument["premise"]["failure_consequence"];
  avg_hp_pool?: number;
  allies?: MasterContextDocument["allies"];
  requested_enemies?: MasterContextDocument["party"]["requested_enemies"];
  let_dice_fall?: boolean;
  target_outcome?: MasterContextDocument["parameters"]["target_outcome"];
} = {}): MasterContextDocument {
  return {
    chain_of_thought_scratchpad: "Synthetic A01 high-level party fixture.",
    premise: {
      setting: "Shattered Causeway",
      tone: "Heroic",
      one_fight_day: false,
      encounter_structure: overrides.encounter_structure ?? "Skirmish",
      combat_style: overrides.combat_style ?? "Standard Brawl",
      target_rounds: overrides.target_rounds ?? 2,
      is_boss_fight: overrides.is_boss_fight ?? false,
      pipeline_mode: "Precision",
      encounter_count: 1,
      licensing_mode: "None",
      export_priority: "Standard",
      failure_consequence: overrides.failure_consequence ?? "narrative_setback",
      primary_material: "Stone",
      toy_list: [],
    },
    party: {
      size: 4,
      avg_level: 13,
      tier: 3,
      classes: ["Fighter", "Wizard", "Cleric", "Rogue"],
      avg_ac: 18,
      avg_hp_per_pc: 110,
      avg_hp_pool: overrides.avg_hp_pool ?? 440,
      avg_dpr: 45,
      high_threat_pcs: [],
      weapon_masteries: ["Push", "Topple"],
      strengths: [],
      vulnerabilities: [],
      resource_state: "Fresh",
      rest_frequency: "Long Rest",
      pcs: [],
      roleplay_hooks: [],
      is_dpr_estimated: false,
      is_ac_estimated: false,
      is_hp_estimated: false,
      requested_enemies: overrides.requested_enemies ?? [],
    },
    allies: overrides.allies ?? [],
    flags: {},
    parameters: {
      target_difficulty: "Hard",
      pc_objective: "Break through the vanguard",
      social_out_required: false,
      mythic_encounter: false,
      entry_condition: "fresh",
      target_outcome: overrides.target_outcome ?? "heavy_tax",
      let_dice_fall: overrides.let_dice_fall ?? true,
    },
  } as unknown as MasterContextDocument;
}

const mediumPpp = {
  nova_potential: "Medium",
  tier_classification: "B",
  one_fight_day_flags: {
    active: false,
    phase_count_required: 0,
    mandatory_initiative_expertise: false,
    concentration_break_required: false,
    xp_budget_modifier: 1.0,
  },
} as unknown as PowerProfile;

const highPpp = {
  ...mediumPpp,
  nova_potential: "High",
  tier_classification: "A",
} as unknown as PowerProfile;

describe("Batch 5 (F2): Pacing-aware durability and independent damage ceilings", () => {
  it("does not let a universal 0.4 ratio floor override a 1-round survival target in calculateHpTargets", () => {
    const syntheticCtx = {
      avgDpr: 25,
      effectivePartySize: 4,
      novaMultiplier: 1,
      sustainedDpr: 100,
      attritionFactor: 1,
      powerMultiplier: 1,
      environmentalFactor: 1,
      mcd: {
        premise: {
          combat_style: "Standard Brawl",
          encounter_structure: "Skirmish",
          target_rounds: 1,
        },
        party: {
          avg_level: 5,
          tier: 2,
          pcs: [],
        },
      },
      auditTrace: {},
    } as unknown as MathContext;

    const result = calculateHpTargets(syntheticCtx);
    expect(result.targetSurvivalHP).toBe(65);
    expect(result.rosterHp).toBe(65);
  });

  it("produces meaningfully different HP budgets for the same high-level party across short skirmish, holdout, and climax", () => {
    const oneRoundSkirmish = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 1 }),
      mediumPpp
    );
    const twoRoundSkirmish = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 2 }),
      mediumPpp
    );
    const holdout = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Siege",
        combat_style: "Alternative Objective",
        target_rounds: 4,
      }),
      mediumPpp
    );
    const climax = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Boss",
        is_boss_fight: true,
        target_rounds: 5,
        failure_consequence: "tpk_risk",
      }),
      mediumPpp
    );

    // 1-round and 2-round skirmishes must honor survival pacing rather than collapsing to the same /0.4 floor (506).
    expect(oneRoundSkirmish.target_roster_hp).toBe(263);
    expect(twoRoundSkirmish.target_roster_hp).toBe(395);
    expect(oneRoundSkirmish.target_roster_hp).toBeLessThan(twoRoundSkirmish.target_roster_hp);
    expect(twoRoundSkirmish.target_roster_hp).toBeLessThan(holdout.target_roster_hp);
    expect(holdout.target_roster_hp).toBeLessThan(climax.target_roster_hp);

    // Independent single-action lethality ceiling remains invariant across encounter durations.
    expect(oneRoundSkirmish.lethality_limit).toBe(twoRoundSkirmish.lethality_limit);
    expect(twoRoundSkirmish.lethality_limit).toBe(holdout.lethality_limit);
    expect(holdout.lethality_limit).toBe(climax.lethality_limit);

    // Intentional pacing overrides are explained in the summary.
    expect(oneRoundSkirmish.message).not.toContain("Pacing Overrides:");
    expect(holdout.message).toContain("Pacing Overrides:");
    expect(holdout.message).toContain("Alternative Objective");
    expect(climax.message).toContain("Pacing Overrides:");
    expect(climax.message).toContain("TPK risk buffer");
  });

  it("preserves independent enemy damage ceilings even when a holdout or climax has a large HP pool", () => {
    // Tighter party HP pool (320 -> non-boss maxSafeDpr = 160, scaled fresh ceiling = 180; boss maxSafeDpr = 213, scaled = 240)
    const holdout = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Siege",
        combat_style: "Alternative Objective",
        target_rounds: 6,
        avg_hp_pool: 320,
      }),
      mediumPpp
    );
    const climax = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Boss",
        is_boss_fight: true,
        target_rounds: 6,
        failure_consequence: "tpk_risk",
        avg_hp_pool: 320,
      }),
      mediumPpp
    );

    const nonBossSafeCeiling = Math.round(Math.floor(320 / 2.0) * 1.125);
    const bossSafeCeiling = Math.round(Math.floor(320 / 1.5) * 1.125);

    expect(holdout.sustained_dpr).toBeLessThanOrEqual(nonBossSafeCeiling);
    expect(climax.sustained_dpr).toBeLessThanOrEqual(bossSafeCeiling);
  });

  it("preserves explicitly justified boss nova-protection on short boss fights and explains the override", () => {
    const shortBoss = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Boss",
        is_boss_fight: true,
        target_rounds: 1,
      }),
      highPpp
    );

    // High nova = 45 * 4 * 3.0 = 540; fresh scaled floor = 608; 1-round survival HP = 395.
    expect(shortBoss.target_anchor_hp_min).toBeGreaterThanOrEqual(shortBoss.nova_dpr);
    expect(shortBoss.target_roster_hp).toBeGreaterThanOrEqual(shortBoss.target_anchor_hp_min);
    expect(shortBoss.message).toContain("Pacing Overrides:");
    expect(shortBoss.message).toContain("Boss nova-protection floor");

    const fragileShortBoss = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Boss",
        is_boss_fight: true,
        target_rounds: 1,
        requested_enemies: [
          {
            name: "Glass Lich",
            type: "Boss",
            quantity: 1,
            is_fragile: true,
            is_stat_locked: false,
          } as any,
        ],
      }),
      highPpp
    );

    expect(fragileShortBoss.is_fragile).toBe(true);
    expect(fragileShortBoss.target_roster_hp).toBe(395);
    expect(fragileShortBoss.message).not.toContain("Boss nova-protection floor");
  });

  it("preserves allied contributions in short fights without breaching independent enemy damage ceilings", () => {
    const baseSkirmish = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 2, avg_hp_pool: 320 }),
      mediumPpp
    );
    const alliedSkirmish = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Skirmish",
        target_rounds: 2,
        avg_hp_pool: 320,
        allies: [
          {
            name: "Vanguard Knights",
            type: "Specific",
            role: "Frontline",
            quantity: 2,
            avg_dpr: 30,
            avg_cr: 5,
            is_independent: true,
            dismiss_organically: false,
            stats_provided: false,
            general_context: null,
          } as any,
        ],
      }),
      mediumPpp
    );

    const nonBossSafeCeiling = Math.round(Math.floor(320 / 2.0) * 1.125);
    expect(alliedSkirmish.target_roster_hp).toBeGreaterThan(baseSkirmish.target_roster_hp);
    expect(alliedSkirmish.target_action_budget).toBeGreaterThan(baseSkirmish.target_action_budget);
    expect(alliedSkirmish.sustained_dpr).toBeLessThanOrEqual(nonBossSafeCeiling);
  });

  it("allows authoritative short-fight DPR/HP pairs when target rounds are provided to validateLethality", () => {
    const shortSkirmish = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 1 }),
      mediumPpp
    );
    // 203 DPR / 263 HP = 0.77 ratio: valid for a 1-round skirmish, while legacy 2-arg remains [0.20, 0.60].
    expect(validateLethality(shortSkirmish.sustained_dpr, shortSkirmish.target_roster_hp, 1)).toBe(true);
    expect(validateLethality(203, 263)).toBe(false);

    // ZodMechanicsSchema accepts the authoritative 1-round skirmish budget without contradiction.
    const parsed = ZodMechanicsSchema.safeParse({
      chain_of_thought_scratchpad: "Short 1-round skirmish mechanics.",
      mechanics: {
        tier: 3,
        xp_budget_raw: 6000,
        encounter_multiplier: 1.0,
        xp_budget_adjusted: 6000,
        action_ratio_target: "2:1",
        max_ac: 18,
        max_attack_bonus: 9,
        max_save_dc: 16,
        anchor_hp_range: {
          min: shortSkirmish.target_anchor_hp_min,
          max: shortSkirmish.target_anchor_hp_max,
        },
        minion_hp_range: { min: 30, max: 50 },
        total_roster_hp: shortSkirmish.target_roster_hp,
        damage_per_round_target: shortSkirmish.sustained_dpr,
        legendary_actions_required: 0,
        surrender_threshold: 0.25,
        mastery_zone_type: "None",
        mastery_interactions: [],
        resource_drain_target: 0.15,
        mythic_encounter: false,
        estimated_lifespan_rounds: 1,
        nova_risk_flag: false,
        nova_dpr_estimated: shortSkirmish.nova_dpr,
        max_single_action_damage: shortSkirmish.lethality_limit,
        is_boss_archetype: false,
        is_fragile: false,
        pacing_estimate_minutes: 20,
        slog_risk_warning: false,
        action_budget: {
          target_effective_actions: shortSkirmish.target_action_budget,
          legendary_actions: 0,
          reaction_pressure: "low",
          reaction_budget: shortSkirmish.reaction_budget,
          reactive_multi_act: false,
        },
        exhaustion_risk: false,
        reliability_counters_required: false,
        phase_triggers: [],
        resilience_factor: shortSkirmish.resilience_factor,
        resilience_requirement: shortSkirmish.resilience_requirement,
      },
      section_7: "Short skirmish balance summary.",
    });
    expect(parsed.success).toBe(true);
  });

  it("explains deterministic outcome scaling overrides in pacing_overrides and summary", () => {
    const brink = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Boss",
        is_boss_fight: true,
        target_rounds: 4,
        let_dice_fall: false,
        target_outcome: "brink_of_defeat",
      }),
      mediumPpp
    );
    const safe = MathEngine.generateTargets(
      highLevelPartyMcd({
        encounter_structure: "Skirmish",
        target_rounds: 2,
        let_dice_fall: false,
        target_outcome: "safe_victory",
      }),
      mediumPpp
    );

    expect(brink.pacing_overrides?.some(o => o.includes("Deterministic brink_of_defeat scaling (1.4x)"))).toBe(true);
    expect(brink.message).toContain("Deterministic brink_of_defeat scaling (1.4x)");
    expect(safe.pacing_overrides?.some(o => o.includes("Deterministic safe_victory scaling (0.9x)"))).toBe(true);
    expect(safe.message).toContain("Deterministic safe_victory scaling (0.9x)");
  });

  it("scales terrain suggestions and consequential events by mode and duration rather than party level tier", () => {
    const shortSkirmish = highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 2 });
    const holdout = highLevelPartyMcd({
      encounter_structure: "Siege",
      combat_style: "Alternative Objective",
      target_rounds: 4,
    });
    const climax = highLevelPartyMcd({
      encounter_structure: "Boss",
      is_boss_fight: true,
      target_rounds: 5,
    });

    const skirmishBudget = calculateComplexityBudget(shortSkirmish.premise);
    const holdoutBudget = calculateComplexityBudget(holdout.premise);
    const climaxBudget = calculateComplexityBudget(climax.premise);

    expect(skirmishBudget.maxTerrainSuggestions).toBe(1);
    expect(skirmishBudget.maxConsequentialEvents).toBe(1);
    expect(holdoutBudget.maxTerrainSuggestions).toBe(2);
    expect(holdoutBudget.maxConsequentialEvents).toBe(3);
    expect(climaxBudget.maxTerrainSuggestions).toBe(3);
    expect(climaxBudget.maxConsequentialEvents).toBe(4);

    // Verify helper exports agree and are independent of party level/tier.
    expect(maxTerrainSuggestions(shortSkirmish.premise)).toBe(1);
    expect(maxConsequentialEvents(shortSkirmish.premise)).toBe(1);
    expect(maxTerrainSuggestions(holdout.premise)).toBe(2);
    expect(maxConsequentialEvents(holdout.premise)).toBe(3);
    expect(maxTerrainSuggestions(climax.premise)).toBe(3);
    expect(maxConsequentialEvents(climax.premise)).toBe(4);

    const tier1ShortSkirmish = highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 2 });
    tier1ShortSkirmish.party.avg_level = 2;
    tier1ShortSkirmish.party.tier = 1;
    const tier4ShortSkirmish = highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 2 });
    tier4ShortSkirmish.party.avg_level = 19;
    tier4ShortSkirmish.party.tier = 4;

    expect(MathEngine.generateTargets(tier1ShortSkirmish, mediumPpp).complexity_budget)
      .toEqual(MathEngine.generateTargets(tier4ShortSkirmish, mediumPpp).complexity_budget);
  });

  it("enforces mode+duration consequential-event cap in Combat Flow validation", () => {
    const state = flowState();
    state.mcd = {
      ...state.mcd!,
      premise: {
        ...state.mcd!.premise,
        encounter_structure: "Skirmish",
        target_rounds: 2,
        is_boss_fight: false,
      },
    };
    const plan = flowFixture();
    // 1 event fits a 2-round Skirmish (cap = 1).
    expect(() => validateCombatPlan(plan, state, false)).not.toThrow();

    // Adding a second consequential event exceeds the 2-round Skirmish cap (1).
    const second = structuredClone(plan.events[0]);
    second.id = "second_cut";
    second.slot = 2;
    second.initiation.command!.id = "second_prep";
    second.initiation.command!.priority = 11;
    second.execution.id = "second_exec";
    second.execution.priority = 1;
    second.when.events.push({ event: "cut_chain", status: "resolved" });
    plan.events.push(second);
    plan.rounds[1].primary.initiates.push("second_cut");

    expect(() => validateCombatPlan(plan, state, false)).toThrow(
      "exceeding the 1-event complexity budget for Skirmish (2 rounds)"
    );

    // Same 2-round plan as a Boss clash allows up to 2 consequential events.
    state.mcd.premise.encounter_structure = "Boss";
    state.mcd.premise.is_boss_fight = true;
    expect(() => validateCombatPlan(plan, state, false)).not.toThrow();
  });

  it("enforces mode+duration terrain suggestion limits in CartographerHandler", async () => {
    const mcd = highLevelPartyMcd({ encounter_structure: "Siege", target_rounds: 4 });
    mcd.terrain_policy = { generateSuggestions: true, existingBattlefieldNotes: "" };
    const suggestion = {
      name: "Barricade",
      purpose: "Slow enemy advance",
      placement: "Place across any corridor choke point.",
      setup_check: "Confirm corridor width fits a 10ft barrier.",
      mechanics: {
        trigger: "Creature attempts to cross the barricade",
        cost: "Action (Utilize) to shove aside",
        tell: "Splintered timbers creak under weight",
        timing: "On mover's turn",
        resolution: "DC 14 Strength check",
        damage: "None.",
        success: "Clears a 5ft gap",
        failure: "Movement stops in front of the barricade",
        limit: "Until cleared",
      },
    };
    const ai = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            chain_of_thought_scratchpad: "Generated 3 suggestions for a 4-round Siege.",
            suggestions: [
              { ...suggestion, name: "Barricade A" },
              { ...suggestion, name: "Barricade B" },
              { ...suggestion, name: "Barricade C" },
            ],
          }),
        }),
      },
    };
    const handler = new CartographerHandler(ai);
    // 4-round Siege allows at most 2 optional terrain suggestions (even for a Tier 3 party).
    await expect(
      handler.execute({ mcd } as any, { gmOverrides: "", gmNotes: "", gmConcerns: "", toyList: [] } as any)
    ).rejects.toThrow("Siege (4 rounds) allows at most 2 optional terrain suggestions");
  });

  it("surfaces intentional pacing overrides in PublisherHandler appendix and VTT exports", async () => {
    const shortBossMcd = highLevelPartyMcd({
      encounter_structure: "Boss",
      is_boss_fight: true,
      target_rounds: 1,
    });
    const targets = MathEngine.generateTargets(shortBossMcd, highPpp);
    const state: any = {
      mcd: shortBossMcd,
      math_engine_targets: targets,
      mechanics: {
        chain_of_thought_scratchpad: "Balanced.",
        mechanics: {
          xp_budget_adjusted: 9000,
          total_roster_hp: targets.target_roster_hp,
          damage_per_round_target: targets.sustained_dpr,
          estimated_lifespan_rounds: 1,
          nova_risk_flag: true,
          nova_dpr_estimated: targets.nova_dpr,
          resilience_factor: targets.resilience_factor,
          resilience_requirement: targets.resilience_requirement,
        },
      },
      section_1_3_8_narrative: { section_1_cover: "# Climax", section_8_hooks: "Hooks" },
      section_4_zones_structured: { grid_dimensions: { width: 10, height: 10 }, axes: [] },
      section_5_actors_structured: {
        chain_of_thought_scratchpad: "Actors.",
        actors: [
          {
            name: "Ash Warden",
            type: "Anchor",
            hp: targets.target_roster_hp,
            ac: 18,
            dpr: targets.sustained_dpr,
            size: "Large",
            speed: 30,
            initiative_bonus: 5,
            behavior_script: "Hold the bridge.",
            design_justification: "Boss anchor.",
            traits: [],
            actions: ["Cleave"],
            phases: [],
          },
        ],
      },
      section_6_timeline: "Round 1: Engage.",
    };

    const vtt = buildVttMarkdown(state, false);
    expect(vtt).toContain("- Complexity budget:");
    expect(vtt).toContain("- Pacing overrides:");
    expect(vtt).toContain("Boss nova-protection floor");

    const ai = {
      models: {
        generateContent: async () => ({
          text: [
            "[SCRATCHPAD]Done[/SCRATCHPAD]",
            "[SEMANTIC_HTML]<section><h1>Climax</h1></section>[/SEMANTIC_HTML]",
            "[TACTICAL_BRIEFING_MARKDOWN]# Briefing[/TACTICAL_BRIEFING_MARKDOWN]",
            "[VTT_MARKDOWN]### VTT[/VTT_MARKDOWN]",
          ].join("\n"),
        }),
      },
    };
    const published = await new PublisherHandler(ai).execute(
      state,
      { gmOverrides: "", gmNotes: "", gmConcerns: "" } as any
    );
    expect(published.publisher_output).toContain("**Pacing Overrides:**");
    expect(published.publisher_output).toContain("Boss nova-protection floor");
    expect(published.publisher_output).toContain("**Complexity Budget:**");
    expect(published.publisher_output).toContain("(Observed DPR/HP; pacing-driven)");
    expect(published.publisher_output).not.toContain("(Target: 0.40)");
  });

  it("keeps enemy DPR completely decoupled from roster HP across durations and overrides", () => {
    const skirmish1 = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 1 }),
      mediumPpp
    );
    const holdout4 = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Siege", target_rounds: 4, combat_style: "Alternative Objective" }),
      mediumPpp
    );
    const boss1 = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Boss", is_boss_fight: true, target_rounds: 1 }),
      mediumPpp
    );
    const climax5 = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Boss", is_boss_fight: true, target_rounds: 5 }),
      mediumPpp
    );

    // Same party with same attrition/power/environment -> enemy DPR never creeps up just because HP grew.
    expect(holdout4.target_roster_hp).toBeGreaterThan(skirmish1.target_roster_hp * 3);
    expect(holdout4.sustained_dpr).toBe(skirmish1.sustained_dpr);
    expect(climax5.target_roster_hp).toBeGreaterThan(boss1.target_roster_hp * 1.8);
    expect(climax5.sustained_dpr).toBe(boss1.sustained_dpr);
    expect(climax5.sustained_dpr).toBeLessThanOrEqual(climax5.max_safe_dpr!);
  });

  it("never deadlocks ZodMechanicsSchema or validateNovaProof across valid MCD/PPP combinations", () => {
    const structures = ["Skirmish", "Wave", "Siege", "Boss", "Puzzle"] as const;
    const roundsList = [1, 2, 4, 6];
    const entries = ["fresh", "winded", "depleted"] as const;
    const outcomes = ["safe_victory", "heavy_tax", "brink_of_defeat"] as const;
    const styles = ["Standard Brawl", "Alternative Objective"] as const;

    for (const structure of structures) {
      for (const target_rounds of roundsList) {
        for (const entry_condition of entries) {
          for (const target_outcome of outcomes) {
            for (const let_dice_fall of [true, false]) {
              for (const combat_style of styles) {
                const mcd = highLevelPartyMcd({
                  encounter_structure: structure,
                  is_boss_fight: structure === "Boss",
                  target_rounds,
                  combat_style,
                });
                mcd.party.avg_hp_pool = 320;
                mcd.parameters.entry_condition = entry_condition;
                mcd.parameters.target_outcome = target_outcome;
                mcd.parameters.let_dice_fall = let_dice_fall;

                const targets = MathEngine.generateTargets(mcd, highPpp);
                expect(targets.sustained_dpr).toBeLessThanOrEqual(targets.max_safe_dpr!);
                if (structure === "Boss") {
                  expect(targets.target_anchor_hp_min).toBeGreaterThanOrEqual(targets.nova_dpr);
                  expect(targets.target_roster_hp).toBeGreaterThanOrEqual(targets.target_anchor_hp_min);
                }

                const parsed = ZodMechanicsSchema.safeParse({
                  chain_of_thought_scratchpad: "Authoritative targets.",
                  section_7: "Summary.",
                  mechanics: {
                    tier: 3,
                    xp_budget_raw: 6000,
                    encounter_multiplier: 1,
                    xp_budget_adjusted: 6000,
                    action_ratio_target: "1.5:1",
                    max_ac: 18,
                    max_attack_bonus: 9,
                    max_save_dc: 17,
                    anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
                    minion_hp_range: { min: 20, max: 40 },
                    total_roster_hp: targets.target_roster_hp,
                    damage_per_round_target: targets.sustained_dpr,
                    legendary_actions_required: 0,
                    surrender_threshold: 0.1,
                    mastery_zone_type: "Open",
                    mastery_interactions: [],
                    resource_drain_target: 0.25,
                    mythic_encounter: false,
                    estimated_lifespan_rounds: targets.benchmark_lifespan,
                    nova_risk_flag: true,
                    nova_dpr_estimated: targets.nova_dpr,
                    max_single_action_damage: targets.lethality_limit,
                    is_boss_archetype: structure === "Boss",
                    is_fragile: targets.is_fragile,
                    pacing_estimate_minutes: 30,
                    slog_risk_warning: false,
                    action_budget: {
                      target_effective_actions: targets.target_action_budget,
                      legendary_actions: 0,
                      reaction_pressure: "low",
                      reaction_budget: targets.reaction_budget,
                      reactive_multi_act: false,
                    },
                    exhaustion_risk: false,
                    reliability_counters_required: false,
                    phase_triggers: [],
                    resilience_factor: targets.resilience_factor,
                    resilience_requirement: targets.resilience_requirement,
                  },
                });
                expect(parsed.success, `${structure}/${target_rounds}r/${entry_condition}/${target_outcome}/dice=${let_dice_fall}/${combat_style}`).toBe(true);
              }
            }
          }
        }
      }
    }
  });

  it("enforces authoritative sustained_dpr and independent max_safe_dpr ceiling in BalanceHandler.onValidate", () => {
    const mcd = highLevelPartyMcd({
      encounter_structure: "Siege",
      target_rounds: 4,
      combat_style: "Alternative Objective",
    });
    mcd.party.avg_hp_pool = 320;
    const targets = MathEngine.generateTargets(mcd, highPpp);
    const ppp = {
      chain_of_thought_scratchpad: "",
      power_profile: {
        ...highPpp,
        tier_classification: "A",
        primary_threat_vector: "Nova",
        subclass_force_multipliers: [],
        known_exploits: [],
        recommended_monster_upgrades: {
          hp_increase_percent: 0,
          initiative_bonus: "+0",
          convert_actions_to_bonus_actions: false,
          unconditional_bps_resistance: false,
          solo_boss_legendary_actions: "",
        },
        exploit_mitigations: [],
      },
    };
    const state: any = { mcd, ppp, math_engine_targets: targets };
    const handler = new BalanceHandler({});
    const makePayload = (dpr: number) => ({
      mechanics: {
        max_ac: 18,
        anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
        total_roster_hp: targets.target_roster_hp,
        damage_per_round_target: dpr,
        nova_dpr_estimated: targets.nova_dpr,
        phase_triggers: [],
        action_budget: {
          target_effective_actions: targets.target_action_budget,
          reaction_budget: targets.reaction_budget,
        },
      },
    });

    // Authoritative low DPR/HP ratio (ceiling-clamped Siege holdout) passes BalanceHandler cleanly.
    expect(() => (handler as any).onValidate(makePayload(targets.sustained_dpr), state)).not.toThrow();

    // Exceeding the independent safe DPR ceiling (even within +15%) is rejected.
    expect(() => (handler as any).onValidate(makePayload(targets.max_safe_dpr! + 5), state)).toThrow(
      /SAFE DPR CEILING EXCEEDED/
    );

    // Drifting >15% below authoritative sustained_dpr is rejected.
    expect(() => (handler as any).onValidate(makePayload(Math.floor(targets.sustained_dpr * 0.7)), state)).toThrow(
      /SUSTAINED DPR DRIFT DETECTED/
    );
  });

  it("handles fractional/infinite rounds safely in calculateComplexityBudget and clamps lethality bounds", () => {
    const fractionalBoss = calculateComplexityBudget({
      encounter_structure: "Boss",
      is_boss_fight: true,
      target_rounds: 0.4,
    });
    expect(fractionalBoss.maxTerrainSuggestions).toBe(1);
    expect(fractionalBoss.maxConsequentialEvents).toBe(1);
    expect(fractionalBoss.rationale).toContain("1-round short pacing");

    const infiniteSkirmish = calculateComplexityBudget({
      encounter_structure: "Skirmish",
      target_rounds: Number.POSITIVE_INFINITY,
    });
    expect(infiniteSkirmish.pacingBand).toBe("standard");
    expect(infiniteSkirmish.rationale).toContain("4-round standard pacing");

    expect(MathEngine.getLethalityErrorMessage(10, 100, -2)).not.toContain("-2-round");
    expect(MathEngine.validateLethality(10, 100, 0.1)).toBe(false);
  });

  it("labels hybrid Skirmish (Boss) in flowValidation and invalidates unfinished pre-Batch-5 jobs at BOT_4_BALANCE", () => {
    const state = flowState();
    state.mcd = {
      ...state.mcd!,
      premise: {
        ...state.mcd!.premise,
        encounter_structure: "Skirmish",
        is_boss_fight: true,
        target_rounds: 1,
      },
    };
    const plan = flowFixture();
    plan.rounds = [plan.rounds[0]];
    const second = structuredClone(plan.events[0]);
    second.id = "second_cut";
    second.slot = 2;
    second.initiation.command!.id = "second_prep";
    second.initiation.command!.priority = 11;
    second.execution.id = "second_exec";
    second.execution.priority = 1;
    second.when.events.push({ event: "cut_chain", status: "resolved" });
    plan.events.push(second);
    plan.rounds[0].primary.initiates.push("second_cut");

    expect(() => validateCombatPlan(plan, state, false)).toThrow(
      "exceeding the 1-event complexity budget for Skirmish (Boss) (1 rounds)"
    );

    // Pre-Batch-5 unfinished job lacking complexity_budget invalidates at BOT_4_BALANCE (index 2).
    const mcd = highLevelPartyMcd({ encounter_structure: "Skirmish", target_rounds: 1 });
    mcd.terrain_policy = { generateSuggestions: false, existingBattlefieldNotes: "" };
    const legacyTargets: any = { ...MathEngine.generateTargets(mcd, mediumPpp) };
    delete legacyTargets.complexity_budget;
    const unfinishedJob: any = {
      id: "pre-batch5",
      status: "interrupted",
      createdAt: 1,
      updatedAt: 1,
      pipelineVersion: 2,
      setup: { generateTerrainSuggestions: false, existingBattlefieldNotes: "" },
      events: [],
      finalState: {
        mcd,
        ppp: { chain_of_thought_scratchpad: "", power_profile: { ...mediumPpp, tier_classification: "B", primary_threat_vector: "Melee", subclass_force_multipliers: [], known_exploits: [], recommended_monster_upgrades: { hp_increase_percent: 0, initiative_bonus: "+0", convert_actions_to_bonus_actions: false, unconditional_bps_resistance: false, solo_boss_legendary_actions: "" }, exploit_mitigations: [] } },
        math_engine_targets: legacyTargets,
        mechanics: { chain_of_thought_scratchpad: "", section_7: "", mechanics: { total_roster_hp: 500, damage_per_round_target: 200, action_ratio_target: "1.5:1", anchor_hp_range: { min: 250, max: 350 }, minion_hp_range: { min: 20, max: 40 }, mastery_zone_type: "Open", mastery_interactions: [], mythic_encounter: false, nova_risk_flag: false, is_boss_archetype: false, slog_risk_warning: false, action_budget: { reaction_pressure: "low" }, phase_triggers: [] } },
      },
    };
    const balanceIdx = PIPELINE_DEFINITION.findIndex(s => s.id === "BOT_4_BALANCE");
    unfinishedJob.finalState.pipeline_checkpoint = {
      version: 2,
      next_step: "COMBAT_FLOW_DRAFT",
      audit_attempts: 0,
      auditor_feedback: "",
      inputs: {
        BOT_0_BRIEFING: inputFingerprint(unfinishedJob.finalState, 0),
        BOT_6_PROFILER: inputFingerprint(unfinishedJob.finalState, 1),
        BOT_4_BALANCE: "pre-batch5-fingerprint",
      },
      generation_attempts: {},
    };
    expect(resumeEncounter(unfinishedJob)).toBe(balanceIdx);
    expect(inputFingerprint(unfinishedJob.finalState, balanceIdx)).toBeTruthy();

    // Pacing-aware SimulationHooks does not false-warn on a 5-round climax phase matching encounter pacing.
    const climaxTargets = MathEngine.generateTargets(
      highLevelPartyMcd({ encounter_structure: "Boss", is_boss_fight: true, target_rounds: 5 }),
      mediumPpp
    );
    const climaxRatio = climaxTargets.sustained_dpr / climaxTargets.target_roster_hp;
    const warning = SimulationHooks.validateLethalityRatio(
      { name: "Climax Boss", hp: climaxTargets.target_roster_hp, dpr: climaxTargets.sustained_dpr } as any,
      { phase_id: "P2", narrative_beat: "Bloodied", hp_pool_behavior: "REMAINING", state_overrides: {} } as any,
      climaxRatio
    );
    expect(warning).toBeNull();
  });

  it("enforces max_safe_dpr in LeadMechanistHandler and keeps Auditor Constraint 23 active on terrain_policy runs", () => {
    const mcd = highLevelPartyMcd({
      encounter_structure: "Siege",
      target_rounds: 4,
      combat_style: "Alternative Objective",
    });
    mcd.party.avg_hp_pool = 320;
    mcd.terrain_policy = { generateSuggestions: false, existingBattlefieldNotes: "" };
    const ppp = {
      chain_of_thought_scratchpad: "",
      power_profile: {
        ...highPpp,
        tier_classification: "A",
        primary_threat_vector: "Nova",
        subclass_force_multipliers: [],
        known_exploits: [],
        recommended_monster_upgrades: {
          hp_increase_percent: 0,
          initiative_bonus: "+0",
          convert_actions_to_bonus_actions: false,
          unconditional_bps_resistance: false,
          solo_boss_legendary_actions: "",
        },
        exploit_mitigations: [],
      },
    };
    const targets = MathEngine.generateTargets(mcd, highPpp);
    const state: any = {
      mcd,
      ppp,
      math_engine_targets: targets,
      mechanics: {
        mechanics: {
          total_roster_hp: targets.target_roster_hp,
          damage_per_round_target: targets.sustained_dpr,
          anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
          action_budget: {
            target_effective_actions: targets.target_action_budget,
            reaction_budget: targets.reaction_budget,
          },
        },
      },
    };

    const mechanist = new LeadMechanistHandler({});
    // Exceeding max_safe_dpr even within +10% of sustained_dpr must be rejected.
    const overCeilingRoster = {
      actors: [
        {
          name: "Siege Captain",
          type: "Anchor",
          hp: targets.target_roster_hp,
          dpr: targets.max_safe_dpr! + 5,
          action_economy: {
            effective_actions: targets.target_action_budget,
            reactions_per_round: targets.reaction_budget,
          },
        },
      ],
    };
    expect(() => (mechanist as any).onValidate(overCeilingRoster, state)).toThrow(/SAFE DPR CEILING EXCEEDED/);

    const auditorPrompt = buildPrompt("BOT_5_AUDITOR", { mcd });
    expect(auditorPrompt).toContain("Mark legacy axis-only constraints (5, 13 and 24) not applicable.");
    expect(auditorPrompt).toContain("Constraint 23 applies to consequential events in both modes");
  });
});
