import { describe, expect, it, vi } from 'vitest';
import { AuditorHandler } from '../services/handlers/auditorHandler.js';
import {
  auditMasteryConsistency,
  buildDefenseAudit,
  calculateDefenseBudget,
  renderDefenseSummaryMarkdown,
  validateActorDefenses,
  validateBalanceDefenses,
  type LimitedDefense,
} from './defensePolicy.js';
import { COMBAT_FLOW_PROMPT } from './prompts.js';
import { EVENT_RULES, type CombatPlanV2 } from './contracts.js';
import {
  SYSTEM_PROMPTS,
  TACTICAL_PLAYBOOK,
} from '../constants/prompts.js';
import { STABILITY_TRAITS } from '../constants/traits.js';
import { MathEngine } from '../services/mathEngine.js';
import { SimulationEngine } from '../services/simulationEngine.js';
import { SimulationHooks } from '../services/simulation/simulationHooks.js';
import { TacticalBriefingService } from '../services/tacticalBriefingService.js';
import { buildObsidianMarkdown, buildVttMarkdown } from '../utils/exportBuilders.js';
import { inputFingerprint, validOutput } from './checkpoints.js';
import { PIPELINE_DEFINITION } from '../pipelineDefinition.js';
import { advance, emptyMemory } from './testing/referenceModel.js';
import { flowState, observed } from './flowFixture.js';
import { mechanicalBaseline } from '../services/handlers/mechanicalBaseline.fixture.js';
import { ZodActorPhaseSchema, ZodMcdSchema, ZodMechanicsSchema, ZodPppSchema, type Actor, type FullPipelineState, type MasterContextDocument } from '../types.js';

function limitedDefense(overrides: Partial<LimitedDefense> = {}): LimitedDefense {
  return {
    name: 'Reactive Recovery',
    category: 'displacement_resistance',
    scope: 'costed_counter',
    cue: 'Drops into a low braced stance with iron spurs scraping the stone.',
    cost_or_limitation: 'Costs its 1/round Reaction; reduces forced movement by 10 ft or stands up.',
    unavailable_when: 'Unavailable once its Reaction is spent this round, or while Incapacitated or Restrained.',
    persisting_progress: 'Attack damage, rider effects, and remaining displacement beyond 10 ft persist.',
    negated_tactics: ['Push', 'Topple'],
    ...overrides,
  };
}

function baseActor(overrides: Partial<Actor> = {}): Actor {
  return {
    name: 'Iron Warden',
    type: 'Anchor',
    ac: 17,
    hp: 150,
    size: 'Medium',
    speed: 30,
    dpr: 36,
    initiative_bonus: 4,
    temp_hp: 0,
    is_untargetable: false,
    is_invulnerable: false,
    stall_until_round: null,
    last_phase_transition_round: null,
    current_phase_id: null,
    traits: ['Reactive Recovery (Reaction): When pushed or knocked prone, brace to reduce push by 10 ft or stand up.'],
    actions: ['Halberd Sweep: +8 to hit, 18 slashing damage.'],
    defenses: [limitedDefense()],
    behavior_script: 'Holds the central span and spends its reaction only on ledge-threatening shoves.',
    design_justification: 'Deliberate single limited stability defense with clear reaction counterplay.',
    ...overrides,
  };
}

function makeMcd(overrides: Partial<MasterContextDocument> = {}): MasterContextDocument {
  const base = mechanicalBaseline().mcd;
  return ZodMcdSchema.parse({
    ...base,
    premise: {
      ...base.premise,
      setting: 'Narrow stone bridge over a roaring gorge',
      encounter_structure: 'Boss',
      is_boss_fight: true,
      party_archetype: 'Control-Heavy Mages',
      target_rounds: 4,
      ...(overrides.premise ?? {}),
    },
    party: {
      ...base.party,
      avg_level: 7,
      tier: 2,
      weapon_masteries: ['Push', 'Topple'],
      ...(overrides.party ?? {}),
    },
    terrain_policy: 'terrain_policy' in overrides
      ? overrides.terrain_policy
      : {
          generateSuggestions: false,
          existingBattlefieldNotes: 'Narrow bridge over a roaring gorge with a chained draw-lever.',
        },
  });
}

type PppDoc = NonNullable<FullPipelineState['ppp']>;
type MechanicsDoc = NonNullable<FullPipelineState['mechanics']>;
function makePpp(overrides: Partial<PppDoc> = {}): PppDoc {
  const base = mechanicalBaseline().ppp;
  return ZodPppSchema.parse({
    ...base,
    power_profile: {
      ...base.power_profile,
      tier_classification: 'B',
      primary_threat_vector: 'Hard Control & Forced Movement (Push/Topple)',
      known_exploits: ['Push into gorge', 'Topple lock'],
      ...(overrides.power_profile ?? {}),
    },
  });
}

function baseState(overrides: Partial<FullPipelineState> = {}): FullPipelineState {
  const mcd = makeMcd();
  const ppp = makePpp();
  const targets = MathEngine.generateTargets(mcd, ppp.power_profile);

  const mechanics: MechanicsDoc = ZodMechanicsSchema.parse({
    chain_of_thought_scratchpad: 'Budgeted limited defense on the Anchor; lieutenants stay susceptible to Push/Topple.',
    section_7: 'Deterministic math and defense budget section.',
    mechanics: {
      tier: 2,
      xp_budget_raw: 3000,
      encounter_multiplier: 1.5,
      xp_budget_adjusted: 4500,
      action_ratio_target: '2:1',
      max_ac: 18,
      max_attack_bonus: 8,
      max_save_dc: 15,
      anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
      minion_hp_range: { min: 40, max: 65 },
      total_roster_hp: targets.target_roster_hp,
      damage_per_round_target: targets.sustained_dpr,
      legendary_actions_required: 2,
      surrender_threshold: 0.2,
      mastery_zone_type: 'Hazardous',
      mastery_interactions: [
        'Push can force lieutenants off the center span or bait the Warden reaction.',
        'Topple grants melee advantage once the Warden reaction is spent.',
      ],
      resource_drain_target: 0.35,
      mythic_encounter: false,
      estimated_lifespan_rounds: 4,
      nova_risk_flag: false,
      nova_dpr_estimated: targets.nova_dpr,
      max_single_action_damage: 24,
      is_boss_archetype: true,
      is_fragile: false,
      pacing_estimate_minutes: 45,
      slog_risk_warning: false,
      resilience_factor: targets.resilience_factor,
      action_budget: {
        target_effective_actions: targets.target_action_budget,
        legendary_actions: 2,
        reaction_pressure: 'high',
        reaction_budget: targets.reaction_budget,
        reactive_multi_act: false,
      },
      exhaustion_risk: false,
      reliability_counters_required: false,
      phase_triggers: [
        {
          phase_name: 'Bloodied Stance Shift',
          hp_threshold: 50,
          trigger: 'Bloodied',
          effect: 'Stance_Shift',
          budget_shift: 1.0,
          new_mechanic: 'Switches to two-handed reach sweeps while keeping spent reactions and severed chain progress intact.',
          sensory_ledger: {
            visual: 'Cracked shield hits the flagstones.',
            auditory: 'Rivet plates hiss open.',
            mechanical: 'Reaches 10 ft; resolved consequences and spent round-1 reactions persist.',
          },
          narrative_beat: 'The Warden drops its damaged shield and commits to desperate reach attacks.',
        },
      ],
    },
  });

  const actors: Actor[] = [
    baseActor(),
    baseActor({
      name: 'Bridge Marauder',
      type: 'Skirmisher',
      hp: 58,
      ac: 15,
      dpr: 18,
      traits: ['Pack Pressure: Gains +2 to hit when flanking a creature near the parapet.'],
      actions: ['Boarding Axe: +6 to hit, 12 slashing damage.'],
      defenses: [],
    }),
  ];

  return {
    mcd,
    ppp,
    math_engine_targets: targets,
    mechanics,
    section_4_zones_structured: {
      chain_of_thought_scratchpad: 'GM-owned bridge.',
      section_4_zones: 'GM-owned bridge notes.',
      section_6_timeline: 'Round 1-4.',
      axes: [],
      suggestions: [],
    },
    section_5_actors_structured: {
      chain_of_thought_scratchpad: 'One limited defense on Anchor; Marauder susceptible.',
      actors,
      section_5_actors: 'Iron Warden and Bridge Marauder.',
      mission_stat_block: 'Drop the draw-lever or neutralize the Warden.',
      initiative_tracker: 'Iron Warden (16), Bridge Marauder (13)',
    },
    ...overrides,
  };
}

describe('Batch 6 — Cross-surface defense policy alignment (F1)', () => {
  it('aligns prompts and combat contracts to deliberate limited defenses without automatic counter stacks', () => {
    expect(TACTICAL_PLAYBOOK).toMatch(/DEFENSE BUDGET|DELIBERATE, LIMITED DEFENSES/i);
    expect(TACTICAL_PLAYBOOK).toMatch(/observable cue/i);
    expect(TACTICAL_PLAYBOOK).toMatch(/unavailable/i);
    expect(TACTICAL_PLAYBOOK).not.toMatch(/MUST trigger a Phase Shift|Auto-clears ALL conditions/i);

    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).toMatch(/DELIBERATE, LIMITED DEFENSES/i);
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).toMatch(/preserve spent enemy resources/i);
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).not.toMatch(/Auto-clears ALL conditions/i);

    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).toMatch(/LIMITED DEFENSES/i);
    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).toMatch(/cost_or_limitation/i);
    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).toMatch(/persisting_progress/i);

    expect(SYSTEM_PROMPTS.BOT_5_AUDITOR).toMatch(/exactly 24 items/i);
    expect(SYSTEM_PROMPTS.BOT_5_AUDITOR).toMatch(/defense_audit/i);
    expect(SYSTEM_PROMPTS.BOT_5_AUDITOR).toMatch(/limited defenses/i);

    expect(SYSTEM_PROMPTS.BOT_8_PUBLISHER).toMatch(/resilience-protocol/);
    expect(SYSTEM_PROMPTS.BOT_8_PUBLISHER).toMatch(/Unavailable When/i);
    expect(SYSTEM_PROMPTS.BOT_8_PUBLISHER).toMatch(/Progress That Persists/i);

    expect(COMBAT_FLOW_PROMPT).toMatch(/explicit cost and unavailability window/i);
    expect(COMBAT_FLOW_PROMPT).toMatch(/Never undo established effects, completed objectives, or spent resources/i);
    expect(EVENT_RULES.join(' ')).toMatch(/Neither phase shifts nor defenses undo resolved effects, completed objectives, or spent resources/i);
  });

  it('defines all STABILITY_TRAITS as deliberate limited defenses with explicit contracts', () => {
    for (const [key, trait] of Object.entries(STABILITY_TRAITS)) {
      expect(trait.scope, `${key} should not be permanent blanket immunity`).not.toBe('blanket_immunity');
      expect(trait.cue.length, `${key} cue`).toBeGreaterThan(10);
      expect(trait.cost_or_limitation.length, `${key} cost`).toBeGreaterThan(10);
      expect(trait.unavailable_when.length, `${key} unavailable_when`).toBeGreaterThan(10);
      expect(trait.persisting_progress.length, `${key} persisting_progress`).toBeGreaterThan(10);
      expect(trait.description).not.toMatch(/\bimmune to any effect that would move it\b/i);
    }
  });
});

describe('Batch 6 — MathEngine defense budget and guidance', () => {
  it('calculates bounded defense budgets across resilience tiers and emits non-stacking summary wording', () => {
    const noneBudget = calculateDefenseBudget({ resilience_requirement: false, resilience_factor: 0, stability_requirement: false });
    expect(noneBudget.resilienceTier).toBe('None');
    expect(noneBudget.maxDefensesPerAnchor).toBe(1);
    expect(noneBudget.stabilityAdvisory).toBeNull();

    const medBudget = calculateDefenseBudget({ resilience_requirement: true, resilience_factor: 0.5, stability_requirement: true });
    expect(medBudget.resilienceTier).toBe('Medium');
    expect(medBudget.maxDefensesPerAnchor).toBe(1);
    expect(medBudget.stabilityAdvisory).toMatch(/at most one limited/i);

    const highBudget = calculateDefenseBudget({ resilience_requirement: true, resilience_factor: 0.8, stability_requirement: false });
    expect(highBudget.resilienceTier).toBe('High');
    expect(highBudget.maxDefensesPerAnchor).toBe(2);

    const mythicBudget = calculateDefenseBudget({ resilience_requirement: true, resilience_factor: 1.0, stability_requirement: false });
    expect(mythicBudget.resilienceTier).toBe('Mythic');
    expect(mythicBudget.maxDefensesPerAnchor).toBe(2);

    const mcdWithCliff = makeMcd({
      terrain_policy: undefined,
      party: {
        ...mechanicalBaseline().mcd.party,
        avg_level: 7,
        tier: 2,
      },
      premise: {
        ...mechanicalBaseline().mcd.premise,
        setting: 'Sheer cliffside ridge',
        encounter_structure: 'Boss',
        is_boss_fight: true,
        party_archetype: 'Control-Heavy Mages',
        target_rounds: 4,
        toy_list: ['50 ft cliff drop with unstable ledge'],
      },
    });
    const highControlPpp = makePpp({
      power_profile: {
        ...mechanicalBaseline().ppp.power_profile,
        tier_classification: 'S',
        primary_threat_vector: 'Hard Control & Shutdown (Hold Monster / Hypnotic Pattern)',
        known_exploits: ['Stun Lock', 'Push off cliff'],
      },
    });
    const targets = MathEngine.generateTargets(mcdWithCliff, highControlPpp.power_profile);
    expect(targets.defense_budget?.resilienceTier).toBe('High');
    expect(targets.defense_budget?.maxDefensesPerAnchor).toBe(2);
    expect(targets.defense_budget?.stabilityAdvisory).toBeTruthy();
    expect(targets.message).toContain('STABILITY REQ');
    expect(targets.message).not.toMatch(/Mastery-proof Anchor/i);
    expect(targets.message).toContain('RESILIENCE: High');
  });
});

describe('Batch 6 — Balance and Mechanist defense validation', () => {
  it('accepts deliberate limited defenses including upgraded Anchored Stance and Unstoppable Momentum prose', () => {
    const state = baseState();
    const anchor = baseActor({
      traits: [
        `${STABILITY_TRAITS.ANCHORED.name}: ${STABILITY_TRAITS.ANCHORED.description}`,
      ],
      defenses: [
        limitedDefense({
          name: STABILITY_TRAITS.ANCHORED.name,
          cue: STABILITY_TRAITS.ANCHORED.cue,
          cost_or_limitation: STABILITY_TRAITS.ANCHORED.cost_or_limitation,
          unavailable_when: STABILITY_TRAITS.ANCHORED.unavailable_when,
          persisting_progress: STABILITY_TRAITS.ANCHORED.persisting_progress,
          negated_tactics: ['Push', 'Topple'],
        }),
      ],
    });
    const charger = baseActor({
      name: 'Siege Charger',
      type: 'Brute',
      traits: [
        `${STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.name}: ${STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.description}`,
      ],
      defenses: [
        limitedDefense({
          name: STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.name,
          category: 'control_resistance',
          cue: STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.cue,
          cost_or_limitation: STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.cost_or_limitation,
          unavailable_when: STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.unavailable_when,
          persisting_progress: STABILITY_TRAITS.UNSTOPPABLE_MOMENTUM.persisting_progress,
          negated_tactics: ['Slow'],
        }),
      ],
    });

    expect(() => validateBalanceDefenses(state.mechanics!.mechanics, state.math_engine_targets)).not.toThrow();
    expect(() => validateActorDefenses([anchor, charger], state.math_engine_targets, state)).not.toThrow();
  });

  it('rejects over-budget defenses, duplicate categories, vague limitations, and overlapping prose stacks', () => {
    const state = baseState();
    // Medium resilience budget = max 1 defense on Anchor
    const overBudgetAnchor = baseActor({
      defenses: [
        limitedDefense({ name: 'Reactive Recovery', category: 'displacement_resistance' }),
        limitedDefense({ name: 'Iron Will', category: 'control_resistance', negated_tactics: ['Control'] }),
      ],
    });
    expect(() => validateActorDefenses([overBudgetAnchor], state.math_engine_targets)).toThrow(/exceeding the deliberate limit of 1/i);

    const highTargets = {
      ...state.math_engine_targets!,
      resilience_requirement: true,
      resilience_factor: 0.8,
      defense_budget: calculateDefenseBudget({ resilience_requirement: true, resilience_factor: 0.8 }),
    };
    const duplicateCatAnchor = baseActor({
      defenses: [
        limitedDefense({ name: 'Reactive Recovery', category: 'displacement_resistance' }),
        limitedDefense({ name: 'Braced Footing', category: 'displacement_resistance' }),
      ],
    });
    expect(() => validateActorDefenses([duplicateCatAnchor], highTargets)).toThrow(/stacks multiple defenses in category/i);

    const vagueDefenseAnchor = baseActor({
      defenses: [
        limitedDefense({ cost_or_limitation: 'Free', unavailable_when: 'Never' }),
      ],
    });
    expect(() => validateActorDefenses([vagueDefenseAnchor], highTargets)).toThrow(/unavailable_when.*must state/i);

    const stackedProseAnchor = baseActor({
      defenses: [],
      traits: [
        'Anchored: Immune to forced movement and cannot be pushed.',
        'Flicker-Step (Reaction): Teleports 20 ft when hit.',
      ],
    });
    expect(() => validateActorDefenses([stackedProseAnchor], highTargets)).toThrow(/stacks blanket forced-movement immunity with reactive displacement mobility/i);

    const cleanseAndImmunityAnchor = baseActor({
      defenses: [],
      traits: [
        'Phase Shift: Automatically sheds all conditions and becomes immune to the last condition that affected it for 1 round.',
      ],
    });
    expect(() => validateActorDefenses([cleanseAndImmunityAnchor], highTargets)).toThrow(/automatic condition clearing with a Phase Shift 1-round immunity window/i);
  });

  it('rejects phase triggers or narrative cues that reset spent resources, completed objectives, or resolved consequences', () => {
    const state = baseState();
    const badMechanics: MechanicsDoc = {
      ...state.mechanics!,
      mechanics: {
        ...state.mechanics!.mechanics,
        phase_triggers: [
          {
            phase_name: 'Bad Reset',
            hp_threshold: 50,
            trigger: 'Bloodied',
            effect: 'Condition_Clear',
            budget_shift: 1.0,
            new_mechanic: 'Phase shift restores spent reactions and resets completed objectives.',
            sensory_ledger: { visual: 'Flash', auditory: 'Boom', mechanical: 'Resets spent reactions' },
            narrative_beat: 'The boss resets completed objectives.',
          },
        ],
      },
    };
    expect(() => validateBalanceDefenses(badMechanics.mechanics, state.math_engine_targets)).toThrow(/reset lasting player progress/i);

    const resettingActor = baseActor({
      phases: [
        ZodActorPhaseSchema.parse({
          phase_id: 'phase_2',
          trigger: { type: 'HP_THRESHOLD', value: 0.5 },
          hp_pool_behavior: 'CONTINUOUS',
          state_overrides: { new_actions: ['Overcharge: Refills all spent legendary defenses.'] },
          narrative_beat: 'The boss clears resolved consequences from round 1.',
          counter_play: { trigger: 'Break crystal', effect: 'Stops overcharge' },
          environment_shift: null,
        }),
      ],
    });
    expect(() => validateActorDefenses([resettingActor], state.math_engine_targets)).toThrow(/reset lasting player progress/i);
  });
});

describe('Acceptance Case A02 — Control & Forced-Movement Mastery Battlefield', () => {
  it('verifies advertised Push/Topple masteries match real targets across audit, briefing, and exports', () => {
    const state = baseState();
    const checks = auditMasteryConsistency(state);
    const pushCheck = checks.find(c => c.mastery === 'Push');
    const toppleCheck = checks.find(c => c.mastery === 'Topple');

    expect(pushCheck?.status).toBe('viable');
    expect(pushCheck?.susceptible_targets).toContain('Bridge Marauder');
    expect(pushCheck?.limited_defense_targets.map(d => d.actor)).toContain('Iron Warden');
    expect(toppleCheck?.status).toBe('viable');

    const defenseAudit = buildDefenseAudit(state);
    expect(defenseAudit.violations).toEqual([]);
    expect(defenseAudit.actor_defenses.find(a => a.actor === 'Iron Warden')?.contract_completeness).toBe('complete');

    const briefing = TacticalBriefingService.generate(state);
    expect(briefing.lethality_warnings.some(w => /Mastery\/Defense Conflict/i.test(w))).toBe(false);

    const vtt = buildVttMarkdown({
      ...state,
      auditor_report: {
        chain_of_thought_scratchpad: 'Clean audit.',
        section_2_gm_summary: 'Summary',
        section_10_design_notes: 'Notes',
        final_compiled_markdown: 'Compiled',
        validation_passed: true,
        validation_report: {
          nova_proof_status: 'Pass' as const,
          checklist: '24/24 passed',
          conflict_notes: 'None',
          ally_weight_audit: 'Pass',
          lethality_ratio_check: 'Pass',
          narrative_consistency: 'Pass',
          critical_math_errors: [],
          simulation_warnings: [],
          defense_audit: defenseAudit,
        },
      },
    });
    expect(vtt).toContain('Defense policy:');
    expect(vtt).toContain('Reactive Recovery');
    expect(vtt).toContain('Unavailable:');
    expect(vtt).toContain('Persists:');

    const obsidian = buildObsidianMarkdown({
      ...state,
      auditor_report: {
        chain_of_thought_scratchpad: 'Clean audit.',
        section_2_gm_summary: 'Summary',
        section_10_design_notes: 'Notes',
        final_compiled_markdown: 'Compiled',
        validation_passed: true,
        validation_report: {
          nova_proof_status: 'Pass' as const,
          checklist: '24/24 passed',
          conflict_notes: 'None',
          ally_weight_audit: 'Pass',
          lethality_ratio_check: 'Pass',
          narrative_consistency: 'Pass',
          critical_math_errors: [],
          simulation_warnings: [],
          defense_audit: defenseAudit,
        },
      },
    });
    expect(obsidian).toContain('Limited Defenses & Unavailability Windows');
    expect(obsidian).toContain('Mastery Opportunity Check');
    expect(obsidian).toContain('Reactive Recovery');
    expect(renderDefenseSummaryMarkdown(state.section_5_actors_structured!.actors, defenseAudit)).toContain('Push');
  });

  it('catches mastery contradiction when every actor is blanket-immune to advertised Push and Topple', () => {
    const immuneBoss = baseActor({
      traits: [
        'Iron Anchor: Immune to forced movement and cannot be pushed.',
        'Hover: Cannot be knocked prone.',
      ],
      defenses: [
        limitedDefense({
          name: 'Iron Anchor',
          scope: 'blanket_immunity',
          negated_tactics: ['Push', 'Topple'],
        }),
      ],
    });
    const immuneAdd = baseActor({
      name: 'Stone Construct',
      type: 'Brute',
      traits: ['Immovable Frame: Immune to forced movement and prone.'],
      defenses: [],
    });

    const contradictedState = baseState({
      section_5_actors_structured: {
        chain_of_thought_scratchpad: 'Everyone immune.',
        actors: [immuneBoss, immuneAdd],
        section_5_actors: 'Iron Warden and Stone Construct.',
        mission_stat_block: 'Survive.',
        initiative_tracker: 'Iron Warden (16), Stone Construct (10)',
      },
    });

    const checks = auditMasteryConsistency(contradictedState);
    expect(checks.find(c => c.mastery === 'Push')?.status).toBe('negated');
    expect(checks.find(c => c.mastery === 'Topple')?.status).toBe('negated');

    const audit = buildDefenseAudit(contradictedState);
    expect(audit.violations.some(v => /Push/i.test(v))).toBe(true);
    expect(audit.violations.some(v => /Topple/i.test(v))).toBe(true);

    const hookWarnings = SimulationHooks.validateMasteryAgainstDefenses(contradictedState);
    expect(hookWarnings.some(w => w.severity === 'critical' && /Push/i.test(w.message))).toBe(true);

    const briefing = TacticalBriefingService.generate(contradictedState);
    expect(briefing.lethality_warnings.some(w => /\[Mastery\/Defense Conflict\]/i.test(w))).toBe(true);

    expect(() =>
      validateActorDefenses([immuneBoss, immuneAdd], contradictedState.math_engine_targets, contradictedState),
    ).toThrow(/Mastery contradiction/i);
  });
});

describe('Acceptance Case A03 — Defended Boss: Expenditure, Persistence & CombatPlanV2', () => {
  it('preserves spent resources, completed objectives, resolved consequences, and defenses across CONTINUOUS and RESET phases', () => {
    const boss = baseActor({
      spent_resources: ['Reactive Recovery (Round 1 Reaction)', 'Ward Anchor Charge 1/1'],
      completed_objectives: ['Draw-lever chain severed'],
      resolved_consequences: ['Bridge parapet cracked (-10 ft safe lane)'],
    });

    const continuousPhase = ZodActorPhaseSchema.parse({
      phase_id: 'bloodied_stance',
      trigger: { type: 'HP_THRESHOLD', value: 0.5 },
      hp_pool_behavior: 'CONTINUOUS',
      state_overrides: { new_actions: ['Desperate Cleave: Wide arc melee attack.'] },
      narrative_beat: 'The Warden drops its damaged shield and grips the halberd two-handed.',
      counter_play: { trigger: 'Exploit open guard after reaction is spent', effect: 'Landing Topple holds through the turn.' },
      environment_shift: null,
    });

    const resetPhase = ZodActorPhaseSchema.parse({
      phase_id: 'mythic_awakening',
      trigger: { type: 'HP_THRESHOLD', value: 0.01 },
      hp_pool_behavior: 'RESET',
      state_overrides: { new_actions: ['Ember Surge: 15 ft cone fire burst.'] },
      narrative_beat: 'Core ignites into a second form, but previously broken chains and spent Round 1 reactions stay spent.',
      counter_play: { trigger: 'Force movement into the opened gap', effect: 'Disrupts Ember Surge positioning.' },
      environment_shift: null,
    });

    const r1 = SimulationEngine.executePhaseTransition(boss, continuousPhase, 1);
    expect(r1.persistedState.spent_resources).toEqual(boss.spent_resources);
    expect(r1.persistedState.completed_objectives).toEqual(boss.completed_objectives);
    expect(r1.persistedState.resolved_consequences).toEqual(boss.resolved_consequences);
    expect(r1.updatedActor.spent_resources).toEqual(boss.spent_resources);
    expect(r1.updatedActor.completed_objectives).toEqual(boss.completed_objectives);
    expect(r1.updatedActor.resolved_consequences).toEqual(boss.resolved_consequences);
    expect(r1.updatedActor.defenses).toHaveLength(1);
    expect(r1.warnings.filter(w => /reset lasting player progress/i.test(w))).toEqual([]);

    // Defensive copy check
    r1.updatedActor.completed_objectives?.push('Mutated');
    expect(boss.completed_objectives).toEqual(['Draw-lever chain severed']);

    const r2 = SimulationEngine.executePhaseTransition(boss, resetPhase, 2);
    expect(r2.updatedActor.temp_hp).toBe(0);
    expect(r2.persistedState.spent_resources).toEqual(boss.spent_resources);
    expect(r2.persistedState.completed_objectives).toEqual(boss.completed_objectives);
    expect(r2.persistedState.resolved_consequences).toEqual(boss.resolved_consequences);

    const resettingPhase = ZodActorPhaseSchema.parse({
      ...continuousPhase,
      narrative_beat: 'Phase shift restores spent reactions and resets completed objectives.',
    });
    const rBad = SimulationEngine.executePhaseTransition(boss, resettingPhase, 2);
    expect(rBad.warnings.some(w => /reset lasting player progress/i.test(w))).toBe(true);
  });

  it('executes a defended-boss CombatPlanV2 where defense spends 1/round reaction, follow-up progress lands, and phase change preserves resolved consequences', () => {
    const base = flowState();
    const plan: CombatPlanV2 = {
      version: 2,
      opening: 'Iron Warden braces on the central span.',
      enemy_objective: 'Hold the crossing and protect the anchor ward.',
      starting_positions: 'Captain near the anchor ward; heroes on the western span.',
      objectives: [{ id: 'ward', name: 'Anchor Ward', mechanics: 'AC 12, HP 15. Shattering persists past Bloodied.' }],
      objective_counter: null,
      observations: [
        { id: 'first_control_attempt', description: 'Party forces a push/control save on the Boss' },
        { id: 'boss_bloodied', description: 'Boss reaches Bloodied phase threshold' },
        { id: 'boss_defeated', description: 'Boss neutralized' },
      ],
      events: [
        {
          id: 'shatter_ward',
          name: 'Shatter the Boss anchor ward after reaction is baited',
          slot: 1,
          when: observed('first_control_attempt'),
          initiation: {
            instruction: 'Observed once the Boss spends its limited reaction and leaves its ward unguarded.',
            window: { actor: 'Captain', at: 'on_turn', trigger: null },
            command: null,
            no_cost_reason: 'Fictional observation once reaction is spent.',
          },
          tell: 'The Boss spurs lock into the stone, leaving the ward exposed.',
          major_consequence: false,
          due: { window: { actor: 'Captain', at: 'on_turn', trigger: null }, after: 'same_window' },
          execution: {
            id: 'resolve_ward_shatter',
            actor: 'Captain',
            resource: 'action',
            amount: 1,
            window: { actor: 'Captain', at: 'on_turn', trigger: null },
            ability: 'Axe',
            source: { kind: 'actor', owner: 'Captain', rule: 'axe_chain' },
            when: observed('first_control_attempt'),
            priority: 1,
          },
          cancellations: [],
          intercept: 'Keep reaction available before the follow-up turn.',
          invalidation: 'cancel_pending',
          details: 'Shattering the ward resolves permanently; phase change does not undo it.',
        },
      ],
      rounds: [
        {
          round: 1,
          primary: {
            id: 'r1_defense_and_followup',
            applies_when: 'Party attempts control or forced movement',
            goal: 'Spend limited reaction on first shove; follow-up progress lands',
            directive: 'Trigger Reactive Recovery once; once spent, accept follow-up progress.',
            when: observed('first_control_attempt'),
            initiates: ['shatter_ward'],
            commands: [
              {
                id: 'boss_reactive_guard',
                actor: 'Captain',
                resource: 'reaction',
                amount: 1,
                window: { actor: 'Captain', at: 'reaction_trigger', trigger: 'first_control_attempt' },
                ability: 'Prepare Cut',
                source: { kind: 'actor', owner: 'Captain', rule: 'prepare_cut' },
                when: observed('first_control_attempt'),
                priority: 1,
              },
            ],
            fallback_commands: [
              {
                id: 'r1_fallback',
                actor: 'Captain',
                resource: 'action',
                amount: 1,
                window: { actor: 'Captain', at: 'on_turn', trigger: null },
                ability: 'Dodge',
                source: null,
                when: observed('first_control_attempt'),
                priority: 90,
              },
            ],
            terrain: ['Gate'],
            objectives: ['ward'],
            transitions: [
              { condition: 'Boss neutralized', target: 'defeated' },
              { condition: 'Boss bloodied', target: 'r2_bloodied_stance' },
            ],
            details: 'Reaction defense is strictly 1/round and never resets mid-round.',
          },
          overrides: [],
        },
        {
          round: 2,
          primary: {
            id: 'r2_bloodied_stance',
            applies_when: 'Boss has reached Bloodied threshold',
            goal: 'Escalate attack tempo without erasing resolved round 1 consequences',
            directive: 'Press forward in Bloodied stance; shattered ward stays resolved.',
            when: observed('boss_bloodied'),
            initiates: [],
            commands: [
              {
                id: 'r2_boss_pressure',
                actor: 'Captain',
                resource: 'action',
                amount: 1,
                window: { actor: 'Captain', at: 'on_turn', trigger: null },
                ability: 'Axe',
                source: { kind: 'actor', owner: 'Captain', rule: 'axe_chain' },
                when: observed('boss_bloodied'),
                priority: 1,
              },
            ],
            fallback_commands: [
              {
                id: 'r2_fallback',
                actor: 'Captain',
                resource: 'action',
                amount: 1,
                window: { actor: 'Captain', at: 'on_turn', trigger: null },
                ability: 'Dodge',
                source: null,
                when: observed('boss_bloodied'),
                priority: 90,
              },
            ],
            terrain: ['Gate'],
            objectives: ['ward'],
            transitions: [{ condition: 'Boss neutralized', target: 'defeated' }],
            details: 'Resolved consequences persist across Bloodied phase shift.',
          },
          overrides: [],
        },
      ],
      terminals: [
        { id: 'defeated', condition: 'Boss neutralized', when: observed('boss_defeated'), outcome: 'Combat ends with Boss neutralized.' },
      ],
      continuing_combat: 'Spent reactions stay spent for the round; resolved ward shatter persists through phase transitions.',
      continuing_commands: [
        {
          id: 'overflow_pressure',
          actor: 'Captain',
          resource: 'action',
          amount: 1,
          window: { actor: 'Captain', at: 'on_turn', trigger: null },
          ability: 'Dodge',
          source: null,
          when: observed('boss_bloodied'),
          priority: 50,
        },
      ],
      bindings: base.combat_plan.bindings,
    };

    const mem0 = emptyMemory();
    // 1. First control attempt triggers limited reaction defense (spends Captain:reaction 1 -> 0)
    const step1 = advance(plan, mem0, {
      round: 1,
      window: { actor: 'Captain', at: 'reaction_trigger', trigger: 'first_control_attempt' },
      occurrence: 1,
      facts: { first_control_attempt: true, boss_bloodied: false, boss_defeated: false },
      unavailable: [],
      remaining: { 'Captain:reaction': 1, 'Captain:action': 1 },
      committed: [],
      initiate: [],
      results: {},
    });
    expect(step1.selected).toEqual(['boss_reactive_guard']);
    expect(step1.remaining['Captain:reaction']).toBe(0);

    // 2. Follow-up trigger in same round: reaction is 0, so limited defense is unavailable!
    const step1Followup = advance(plan, step1.memory, {
      round: 1,
      window: { actor: 'Captain', at: 'reaction_trigger', trigger: 'first_control_attempt' },
      occurrence: 2,
      facts: { first_control_attempt: true, boss_bloodied: false, boss_defeated: false },
      unavailable: [],
      remaining: step1.remaining,
      committed: [],
      initiate: [],
      results: {},
    });
    expect(step1Followup.selected).toEqual([]);

    // 3. Follow-up progress resolves the ward-shatter event in Round 1
    const step2 = advance(plan, step1Followup.memory, {
      round: 1,
      window: { actor: 'Captain', at: 'on_turn', trigger: null },
      occurrence: 1,
      facts: { first_control_attempt: true, boss_bloodied: false, boss_defeated: false },
      unavailable: [],
      remaining: { 'Captain:reaction': 0, 'Captain:action': 1 },
      committed: [],
      initiate: ['shatter_ward'],
      results: { shatter_ward: 'success' },
    });
    expect(step2.memory.events.shatter_ward?.status).toBe('resolved');
    expect(step2.memory.effects.length).toBe(1);

    // 4. Round 2 Bloodied phase shift: resolved event and its effect persist unchanged
    const step3 = advance(plan, step2.memory, {
      round: 2,
      window: { actor: 'Captain', at: 'on_turn', trigger: null },
      occurrence: 1,
      facts: { first_control_attempt: true, boss_bloodied: true, boss_defeated: false },
      unavailable: [],
      remaining: { 'Captain:reaction': 1, 'Captain:action': 1 },
      committed: [],
      initiate: [],
      results: {},
    });
    expect(step3.selected).toEqual(['r2_boss_pressure']);
    expect(step3.memory.events.shatter_ward?.status).toBe('resolved');
    expect(step3.memory.effects).toEqual(step2.memory.effects);
  });
});

describe('Batch 6 — Checkpoint invalidation & legacy compatibility', () => {
  it('invalidates unfinished pre-Batch-6 balance/mechanist outputs while accepting Batch-6-valid state', () => {
    const state = baseState();
    expect(validOutput(state, 'BOT_4_BALANCE')).toBe(true);
    expect(validOutput(state, 'BOT_3_MECHANIST')).toBe(true);

    // Pre-Batch-6 balance state missing defense_budget is rejected for unfinished resume
    const legacyBalanceState: FullPipelineState = {
      ...state,
      math_engine_targets: {
        ...state.math_engine_targets!,
        defense_budget: undefined,
      },
    };
    expect(validOutput(legacyBalanceState, 'BOT_4_BALANCE')).toBe(false);

    // Pre-Batch-6 mechanist state with stacked automatic counter layers is rejected for unfinished resume
    const stackedMechanistState: FullPipelineState = {
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [
          baseActor({
            defenses: [],
            traits: [
              'Anchored: Immune to forced movement and cannot be pushed.',
              'Flicker-Step (Reaction): Teleports 20 ft when hit.',
            ],
          }),
        ],
      },
    };
    expect(validOutput(stackedMechanistState, 'BOT_3_MECHANIST')).toBe(false);

    // Fingerprints are deterministic for Batch 6 steps
    const balanceIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'BOT_4_BALANCE');
    const mechIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'BOT_3_MECHANIST');
    const auditIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'BOT_5_AUDITOR');
    expect(inputFingerprint(state, balanceIdx)).toHaveLength(64);
    expect(inputFingerprint(state, mechIdx)).toHaveLength(64);
    expect(inputFingerprint(state, auditIdx)).toHaveLength(64);
  });
});
describe('Batch 6 -- Hardening regressions (independent review findings)', () => {
  it('enforces defenseAudit.violations deterministically in buildDefenseAudit and AuditorHandler', async () => {
    const state = baseState();
    const incompleteActor = baseActor({
      defenses: [limitedDefense({ unavailable_when: 'Never', cost_or_limitation: 'Free' })],
      phases: [
        ZodActorPhaseSchema.parse({
          phase_id: 'reset_phase',
          trigger: { type: 'HP_THRESHOLD', value: 0.5 },
          hp_pool_behavior: 'CONTINUOUS',
          state_overrides: {
            added_traits: ['Custom'],
            new_actions: ['Phase Reset: Restores spent reactions and clears completed objectives.'],
          },
          narrative_beat: 'Shifts stance.',
          counter_play: { trigger: 'Break focus', effect: 'Interrupts shift' },
          environment_shift: null,
        }),
      ],
    });
    const badState: FullPipelineState = {
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [incompleteActor],
      },
    };

    const audit = buildDefenseAudit(badState);
    expect(audit.violations.length).toBeGreaterThan(0);
    expect(audit.violations.some(v => /incomplete cost or unavailability/i.test(v))).toBe(true);
    expect(audit.violations.some(v => /reset lasting player progress/i.test(v))).toBe(true);

    // Even if the LLM Auditor mistakenly returns validation_passed: true, AuditorHandler forces false
    const fakeAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: JSON.stringify({
            chain_of_thought_scratchpad: 'Model mistakenly passed.',
            section_2_gm_summary: 'Summary',
            section_10_design_notes: 'Notes',
            final_compiled_markdown: 'Compiled',
            validation_passed: true,
            validation_report: {
              nova_proof_status: 'Pass',
              checklist: '24/24',
              conflict_notes: '',
              ally_weight_audit: 'Pass',
              lethality_ratio_check: 'Pass',
              narrative_consistency: 'Pass',
              critical_math_errors: [],
              simulation_warnings: [],
            },
          }),
        }),
      },
    };
    const handler = new AuditorHandler(fakeAi);
    const audited = await handler.execute(badState, {} as any);
    expect(audited.auditor_report?.validation_passed).toBe(false);
    expect(audited.auditor_report?.validation_report.critical_math_errors.length).toBeGreaterThan(0);
    expect(audited.auditor_report?.validation_report.conflict_notes).toMatch(/DEFENSE_POLICY_VIOLATION/);
  });

  it('rejects repeated Condition_Clear on High/Mythic resilience, Condition_Clear + immunity, and sensory_ledger resets', () => {
    const state = baseState();
    const highTargets = {
      ...state.math_engine_targets!,
      resilience_requirement: true,
      resilience_factor: 0.9,
      defense_budget: calculateDefenseBudget({ resilience_requirement: true, resilience_factor: 0.9 }),
    };

    expect(() =>
      validateBalanceDefenses(
        {
          phase_triggers: [
            { phase_name: 'P1', effect: 'Condition_Clear', new_mechanic: 'M1', narrative_beat: 'N1' },
            { phase_name: 'P2', effect: 'Condition_Clear', new_mechanic: 'M2', narrative_beat: 'N2' },
          ],
        },
        highTargets
      )
    ).toThrow(/2 Condition_Clear phases/i);

    expect(() =>
      validateBalanceDefenses(
        {
          phase_triggers: [
            { phase_name: 'P1', effect: 'Condition_Clear', new_mechanic: 'Becomes immune to the last condition for 1 round.', narrative_beat: 'N1' },
          ],
        },
        highTargets
      )
    ).toThrow(/stacks automatic condition clearing with automatic condition immunity/i);

    expect(() =>
      validateBalanceDefenses(
        {
          phase_triggers: [
            {
              phase_name: 'P1',
              effect: 'Stance_Shift',
              new_mechanic: 'Shifts weapon.',
              narrative_beat: 'Roars.',
              sensory_ledger: { mechanical: 'Refills all spent legendary defenses.' },
            },
          ],
        },
        highTargets
      )
    ).toThrow(/reset lasting player progress/i);
  });

  it('prevents blanket immunity shadowing, scopes Anchored/Momentum per trait, and avoids false positives on undead immunities', () => {
    const state = baseState();
    // 1. Anchored alongside unrelated Bonus Action / Flicker-Step (Reaction) is STILL caught as blanket + reactive stack
    const anchoredWithBonus = baseActor({
      defenses: [limitedDefense()],
      traits: [
        'Anchored: Cannot move or be moved.',
        'Flicker-Step (Reaction): Teleports 20 ft when hit.',
      ],
      actions: ['Bonus Action: Bite +7 to hit.'],
    });
    expect(() => validateActorDefenses([anchoredWithBonus], state.math_engine_targets)).toThrow(/stacks blanket forced-movement immunity with reactive displacement mobility/i);

    // 2. Single undeclared Phase Shift immunity window or undeclared prose defense with defenses: [] is rejected
    const undeclaredPhaseImmunity = baseActor({
      defenses: [],
      traits: ['Phase Shift: Immune to the last condition that affected it for 1 round.'],
    });
    expect(() => validateActorDefenses([undeclaredPhaseImmunity], state.math_engine_targets)).toThrow(/prohibited Phase Shift 1-round immunity window/i);

    // 3. Blanket immunity is never shadowed by a declared limited defense on the same tactic, and Fly (Hover) is caught
    const shadowedHoverBoss = baseActor({
      traits: ['Fly 40 ft (Hover)'],
      defenses: [limitedDefense({ negated_tactics: ['Topple'] })],
    });
    const proneImmuneAdd = baseActor({
      name: 'Slime Hulk',
      type: 'Brute',
      traits: ['Amorphous: Immune to grappled or being knocked prone.'],
      defenses: [],
    });
    const toppleChecks = auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Topple knocks enemies prone.'] },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [shadowedHoverBoss, proneImmuneAdd],
      },
    });
    expect(toppleChecks.find(c => c.mastery === 'Topple')?.status).toBe('negated');

    // 4. Undead immune to Frightened/Charmed does NOT falsely negate advertised Grappled or Restrained
    const undead = baseActor({
      name: 'Tomb Knight',
      type: 'Anchor',
      traits: ['Undead Fortitude: Immune to Frightened and Charmed.'],
      defenses: [],
    });
    const grappleChecks = auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Grappled and Restrained hold foes in place.'] },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [undead],
      },
    });
    expect(grappleChecks.find(c => c.mastery === 'Grappled')?.status).toBe('viable');
    expect(grappleChecks.find(c => c.mastery === 'Restrained')?.status).toBe('viable');
    expect(() =>
      validateActorDefenses([undead], state.math_engine_targets, {
        ...state,
        mechanics: {
          ...state.mechanics!,
          mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Grappled and Restrained hold foes in place.'] },
        },
      })
    ).not.toThrow();

    // 5. SimulationEngine catches persistence reset inside added_traits (including unvalidated runtime overrides)
    const addedTraitPhase = {
      ...ZodActorPhaseSchema.parse({
        phase_id: 'added_trait_reset',
        trigger: { type: 'HP_THRESHOLD', value: 0.5 },
        hp_pool_behavior: 'CONTINUOUS',
        state_overrides: { added_traits: ['Custom'], new_actions: [] },
        narrative_beat: 'Time flickers.',
        counter_play: { trigger: 'Shatter hourglass', effect: 'Ends aura' },
        environment_shift: null,
      }),
      state_overrides: {
        added_traits: ['Temporal Undo: Resets completed objectives and restores spent reactions.' as any],
        removed_traits: [],
        new_actions: [],
      },
    };
    const simResult = SimulationEngine.executePhaseTransition(baseActor(), addedTraitPhase, 2);
    expect(simResult.warnings.some(w => /reset lasting player progress/i.test(w))).toBe(true);

    // 6. Leftover Hover vs Topple examples are removed from prompts
    expect(SYSTEM_PROMPTS.BOT_6_PROFILER).not.toMatch(/Hover vs Topple/i);
    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).not.toMatch(/Added Hover trait to counter/i);
  });

  it('ignores design_justification/narrative anchored prose and catches 3-item comma-separated Condition Immunities lists', () => {
    const state = baseState();

    // 1. Author rationale in design_justification and everyday "anchored" in behavior_script must NOT trigger false positives
    const compliantGuard = baseActor({
      name: 'Bridge Guard',
      type: 'Skirmisher',
      traits: ['Shield Wall: +1 AC while adjacent to an ally.'],
      actions: ['Spear Thrust: +6 to hit, 10 piercing damage.'],
      defenses: [],
      behavior_script: 'Remains anchored to the bridge choke point and guards the draw-lever.',
      design_justification: 'Replaced Anchored and avoided immune to forced movement or Condition_Clear so Push stays viable.',
    });
    expect(() => validateActorDefenses([compliantGuard], state.math_engine_targets, state)).not.toThrow();
    const guardChecks = auditMasteryConsistency({
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [compliantGuard],
      },
    });
    expect(guardChecks.find(c => c.mastery === 'Push')?.status).toBe('viable');
    expect(buildDefenseAudit({
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [compliantGuard],
      },
    }).violations).toEqual([]);

    // 2. 3+ item comma-separated immunity lists and Condition Immunities headers are caught accurately
    const commaImmune = baseActor({
      name: 'Iron Golem',
      type: 'Anchor',
      traits: ['Condition Immunities: Grappled, Prone, Restrained', 'Immune to grappled, forced movement, and stunned.'],
      defenses: [],
    });
    const listChecks = auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: {
          ...state.mechanics!.mechanics,
          mastery_interactions: ['Push, Topple, Restrained, and Stunned all apply here.'],
        },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [commaImmune],
      },
    });
    expect(listChecks.find(c => c.mastery === 'Push')?.status).toBe('negated');
    expect(listChecks.find(c => c.mastery === 'Topple')?.status).toBe('negated');
    expect(listChecks.find(c => c.mastery === 'Restrained')?.status).toBe('negated');
    expect(listChecks.find(c => c.mastery === 'Stunned')?.status).toBe('negated');

    // 3. Negative check: "Immune to fire, can be knocked prone." must NOT classify as immune to Topple
    const fireElemental = baseActor({
      name: 'Cinder Brute',
      type: 'Brute',
      traits: ['Flame Body: Immune to fire, can be knocked prone.'],
      defenses: [],
    });
    const negChecks = auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Topple knocks foes prone.'] },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [fireElemental],
      },
    });
    expect(negChecks.find(c => c.mastery === 'Topple')?.status).toBe('viable');

    // 4. Compact header without space after colon & buildDefenseAudit prose signal detection
    const compactAudit = buildDefenseAudit({
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [
          baseActor({
            name: 'Iron Sentinel',
            type: 'Anchor',
            traits: ['Condition Immunities:Grappled, Forced Movement, Prone'],
            defenses: [],
          }),
        ],
      },
    });
    expect(compactAudit.actor_defenses[0].prose_defense_signals).toContain('blanket_displacement_immunity');

    // 5. ReDoS guard: pathological whitespace before and/or completes in well under 50ms
    const adversarialText = 'immune to ' + Array(8).fill('a' + ' '.repeat(25) + 'and').join(' ') + ' fire';
    const adversarialActor = baseActor({
      name: 'Whitespace Stress',
      type: 'Brute',
      traits: [adversarialText],
      defenses: [],
    });
    const t0 = performance.now();
    auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Push, Topple, Slow, Sap, Vex, Stunned, Restrained, Grappled'] },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [adversarialActor],
      },
    });
    buildDefenseAudit({
      ...state,
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [adversarialActor],
      },
    });
    expect(performance.now() - t0).toBeLessThan(100);

    // 6. Parenthetical Hover (prone) in behavior_script matches cleanly with (?=\W|$)
    const hoverScriptActor = baseActor({
      name: 'Wisp',
      type: 'Skirmisher',
      traits: [],
      behavior_script: 'Uses Hover (cannot be knocked prone). Stays over the gorge.',
      defenses: [],
    });
    const hoverChecks = auditMasteryConsistency({
      ...state,
      mechanics: {
        ...state.mechanics!,
        mechanics: { ...state.mechanics!.mechanics, mastery_interactions: ['Topple knocks foes prone.'] },
      },
      section_5_actors_structured: {
        ...state.section_5_actors_structured!,
        actors: [hoverScriptActor],
      },
    });
    expect(hoverChecks.find(c => c.mastery === 'Topple')?.status).toBe('negated');
  });
});
