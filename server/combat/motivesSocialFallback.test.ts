import { describe, expect, it, vi } from 'vitest';
import { AuditorHandler } from '../services/handlers/auditorHandler.js';
import { BalanceHandler } from '../services/handlers/balanceHandler.js';
import { LeadMechanistHandler } from '../services/handlers/mechanistHandler.js';
import { CombatFlowHandler } from '../services/handlers/combatFlowHandler.js';
import { PublisherHandler } from '../services/handlers/publisherHandler.js';
import {
  buildMotiveSocialAudit,
  findAutomaticSurrenderViolations,
  findIllegalFallbackPatterns,
  renderMotiveSocialSummaryMarkdown,
  validateBalanceMotives,
  validateCartographerMotives,
  validateMechanistMotives,
  validatePlanMotivesAndFallbacks,
} from './motiveSocialPolicy.js';
import { COMBAT_FLOW_PROMPT } from './prompts.js';
import { SYSTEM_PROMPTS, TACTICAL_PLAYBOOK } from '../constants/prompts.js';
import { bindPreparedRules } from './flowValidation.js';
import { validateCombatPlan } from './validation.js';
import type { CombatPlanV2, FlowCommand, FlowNode, Guard, PreparedRule } from './contracts.js';
import { advance, emptyMemory, type Frame } from './testing/referenceModel.js';
import { inputFingerprint, resumeEncounter, validOutput } from './checkpoints.js';
import { PIPELINE_DEFINITION } from '../pipelineDefinition.js';
import { buildObsidianMarkdown, buildVttMarkdown } from '../utils/exportBuilders.js';
import { MathEngine } from '../services/mathEngine.js';
import { mechanicalBaseline } from '../services/handlers/mechanicalBaseline.fixture.js';
import {
  PipelineStep,
  ZodAxisSchema,
  ZodMcdSchema,
  ZodMechanicsSchema,
  ZodMechanistSchema,
  ZodPppSchema,
  type FullPipelineState,
  type GMSetup,
  type Job,
} from '../types.js';

const setup = {
  sessionName: 'Tollhouse parley', setting: 'Tollhouse', tone: 'Heroic', targetExperience: 'Heroic',
  partyArchetype: 'Balanced Group', difficulty: 'Hard', encounterStructure: 'Siege',
  objective: 'Secure the manifest', oneFightDay: false, pcs: [], allies: [], enemies: [],
  socialOut: true, targetRounds: 3, encounterCount: 1, entryCondition: 'fresh',
  targetOutcome: 'heavy_tax', letDiceFall: false, allowExtraMinions: false,
  combatStyle: 'Alternative Objective', failureConsequence: 'narrative_setback',
  inspirationVelocity: 'low', toyList: [], primaryMaterial: 'Stone', licensingMode: 'None',
  exportPriority: 'Standard',
} satisfies GMSetup;

const always = (): Guard => ({ facts: [], events: [] });
const observed = (fact: string, equals = true): Guard => ({ facts: [{ fact, equals }], events: [] });

function cmd(
  id: string,
  actor: string,
  ability: string,
  priority: number,
  resource: FlowCommand['resource'] = ability === 'Move' ? 'movement' : 'action',
  when: Guard = always(),
  source: FlowCommand['source'] = null
): FlowCommand {
  return {
    id,
    actor,
    ability,
    resource,
    amount: 1,
    priority,
    window: { actor, at: 'on_turn', trigger: null },
    when,
    source,
  };
}

function buildA04PreparedRules(): { warden: PreparedRule[]; arbalest: PreparedRule[] } {
  const warden: PreparedRule[] = [
    {
      id: 'prepare_alarm',
      name: 'Brace at signal bell',
      ability: 'Prepare Alarm',
      target: 'Tollhouse bell',
      prerequisites: ['Tollhouse Warden is available and adjacent to the intact signal bell'],
      resource: 'action',
      amount: 1,
      resolution: {
        kind: 'automatic',
        roll: null,
        attack_bonus: null,
        dc: null,
        ac: null,
        hp: null,
        damage: null,
        completion: 'on_success',
        success: 'Warden grabs the bell rope and shouts a warning; alarm attempt becomes pending.',
        failure: 'If prevented or unavailable, do not initiate or spend an action.',
      },
    },
    {
      id: 'ring_alarm',
      name: 'Sound tollhouse alarm',
      ability: 'Ring Alarm',
      target: 'Tollhouse bell',
      prerequisites: ['Tollhouse Warden is available and signal bell is intact'],
      resource: 'action',
      amount: 1,
      resolution: {
        kind: 'automatic',
        roll: null,
        attack_bonus: null,
        dc: null,
        ac: null,
        hp: null,
        damage: null,
        completion: 'on_success',
        success: 'The bell tolls across the ford, alerting the river patrol beyond the encounter.',
        failure: 'Alarm attempt cancels if Warden is unavailable or bell is sabotaged; no silent retry.',
      },
    },
    {
      id: 'warden_halberd',
      name: 'Halberd Press',
      ability: 'Halberd',
      target: 'Nearest threat contesting the manifest',
      prerequisites: ['Tollhouse Warden is available within 10 ft'],
      resource: 'action',
      amount: 1,
      resolution: {
        kind: 'attack',
        roll: 'Tollhouse Warden rolls 1d20 + 6 against target AC',
        attack_bonus: 6,
        dc: null,
        ac: null,
        hp: null,
        damage: '1d10+3',
        completion: 'on_success',
        success: 'Deal 1d10+3 slashing damage and hold the manifest line.',
        failure: 'Miss: no damage; Warden keeps existing position without extra actions.',
      },
    },
  ];
  const arbalest: PreparedRule[] = [
    {
      id: 'arbalest_shot',
      name: 'Heavy Crossbow Shot',
      ability: 'Heavy Crossbow',
      target: 'Exposed intruder',
      prerequisites: ['Perched Arbalest is available with line of sight'],
      resource: 'action',
      amount: 1,
      resolution: {
        kind: 'attack',
        roll: 'Perched Arbalest rolls 1d20 + 6 against target AC',
        attack_bonus: 6,
        dc: null,
        ac: null,
        hp: null,
        damage: '1d10+3',
        completion: 'on_success',
        success: 'Deal 1d10+3 piercing damage.',
        failure: 'Miss: bolt glances off stone; no extra shot.',
      },
    },
  ];
  return { warden, arbalest };
}

function buildA04State() {
  const base = mechanicalBaseline();
  const mcd = ZodMcdSchema.parse({
    ...base.mcd,
    premise: {
      ...base.mcd.premise,
      setting: 'Mist-shrouded river tollhouse with a moored escape skiff',
      encounter_structure: 'Skirmish',
      combat_style: 'Alternative Objective',
      is_boss_fight: false,
      target_rounds: 3,
      win_condition: 'Rescue the informant or secure the tax manifest via force, bypass, or negotiated concession.',
    },
    parameters: {
      ...base.mcd.parameters,
      pc_objective: 'Rescue the informant and secure the tax manifest',
      social_out_required: true,
      social_out_context:
        'The Tollhouse Warden values the tax manifest and safe extraction over dying for the guild. Rescuing the informant, seizing the manifest, sabotaging the bell, or blocking the escape skiff provides early leverage for a credible bargain.',
    },
    terrain_policy: {
      generateSuggestions: false,
      existingBattlefieldNotes: 'Stone tollhouse bridge, signal bell post, and river skiff mooring.',
    },
  });

  const ppp = ZodPppSchema.parse(base.ppp);
  const targets = MathEngine.generateTargets(mcd, ppp.power_profile);
  const mechanics = ZodMechanicsSchema.parse({
    chain_of_thought_scratchpad: 'A04 motive-anchored social leverage and legal fallback plan.',
    mechanics: {
      tier: 2,
      xp_budget_raw: 1800,
      encounter_multiplier: 1.5,
      xp_budget_adjusted: 2700,
      action_ratio_target: '2:1',
      max_ac: 16,
      max_attack_bonus: 7,
      max_save_dc: 15,
      anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max },
      minion_hp_range: { min: 20, max: 50 },
      total_roster_hp: targets.target_roster_hp,
      damage_per_round_target: targets.sustained_dpr,
      legendary_actions_required: 0,
      surrender_threshold: 0.25,
      mastery_zone_type: 'Objective',
      mastery_interactions: ['Push'],
      resource_drain_target: 0.25,
      mythic_encounter: false,
      estimated_lifespan_rounds: targets.benchmark_lifespan,
      nova_risk_flag: false,
      nova_dpr_estimated: targets.nova_dpr,
      max_single_action_damage: targets.max_safe_dpr,
      is_boss_archetype: false,
      is_fragile: false,
      exhaustion_risk: false,
      reliability_counters_required: false,
      resilience_factor: targets.resilience_factor,
      resilience_requirement: targets.resilience_requirement,
      lethality_curve: [0.6, 1.0, 1.1],
      pacing_estimate_minutes: 45,
      slog_risk_warning: false,
      action_budget: {
        target_effective_actions: targets.target_action_budget,
        reaction_budget: targets.reaction_budget,
        reaction_pressure: 'low',
        reactive_multi_act: false,
        legendary_actions: 0,
      },
      phase_triggers: [],
    },
    section_7:
      'Motive-anchored exit: HP loss (25% surrender_threshold) is only one optional morale signal. Multiple characters can establish early leverage (Athletics/Stealth/Attack to rescue the informant, seize the manifest, or block the escape skiff). Attempting negotiation costs 1 Action (Persuasion or Intimidation DC 14, or a credible bargain returning safe passage). On failure, the Warden rejects terms, closes that offer, and continues existing Halberd/Disengage tactics without extra actions. Combat ends only when truce terms are accepted or enemies concede.',
  });

  const { warden, arbalest } = buildA04PreparedRules();
  const wardenHp = Math.max(targets.target_anchor_hp_min, Math.floor(targets.target_roster_hp * 0.65));
  const arbalestHp = targets.target_roster_hp - wardenHp;
  const wardenDpr = Math.round(targets.sustained_dpr * 0.6);
  const arbalestDpr = Math.max(1, targets.sustained_dpr - wardenDpr);
  const nonReaction = Math.max(2, targets.target_action_budget - targets.reaction_budget);
  const wardenActions = Math.max(1, Math.ceil(nonReaction / 2));
  const arbalestActions = Math.max(1, nonReaction - wardenActions);

  const actors = ZodMechanistSchema.parse({
    chain_of_thought_scratchpad: 'A04 actors with clear motive, cooperation, and legal fallback.',
    actors: [
      {
        name: 'Tollhouse Warden',
        type: 'Anchor',
        hp: wardenHp,
        ac: 16,
        dpr: wardenDpr,
        size: 'Medium',
        speed: 30,
        initiative_bonus: 2,
        behavior_script:
          'Wants the tax manifest intact and safe extraction downriver; stops fighting if truce terms are accepted or if isolated with the escape skiff blocked and manifest/informant lost. Shields the Perched Arbalest at the tollgate; if bypassed or negotiation fails, falls back to existing Halberd or Disengage tactics using remaining resources only.',
        design_justification: 'Motive-driven tollhouse anchor with legal fallback tactics.',
        traits: ['Tollhouse Commander: Coordinates bridge cover with the Perched Arbalest.'],
        actions: [
          'Prepare Alarm (Action): Brace at the intact signal bell and shout a warning.',
          'Ring Alarm (Action): Toll the signal bell if still intact.',
          'Halberd: Melee attack +6, 1d10+3 slashing damage.',
          'Parry (Reaction): When hit by a melee attack, add +2 AC against that attack.',
        ],
        action_economy: [
          { kind: 'action', uses_per_round: wardenActions, ability_indices: [0, 1, 2], trigger: 'On its turn' },
          { kind: 'reaction', uses_per_round: targets.reaction_budget, ability_indices: [3], trigger: 'When hit by a melee attack' },
        ],
        prepared_rules: warden,
      },
      {
        name: 'Perched Arbalest',
        type: 'Artillery',
        hp: arbalestHp,
        ac: 14,
        dpr: arbalestDpr,
        size: 'Medium',
        speed: 30,
        initiative_bonus: 3,
        behavior_script:
          'Values survival and guild pay; relies on the Tollhouse Warden to guard the tollgate approach. If the Warden falls or the gate is bypassed, disengages toward the river skiff using existing Disengage/Heavy Crossbow actions, or concedes if escape is blocked and leverage is lost.',
        design_justification: 'Cooperative artillery that shifts to legal retreat/concession when guard pairing is disrupted.',
        traits: ['Elevated Vantage: Fires over the tollgate while the Warden holds the choke.'],
        actions: ['Heavy Crossbow: Ranged attack +6, 1d10+3 piercing damage.'],
        action_economy: [
          { kind: 'action', uses_per_round: arbalestActions, ability_indices: [0], trigger: 'On its turn' },
        ],
        prepared_rules: arbalest,
      },
    ],
    section_5_actors: 'Tollhouse Warden and Perched Arbalest.',
    mission_stat_block: 'Stat blocks.',
    initiative_tracker: 'Tracker.',
  });

  const makeNode = (id: string, round: number): FlowNode => ({
    id,
    applies_when: 'Tollhouse remains contested',
    when: always(),
    goal: 'Hold the tollgate and protect the manifest',
    directive: 'Warden holds the gate to screen the Arbalest; Arbalest targets exposed intruders.',
    commands: [
      cmd(`${id}_warden`, 'Tollhouse Warden', 'Halberd', 40, 'action', observed('warden_down', false), { kind: 'actor', owner: 'Tollhouse Warden', rule: 'warden_halberd' }),
      cmd(`${id}_arbalest`, 'Perched Arbalest', 'Heavy Crossbow', 40, 'action', always(), { kind: 'actor', owner: 'Perched Arbalest', rule: 'arbalest_shot' }),
    ],
    fallback_commands: [
      cmd(`${id}_warden_fb`, 'Tollhouse Warden', 'Dodge', 90, 'action', observed('warden_down', false)),
      cmd(`${id}_arbalest_fb`, 'Perched Arbalest', 'Dodge', 90, 'action'),
    ],
    initiates: [],
    terrain: [],
    objectives: ['leverage_path', 'parley_terms'],
    transitions: [
      { condition: 'Truce terms accepted', target: 'truce_exit' },
      { condition: 'Warden down, escape blocked, and leverage lost', target: 'concession_exit' },
      { condition: 'Still contested', target: round < 3 ? `round_${round + 1}` : 'continuing_combat' },
    ],
    details: 'Existing actor abilities and remaining resources only; leverage does not cause automatic surrender.',
  });

  const r1 = makeNode('round_1', 1);
  r1.initiates = ['sound_alarm'];

  const failedParleyR1: FlowNode = {
    ...makeNode('r1_failed_parley', 1),
    applies_when: 'Negotiation attempt fails',
    when: observed('negotiation_failed'),
    goal: 'Reject unfavorable terms and press existing defenses',
    directive: 'Warden refuses the offer and presses Halberd; Arbalest fires Heavy Crossbow. No extra actions or restored leverage.',
    commands: [
      cmd('failed_parley_warden', 'Tollhouse Warden', 'Halberd', 8, 'action', observed('warden_down', false), { kind: 'actor', owner: 'Tollhouse Warden', rule: 'warden_halberd' }),
      cmd('failed_parley_arbalest', 'Perched Arbalest', 'Heavy Crossbow', 8, 'action', always(), { kind: 'actor', owner: 'Perched Arbalest', rule: 'arbalest_shot' }),
    ],
    fallback_commands: [
      cmd('failed_parley_warden_fb', 'Tollhouse Warden', 'Disengage', 91, 'action', observed('warden_down', false)),
      cmd('failed_parley_arbalest_fb', 'Perched Arbalest', 'Disengage', 91, 'action'),
    ],
    details: 'Failed negotiation closes that specific bargain and hardens posture using existing actions only.',
  };

  const bypassR1: FlowNode = {
    ...makeNode('r1_bypass', 1),
    applies_when: 'Party bypasses the tollgate or disrupts the Warden-Arbalest pairing',
    when: observed('gate_bypassed'),
    goal: 'Pivot to existing extraction tactic without regaining lost advantages',
    directive: 'Abandon unstarted alarm; Warden disengages to guard the manifest, and Arbalest retreats toward the skiff if open.',
    commands: [
      cmd('bypass_warden_disengage', 'Tollhouse Warden', 'Disengage', 4, 'action', { facts: [{ fact: 'warden_down', equals: false }, { fact: 'escape_blocked', equals: false }], events: [] }),
      cmd('bypass_arbalest_retreat', 'Perched Arbalest', 'Disengage', 4, 'action', observed('escape_blocked', false)),
    ],
    fallback_commands: [
      cmd('bypass_warden_fb', 'Tollhouse Warden', 'Dodge', 92, 'action', observed('warden_down', false)),
      cmd('bypass_arbalest_fb', 'Perched Arbalest', 'Dodge', 92, 'action'),
    ],
    details: 'Unexpected bypass never accelerates the alarm past its tell or grants extra actions; enemies pivot with existing abilities or concede.',
  };

  const r2 = makeNode('round_2', 2);
  const r3 = makeNode('round_3', 3);

  const rawPlan: CombatPlanV2 = {
    version: 2,
    opening: 'The Tollhouse Warden guards the tollgate while the Perched Arbalest covers the bridge above the moored skiff.',
    enemy_objective:
      'Keep the tax manifest intact and extract safely by river. The Warden shields the Arbalest; if the gate is bypassed or the Warden falls, survivors pivot to existing Disengage/Crossbow tactics or concede if escape is blocked and leverage is lost.',
    starting_positions: 'GM places the Warden at the tollgate, Arbalest on high cover, informant near the lockbox, and skiff at the river mooring.',
    objectives: [
      {
        id: 'leverage_path',
        name: 'Establish early leverage (multi-character)',
        mechanics:
          'Any character may use Athletics, Stealth, Utilize, or attacks to free the informant, seize the tax manifest, sabotage the signal bell, or block the river skiff. Acquiring leverage sets leverage_secured and grants Advantage on negotiation, but does NOT end combat automatically.',
      },
      {
        id: 'parley_terms',
        name: 'Attempt negotiation (separate from leverage and exit)',
        mechanics:
          'Costs 1 Action: make a Charisma (Persuasion or Intimidation) DC 14 check (Advantage if leverage_secured) or present a credible bargain offering safe passage. Success sets truce_accepted (triggering truce_exit). Failure sets negotiation_failed: Warden rejects that bargain and keeps fighting with existing actions (no extra enemy turns or lost leverage restored).',
      },
    ],
    objective_counter: null,
    observations: [
      { id: 'warden_down', description: 'Tollhouse Warden cannot act' },
      { id: 'leverage_secured', description: 'Party secured observable leverage (informant freed, manifest held, or skiff blocked)' },
      { id: 'negotiation_failed', description: 'Negotiation attempt failed and bargain was rejected' },
      { id: 'truce_accepted', description: 'Warden accepted negotiated truce terms' },
      { id: 'gate_bypassed', description: 'Party bypassed the tollgate bottleneck' },
      { id: 'escape_blocked', description: 'River skiff escape route is blocked' },
      { id: 'bell_sabotaged', description: 'Signal bell rope is cut or jammed' },
    ],
    events: [
      {
        id: 'sound_alarm',
        name: 'Sound tollhouse alarm',
        slot: 1,
        when: { facts: [{ fact: 'warden_down', equals: false }, { fact: 'bell_sabotaged', equals: false }], events: [] },
        initiation: {
          instruction: 'Warden spends 1 Action to brace at the signal bell rope.',
          window: { actor: 'Tollhouse Warden', at: 'on_turn', trigger: null },
          command: cmd('init_alarm', 'Tollhouse Warden', 'Prepare Alarm', 15, 'action', always(), { kind: 'actor', owner: 'Tollhouse Warden', rule: 'prepare_alarm' }),
          no_cost_reason: null,
        },
        tell: 'The Warden seizes the iron bell rope and yells "Sound the ford!"',
        major_consequence: true,
        due: { after: 'next_actor_turn', window: { actor: 'Tollhouse Warden', at: 'on_turn', trigger: null } },
        execution: cmd('exec_alarm', 'Tollhouse Warden', 'Ring Alarm', 0, 'action', { facts: [{ fact: 'warden_down', equals: false }, { fact: 'bell_sabotaged', equals: false }], events: [] }, { kind: 'actor', owner: 'Tollhouse Warden', rule: 'ring_alarm' }),
        cancellations: [
          { scope: 'prevent_initiation', when: observed('bell_sabotaged'), reason: 'A sabotaged bell cannot be prepared.' },
          { scope: 'cancel_pending', when: observed('bell_sabotaged'), reason: 'Sabotaging the bell permanently cancels the pending alarm.' },
          { scope: 'cancel_pending', when: observed('warden_down'), reason: 'Incapacitating the Warden permanently cancels the pending alarm even if the Warden later recovers.' },
          { scope: 'disable_before_initiation', when: observed('gate_bypassed'), reason: 'Once the tollgate is bypassed, abandon the unstarted alarm rather than accelerating it.' },
        ],
        intercept: 'Sabotage the bell rope or incapacitate/displace the Warden before its next turn.',
        invalidation: 'cancel_pending',
        details: 'Requires 1 Action to prepare and a separate Action next turn; never accelerated on bypass.',
      },
    ],
    rounds: [
      { round: 1, primary: r1, overrides: [{ priority: 1, node: failedParleyR1 }, { priority: 2, node: bypassR1 }] },
      { round: 2, primary: r2, overrides: [] },
      { round: 3, primary: r3, overrides: [] },
    ],
    terminals: [
      {
        id: 'truce_exit',
        condition: 'Negotiated truce terms are accepted',
        when: observed('truce_accepted'),
        outcome: 'End combat immediately: Warden hands over the informant/manifest under the agreed safe-passage terms.',
      },
      {
        id: 'concession_exit',
        condition: 'Warden is down, escape skiff is blocked, and party holds leverage',
        when: { facts: [{ fact: 'warden_down', equals: true }, { fact: 'escape_blocked', equals: true }, { fact: 'leverage_secured', equals: true }], events: [] },
        outcome: 'End combat immediately: the isolated Arbalest lowers the crossbow and concedes to preserve their life.',
      },
    ],
    continuing_combat:
      'Surviving enemies continue existing Halberd, Heavy Crossbow, or Disengage tactics toward extraction until a declared terminal is reached; never restore spent actions, lost leverage, or cancelled alarms.',
    continuing_commands: [
      cmd('cont_warden', 'Tollhouse Warden', 'Halberd', 40, 'action', observed('warden_down', false), { kind: 'actor', owner: 'Tollhouse Warden', rule: 'warden_halberd' }),
      cmd('cont_arbalest', 'Perched Arbalest', 'Heavy Crossbow', 40, 'action', always(), { kind: 'actor', owner: 'Perched Arbalest', rule: 'arbalest_shot' }),
    ],
    bindings: [],
  };

  const state = {
    mcd,
    ppp,
    math_engine_targets: targets,
    mechanics,
    section_5_actors_structured: actors,
    section_4_zones_structured: {
      chain_of_thought_scratchpad: '',
      axes: [],
      section_4_zones: '',
      section_6_timeline: '',
    },
  } satisfies FullPipelineState;
  const bound = bindPreparedRules(rawPlan, state);
  return { ...state, combat_plan: bound };
}

function buildA04StateWithoutPlan() {
  return { ...buildA04State(), combat_plan: undefined };
}

function a04Frame(overrides: Partial<Frame> = {}): Frame {
  return {
    round: 1,
    window: { actor: 'Tollhouse Warden', at: 'on_turn', trigger: null },
    occurrence: 1,
    facts: {
      warden_down: false,
      leverage_secured: false,
      negotiation_failed: false,
      truce_accepted: false,
      gate_bypassed: false,
      escape_blocked: false,
      bell_sabotaged: false,
    },
    unavailable: [],
    remaining: {
      'Tollhouse Warden:action': 1,
      'Perched Arbalest:action': 1,
    },
    committed: [],
    initiate: [],
    results: {},
    ...overrides,
  };
}

describe('Batch 7 — Acceptance Case A04: Motives, Social Leverage, and Legal Fallbacks (F6, F8)', () => {
  it('validates A04 bound plan and passes code-owned motive/social audit with all 4 social stages separated', () => {
    const state = buildA04State();
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
    expect(() => validatePlanMotivesAndFallbacks(state.combat_plan, state)).not.toThrow();

    const audit = buildMotiveSocialAudit(state);
    expect(audit.violations).toEqual([]);
    expect(audit.social_leverage.applicability).toBe('applicable');
    expect(audit.social_leverage.stages).toEqual({
      acquire_leverage: 'specified',
      attempt_negotiation: 'specified',
      failed_negotiation: 'specified',
      terminal_exit: 'specified',
    });
    expect(audit.social_leverage.leverage_signals).toEqual(
      expect.arrayContaining(['hostage_or_prisoner', 'control_device_or_object', 'escape_route_pressure', 'credible_bargain'])
    );
    expect(audit.social_leverage.multi_character_contribution).toBe('described');
    expect(audit.motive_fallback.motive_clarity).toBe('described');
    expect(audit.motive_fallback.role_cooperation).toBe('described');
    expect(audit.motive_fallback.fallback_legality).toBe('legal');
  });

  it('A04 early leverage does NOT trigger automatic surrender; separate truce terminal ends combat', () => {
    const { combat_plan: plan } = buildA04State();

    const leverageOnly = advance(plan, emptyMemory(), a04Frame({
      facts: { ...a04Frame().facts, leverage_secured: true },
    }));
    expect(leverageOnly.terminal).toBeUndefined();
    expect(leverageOnly.selected).toContain('round_1_warden');

    const truce = advance(plan, leverageOnly.memory, a04Frame({
      facts: { ...a04Frame().facts, leverage_secured: true, truce_accepted: true },
    }));
    expect(truce.terminal).toContain('End combat immediately');
    expect(truce.selected).toEqual([]);
  });

  it('A04 failed negotiation shifts to an existing legal tactic with remaining resources and no extra actions', () => {
    const { combat_plan: plan } = buildA04State();

    const failed = advance(plan, emptyMemory(), a04Frame({
      facts: { ...a04Frame().facts, leverage_secured: true, negotiation_failed: true },
    }));
    expect(failed.terminal).toBeUndefined();
    expect(failed.selected).toEqual(['failed_parley_warden']);
    expect(failed.remaining['Tollhouse Warden:action']).toBe(0);

    const noExtra = advance(plan, failed.memory, a04Frame({
      facts: { ...a04Frame().facts, leverage_secured: true, negotiation_failed: true },
      remaining: { 'Tollhouse Warden:action': 0, 'Perched Arbalest:action': 1 },
    }));
    expect(noExtra.selected).toEqual([]);
  });

  it('A04 unexpected bypass disables unstarted alarm without accelerating it and chooses motive-consistent existing fallback or concession', () => {
    const { combat_plan: plan } = buildA04State();

    const bypass = advance(plan, emptyMemory(), a04Frame({
      facts: { ...a04Frame().facts, gate_bypassed: true },
      initiate: ['sound_alarm'],
    }));
    expect(bypass.memory.events.sound_alarm?.status).toBe('unavailable');
    expect(bypass.selected).toEqual(['bypass_warden_disengage']);
    expect(bypass.remaining['Tollhouse Warden:action']).toBe(0);

    const arbalestRetreat = advance(plan, bypass.memory, a04Frame({
      window: { actor: 'Perched Arbalest', at: 'on_turn', trigger: null },
      facts: { ...a04Frame().facts, gate_bypassed: true, warden_down: true, escape_blocked: false },
      unavailable: ['Tollhouse Warden'],
    }));
    expect(arbalestRetreat.terminal).toBeUndefined();
    expect(arbalestRetreat.selected).toEqual(['bypass_arbalest_retreat']);

    const arbalestConcedes = advance(plan, arbalestRetreat.memory, a04Frame({
      window: { actor: 'Perched Arbalest', at: 'on_turn', trigger: null },
      facts: { ...a04Frame().facts, gate_bypassed: true, warden_down: true, escape_blocked: true, leverage_secured: true },
      unavailable: ['Tollhouse Warden'],
    }));
    expect(arbalestConcedes.terminal).toContain('Arbalest lowers the crossbow and concedes');
    expect(arbalestConcedes.selected).toEqual([]);

    const started = advance(plan, emptyMemory(), a04Frame({ initiate: ['sound_alarm'] }));
    expect(started.memory.events.sound_alarm?.status).toBe('pending');
    const cancelled = advance(plan, started.memory, a04Frame({
      facts: { ...a04Frame().facts, warden_down: true },
      unavailable: ['Tollhouse Warden'],
    }));
    expect(cancelled.memory.events.sound_alarm?.status).toBe('cancelled');
    const recovered = advance(plan, cancelled.memory, a04Frame({ round: 2, occurrence: 2 }));
    expect(recovered.selected).not.toContain('exec_alarm');
    expect(recovered.memory.events.sound_alarm?.status).toBe('cancelled');
  });
});

describe('Batch 7 — Policy Guardrails, Validators, Auditor, Exports & Legacy Compatibility', () => {
  it('rejects illegal fallback patterns and automatic HP surrender in Balance, Mechanist, and Flow validators', () => {
    const state = buildA04State();

    expect(() =>
      validateBalanceMotives(
        state.mechanics.mechanics,
        state,
        'At 25% boss HP the Warden automatically surrenders and ends combat.'
      )
    ).toThrow(/MOTIVE_SOCIAL_VIOLATION/);

    const badExtraAction = structuredClone(state.section_5_actors_structured.actors);
    badExtraAction[0].behavior_script = 'On bypass, the Warden gains an extra action to punish the party.';
    expect(() => validateMechanistMotives(badExtraAction, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);

    const badRestore = structuredClone(state.section_5_actors_structured.actors);
    badRestore[0].behavior_script = 'After a failed negotiation, the Warden restores spent resources and regains lost advantages.';
    expect(() => validateMechanistMotives(badRestore, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);

    const badDirtyTrick = structuredClone(state.section_5_actors_structured.actors);
    badDirtyTrick[0].behavior_script = 'If bypassed, immediately trigger the collapse without a tell or response window.';
    expect(() => validateMechanistMotives(badDirtyTrick, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);

    expect(findIllegalFallbackPatterns('Never grant an extra action on bypass, never restore spent resources, and never skip the tell.')).toEqual([]);
    expect(findAutomaticSurrenderViolations('Do not automatically surrender when boss HP drops below 25%.', true)).toEqual([]);

    const badTerminalPlan = structuredClone(state.combat_plan);
    badTerminalPlan.observations.push({ id: 'parley_opened', description: 'Leverage gained and negotiation opened' });
    badTerminalPlan.terminals[0] = {
      id: 'social_win',
      condition: 'Negotiation opened via leverage',
      when: observed('parley_opened'),
      outcome: 'Combat ends immediately in surrender.',
    };
    expect(() => validatePlanMotivesAndFallbacks(badTerminalPlan, state)).toThrow(/separate acquiring leverage from actual negotiation resolution/);
  });

  it('BalanceHandler and LeadMechanistHandler enforce Batch 7 rules during onValidate', () => {
    const state = buildA04State();
    const balanceHandler = new BalanceHandler({ models: { generateContent: vi.fn() } });
    const badBalance = structuredClone(state.mechanics);
    badBalance.section_7 = 'When bypassed, the enemy immediately triggers the collapse without warning.';
    expect(() => balanceHandler['onValidate'](badBalance, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);

    const mechanistHandler = new LeadMechanistHandler({ models: { generateContent: vi.fn() } });
    const badActors = structuredClone(state.section_5_actors_structured);
    badActors.actors[0].behavior_script = 'On bypass, takes an extra action and invents a new ability.';
    expect(() => mechanistHandler['onValidate'](badActors, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);
  });

  it('CombatFlowHandler rejects illegal fallback prose on first attempt and self-repairs on retry', async () => {
    const state = buildA04State();
    const { bindings: _b, ...goodPlan } = state.combat_plan;
    const badPlan = structuredClone(goodPlan);
    badPlan.continuing_combat = 'On bypass, the Warden gains a bonus reaction and restores spent resources.';

    const mockAi = {
      models: {
        generateContent: vi.fn()
          .mockResolvedValueOnce({ text: JSON.stringify({ chain_of_thought_scratchpad: 'Bad draft', plan: badPlan }) })
          .mockResolvedValue({ text: JSON.stringify({ chain_of_thought_scratchpad: 'Repaired draft', plan: goodPlan }) }),
      },
    };
    const handler = new CombatFlowHandler(mockAi, PipelineStep.COMBAT_FLOW_RECONCILE);
    vi.useFakeTimers();
    try {
      const promise = handler.execute(state, setup);
      await vi.runAllTimersAsync();
      const result = await promise;
      expect(mockAi.models.generateContent.mock.calls.length).toBeGreaterThanOrEqual(2);
      const retryPrompt = mockAi.models.generateContent.mock.calls[1][0].contents[0].parts[0].text;
      expect(retryPrompt).toContain('[MOTIVE_SOCIAL_VIOLATION]');
      expect(result.combat_plan?.continuing_combat).toContain('never restore spent actions');
    } finally {
      vi.useRealTimers();
    }
  });

  it('AuditorHandler attaches code-owned motive_social_audit and fails validation_passed when social stages are missing', async () => {
    const state = buildA04State();
    state.mechanics.section_7 = 'Standard combat math.';
    state.section_5_actors_structured.actors[0].behavior_script = 'Fights until 25% HP.';
    state.section_5_actors_structured.actors[1].behavior_script = 'Fires crossbow.';
    state.combat_plan.objectives = [];
    state.combat_plan.terminals = [
      { id: 'defeat', condition: 'All enemies defeated', when: observed('warden_down'), outcome: 'Combat ends.' },
    ];
    state.combat_plan.rounds.forEach(r => {
      r.primary.objectives = [];
      r.primary.transitions = [
        { condition: 'All defeated', target: 'defeat' },
        { condition: 'Still contested', target: r.round < 3 ? `round_${r.round + 1}` : 'continuing_combat' },
      ];
      r.overrides = [];
    });

    const mockAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: JSON.stringify({
            chain_of_thought_scratchpad: 'Audit pass attempt',
            section_2_gm_summary: 'Summary',
            section_10_design_notes: 'Notes',
            final_compiled_markdown: 'Final',
            validation_passed: true,
            validation_report: {
              nova_proof_status: 'Pass',
              checklist: '- [x] Checked',
              ally_weight_audit: 'OK',
              lethality_ratio_check: 'OK',
              narrative_consistency: 'OK',
              critical_math_errors: [],
            },
          }),
        }),
      },
    };

    const result = await new AuditorHandler(mockAi).execute(state, setup);
    expect(result.auditor_report?.validation_passed).toBe(false);
    expect(result.auditor_report?.validation_report.motive_social_audit?.violations.length).toBeGreaterThan(0);
    expect(result.auditor_report?.validation_report.conflict_notes).toContain('[MOTIVE_SOCIAL_VIOLATION]');
    expect(result.auditor_report?.validation_report.critical_math_errors.some(e => e.includes('social_out_required'))).toBe(true);
  });

  it('does NOT force non-social encounters to be persuadable or short single-role skirmishes to invent bespoke combos', () => {
    const state = buildA04StateWithoutPlan();
    state.mcd.parameters.social_out_required = false;
    state.mcd.parameters.social_out_context = '';
    state.mcd.premise.encounter_structure = 'Skirmish';
    state.mcd.premise.target_rounds = 2;
    state.section_5_actors_structured.actors = [state.section_5_actors_structured.actors[0]];
    state.section_5_actors_structured.actors[0].behavior_script =
      'Mindless guardian programmed to protect the vault until destroyed; falls back to Dodge if path is blocked.';
    state.mechanics.section_7 = 'Straightforward 2-round skirmish; no social exit applies.';

    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.applicability).toBe('not_applicable');
    expect(audit.motive_fallback.role_cooperation).toBe('not_required');
    expect(audit.violations).toEqual([]);
  });

  it('allows HP loss as one legitimate morale signal when motive and all 4 social stages are separated', () => {
    const state = buildA04StateWithoutPlan();
    state.mcd.parameters.social_out_context = 'Cowardly bandit captain who values self-preservation when bloodied at 50% HP.';
    state.section_5_actors_structured.actors = [state.section_5_actors_structured.actors[0]];
    state.section_5_actors_structured.actors[0].name = 'Bandit Captain';
    state.section_5_actors_structured.actors[0].prepared_rules = [];
    state.section_5_actors_structured.actors[0].behavior_script =
      'Values self-preservation; fights until bloodied at 50% HP, when morale cracks and parley becomes possible.';
    state.mechanics.section_7 =
      'Being bloodied at 50% HP shakes the captain morale. Attempting negotiation costs 1 Action (Intimidation DC 13). On failure, the captain keeps fighting with existing attacks. On success, the captain surrenders.';

    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.applicability).toBe('applicable');
    expect(audit.social_leverage.leverage_signals).toEqual(['hp_morale_signal']);
    expect(audit.social_leverage.stages).toEqual({
      acquire_leverage: 'specified',
      attempt_negotiation: 'specified',
      failed_negotiation: 'specified',
      terminal_exit: 'specified',
    });
    expect(audit.violations).toEqual([]);
  });

  it('surfaces consistent motive/social/fallback summary in Publisher appendix, VTT, and Obsidian exports with HTML escaping', async () => {
    const fixture = buildA04State();
    fixture.combat_plan.enemy_objective = 'Protect <manifest> & extract safely; pivot to Disengage if bypassed.';
    const state: FullPipelineState = fixture;
    state.auditor_report = {
      chain_of_thought_scratchpad: 'Audit done',
      section_2_gm_summary: 'Summary',
      section_10_design_notes: 'Notes',
      final_compiled_markdown: 'Final',
      validation_passed: true,
      validation_report: {
        nova_proof_status: 'Pass',
        checklist: '',
        conflict_notes: '',
        ally_weight_audit: 'OK',
        lethality_ratio_check: 'OK',
        narrative_consistency: 'OK',
        critical_math_errors: [],
        simulation_warnings: [],
        motive_social_audit: buildMotiveSocialAudit(state),
      },
    };

    const summaryMd = renderMotiveSocialSummaryMarkdown(state);
    expect(summaryMd).toContain('Motives, Social Leverage & Legal Fallbacks');
    expect(summaryMd).toContain('Leverage (specified) | Negotiation cost/check (specified) | Failure outcome (specified) | Terminal exit (specified)');
    expect(summaryMd).toContain('Fallback Guardrail');

    const vtt = buildVttMarkdown(state);
    const obsidian = buildObsidianMarkdown(state);
    expect(vtt).toContain('### Motives, Social Leverage & Legal Fallbacks');
    expect(obsidian).toContain('### Motives, Social Leverage & Legal Fallbacks');

    const mockAi = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '[SCRATCHPAD]ok[/SCRATCHPAD][SEMANTIC_HTML]<section><h1>A04</h1></section>[/SEMANTIC_HTML][TACTICAL_BRIEFING_MARKDOWN]# TACTICAL BRIEFING[/TACTICAL_BRIEFING_MARKDOWN][VTT_MARKDOWN]### VTT[/VTT_MARKDOWN]',
        }),
      },
    };
    const published = await new PublisherHandler(mockAi).execute(state, setup);
    expect(published.publisher_output).toContain('Motives, Social Leverage &amp; Legal Fallbacks');
    expect(published.publisher_output).toContain('Protect &lt;manifest&gt; &amp; extract safely');
    expect(published.publisher_output).not.toContain('<manifest>');
  });

  it('aligns prompts across Profiler, Balance, Mechanist, Auditor, Tactical Playbook, and Combat Flow (F6 & F8)', () => {
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).not.toContain("The % of Boss HP at which the 'Social Out' becomes a valid win condition");
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).toContain('optional HP morale signal');
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).toContain('acquiring leverage');
    expect(SYSTEM_PROMPTS.BOT_4_BALANCE).toContain('failed negotiation outcome');
    expect(SYSTEM_PROMPTS.BOT_5_AUDITOR).not.toContain('Checks if negotiation paths scale correctly with Boss EHP');
    expect(SYSTEM_PROMPTS.BOT_5_AUDITOR).toContain('motive_social_audit');
    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).toContain('Role Cooperation');
    expect(SYSTEM_PROMPTS.BOT_3_MECHANIST).toContain('Legal Fallbacks Only');
    expect(SYSTEM_PROMPTS.BOT_6_PROFILER).toContain('Morale & Concession Breakpoint');
    expect(TACTICAL_PLAYBOOK).toContain('Motives, Social Leverage & Legal Fallbacks');
    expect(COMBAT_FLOW_PROMPT).toContain('already-authored legal abilities and remaining resources');
  });

  it('tracks Batch 7 checkpoints on unfinished jobs while leaving completed legacy encounters untouched', () => {
    const state = buildA04State();
    const balanceIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'BOT_4_BALANCE');
    const draftIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'COMBAT_FLOW_DRAFT');
    const auditorIdx = PIPELINE_DEFINITION.findIndex(s => s.id === 'BOT_5_AUDITOR');
    expect(inputFingerprint(state, balanceIdx)).toMatch(/^[a-f0-9]{64}$/);
    expect(inputFingerprint(state, draftIdx)).toMatch(/^[a-f0-9]{64}$/);
    expect(inputFingerprint(state, auditorIdx)).toMatch(/^[a-f0-9]{64}$/);
    expect(validOutput(state, 'COMBAT_FLOW_RECONCILE')).toBe(true);

    const badState = structuredClone(state);
    badState.combat_plan.continuing_combat = 'On bypass, the Warden gains an extra action.';
    expect(validOutput(badState, 'COMBAT_FLOW_RECONCILE')).toBe(false);

    const completedLegacy: Job = {
      id: 'legacy-done',
      status: 'done',
      createdAt: 1,
      updatedAt: 1,
      setup,
      events: [],
      finalState: badState,
      pipelineVersion: 1,
    };
    const snapshot = structuredClone(completedLegacy);
    expect(resumeEncounter(completedLegacy)).toBe(PIPELINE_DEFINITION.length);
    expect(completedLegacy).toEqual(snapshot);
  });
});

describe('Batch 7 — Hardening Regressions (Independent Review Findings)', () => {
  it('prevents unrelated combat rules, saves, and lethal terminals from bypassing the 4 social stages', () => {
    const state = buildA04State();
    state.mcd.parameters.social_out_required = true;
    state.mcd.parameters.social_out_context = 'Hostage rescue';
    state.mechanics.section_7 = 'At 25% HP the party can negotiate. On a failed Dexterity save, take 2d6 fire damage.';
    state.section_5_actors_structured.actors = [{
      ...state.section_5_actors_structured.actors[0],
      behavior_script: 'Attacks the nearest intruder.',
      prepared_rules: [{
        id: 'slash',
        name: 'Longsword',
        ability: 'Longsword',
        target: 'adjacent PC',
        prerequisites: [],
        resource: 'action',
        amount: 1,
        resolution: {
          kind: 'attack',
          completion: 'on_success',
          roll: '+5',
          attack_bonus: 5,
          success: 'Deal 1d8+3 slashing damage.',
          failure: 'Misses.',
        },
      }],
    }];
    state.combat_plan = {
      ...state.combat_plan,
      enemy_objective: 'Hold the room.',
      continuing_combat: 'Keep swinging with existing Longsword.',
      objectives: [],
      observations: [{ id: 'all_dead', description: 'All enemies slain' }],
      terminals: [{
        id: 'victory',
        condition: 'All enemies slain',
        when: observed('all_dead'),
        outcome: 'End combat immediately; party wins.',
      }],
      events: [],
      bindings: [],
      rounds: state.combat_plan.rounds.map(r => ({
        ...r,
        primary: {
          ...r.primary,
          goal: 'Attack nearest foe',
          directive: 'Strike',
          details: 'Swing Longsword.',
          commands: [],
          branches: [{ condition: 'Still contested', target: r.round < 3 ? `round_${r.round + 1}` : 'continuing_combat' }],
        },
        overrides: [],
      })),
    };

    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.leverage_signals).not.toContain('credible_bargain');
    expect(audit.social_leverage.stages).toEqual({
      acquire_leverage: 'missing',
      attempt_negotiation: 'missing',
      failed_negotiation: 'missing',
      terminal_exit: 'missing',
    });
    expect(audit.violations.some(v => v.includes('no non-HP observable leverage pathway'))).toBe(true);
    expect(audit.violations.some(v => v.includes('required social-exit stages are missing'))).toBe(true);
  });

  it('avoids false positives on legal bonus actions, authored healing fallbacks, trap disarm failures, and negated surrender prose', () => {
    expect(findIllegalFallbackPatterns('If disrupted, the Skirmisher takes a bonus action to Disengage.')).toEqual([]);
    expect(findIllegalFallbackPatterns('After an unexpected bypass, the Warden uses a bonus action to reposition.')).toEqual([]);
    expect(findIllegalFallbackPatterns('As a fallback, the Priest casts Cure Wounds to restore 1d8+3 hit points.')).toEqual([]);
    expect(findIllegalFallbackPatterns('Failing the disarm check by 5 or more immediately triggers the trap.')).toEqual([]);
    expect(findAutomaticSurrenderViolations('At 25% boss HP, the Warden will not automatically surrender.')).toEqual([]);
    expect(findAutomaticSurrenderViolations("At 25% boss HP, the Warden doesn't automatically surrender.")).toEqual([]);
  });

  it('catches multi-clause, intervening-subject, and alarm-acceleration illegal fallback violations', () => {
    expect(findIllegalFallbackPatterns('When negotiation fails, the Warden gains an extra action.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('If the gate is bypassed, the Warden gains an extra action.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('On bypass, the Warden does not retreat and gains an extra action.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('On bypass, the Warden accelerates the alarm past its tell.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('On bypass, the Warden resets to full hit points and regains spent resources.').length).toBeGreaterThan(0);
  });

  it('rejects A04 leverage_secured observation wired directly to a truce terminal', () => {
    const state = buildA04State();
    const brokenPlan = structuredClone(state.combat_plan);
    brokenPlan.terminals.push({
      id: 'shortcut_truce',
      condition: 'Party secures leverage',
      when: observed('leverage_secured'),
      outcome: 'Warden surrenders immediately.',
    });
    expect(() => validatePlanMotivesAndFallbacks(brokenPlan, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);
    const audit = buildMotiveSocialAudit({ ...state, combat_plan: brokenPlan });
    expect(audit.violations.some(v => v.includes('shortcut_truce'))).toBe(true);
  });

  it('audits illegal fallbacks and automatic surrender across objectives, phase_triggers, actor traits, Cartographer, and non-social encounters', () => {
    // 1. combat_plan.objectives
    const objState = buildA04State();
    objState.combat_plan.objectives.push({
      id: 'bad_parley',
      name: 'Broken Parley',
      mechanics: 'On failed negotiation, the Warden gains an extra action.',
    });
    const objAudit = buildMotiveSocialAudit(objState);
    expect(objAudit.motive_fallback.fallback_legality).toBe('violation');
    expect(objAudit.violations.length).toBeGreaterThan(0);

    // 2. Cartographer axes + suggestions validator and audit
    const cartoState = buildA04State();
    const badZones = {
      axes: [ZodAxisSchema.parse({
        name: 'Toll Gate Lever',
        type: 'Multiplier',
        appearance: 'Gate lever',
        current_state: 'Gate shut',
        telegraph: 'Bell rope goes taut',
        tactical_clue: 'The latch opens from either side',
        interaction_trigger: 'Utilize the lever',
        state_change: 'Gate opens',
        automatic_trigger: { type: 'Tick Rate (Init 20)', details: 'No automatic gate movement.' },
        manual_lever: {
          action_type: 'Utilize',
          dc: 14,
          effect: 'On bypass, the Warden accelerates the alarm past its tell.',
        },
        failing_forward_rider: 'Gate opens slowly.',
        force_multiplier_value: 'Access to the manifest',
        social_out_trigger: true,
        choice_mandate: 'Open the gate or use the side path.',
      })],
    };
    expect(() => validateCartographerMotives(badZones, cartoState)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);
    const cartoAudit = buildMotiveSocialAudit({
      ...cartoState,
      section_4_zones_structured: {
        chain_of_thought_scratchpad: '',
        section_4_zones: '',
        section_6_timeline: '',
        axes: badZones.axes,
      },
    });
    expect(cartoAudit.motive_fallback.fallback_legality).toBe('violation');

    // 3. Automatic surrender in a non-social encounter is still caught unconditionally
    const nonSocial = buildA04StateWithoutPlan();
    nonSocial.mcd.parameters.social_out_required = false;
    nonSocial.mcd.parameters.social_out_context = '';
    nonSocial.mechanics.section_7 = 'At 25% boss HP, the boss automatically surrenders.';
    const nonSocialAudit = buildMotiveSocialAudit(nonSocial);
    expect(nonSocialAudit.violations.some(v => v.includes('automatic surrender'))).toBe(true);
  });

  it('does not falsely mark pure undead combat encounters with deceased/three-quarter cover/yields gp as social-applicable', () => {
    const state = buildA04State();
    state.mcd.parameters.social_out_required = false;
    state.mcd.parameters.social_out_context = '';
    state.mechanics.section_7 = 'Undead crypt fight with three-quarter cover; chest yields 100 gp after battle.';
    state.section_5_actors_structured.actors = [{
      ...state.section_5_actors_structured.actors[0],
      name: 'Crypt Wight',
      behavior_script: 'Guards the tomb relentlessly behind three-quarter cover until destroyed.',
      prepared_rules: [],
    }];
    state.combat_plan = {
      ...state.combat_plan,
      enemy_objective: 'Destroy trespassers guarding the crypt.',
      continuing_combat: 'Continue using existing Longsword behind three-quarter cover.',
      objectives: [],
      observations: [{ id: 'wight_dead', description: 'Wight is deceased' }],
      terminals: [{
        id: 'win',
        condition: 'Wight is deceased',
        when: observed('wight_dead'),
        outcome: 'Crypt is cleared; chest yields 100 gp.',
      }],
      events: [],
      bindings: [],
      rounds: state.combat_plan.rounds.map(r => ({
        ...r,
        primary: { ...r.primary, goal: 'Guard tomb', directive: 'Attack', details: 'Use three-quarter cover.', commands: [], branches: [{ condition: 'Still contested', target: r.round < 3 ? `round_${r.round + 1}` : 'continuing_combat' }] },
        overrides: [],
      })),
    };

    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.applicability).toBe('not_applicable');
    expect(audit.social_leverage.issues).toEqual([]);
    expect(audit.violations).toEqual([]);
  });

  it('renders fallback summary markdown whenever social_out_context or terrain social_out_trigger is present without a v2 plan', () => {
    const state = buildA04StateWithoutPlan();
    state.mcd.parameters.social_out_required = false;
    state.mcd.parameters.social_out_context = 'Free the hostage to open parley.';
    const md = renderMotiveSocialSummaryMarkdown(state);
    expect(md).toContain('### Motives, Social Leverage & Legal Fallbacks');
    expect(md).toContain('Social Exit Separation:');
  });

  it('does not let empty-failure negotiation rules or multi-topic combat hazard failures satisfy failed_negotiation', () => {
    // 1. Empty failure string on negotiation prepared_rule must NOT match synthetic "failure:" label
    const emptyFailState = buildA04StateWithoutPlan();
    emptyFailState.mcd.parameters.social_out_required = true;
    emptyFailState.mcd.parameters.social_out_context = 'Hostage rescue';
    emptyFailState.mechanics.section_7 = 'Free the hostage to establish leverage.';
    emptyFailState.section_5_actors_structured.actors = [{
      ...emptyFailState.section_5_actors_structured.actors[0],
      behavior_script: 'Guards the hostage until convinced to stand down.',
      prepared_rules: [{
        id: 'parley',
        name: 'Attempt Parley',
        ability: 'Persuasion',
        target: 'Tollhouse Warden',
        prerequisites: [],
        resource: 'action',
        amount: 1,
        resolution: {
          kind: 'check',
          completion: 'on_success',
          roll: 'Persuasion',
          dc: 15,
          success: 'Warden agrees to a truce.',
          failure: '',
        },
      }],
    }];
    const emptyAudit = buildMotiveSocialAudit(emptyFailState);
    expect(emptyAudit.social_leverage.stages.failed_negotiation).toBe('missing');
    expect(emptyAudit.violations.some(v => v.includes('failed_negotiation'))).toBe(true);

    // 2. Multi-topic section_7 with Boiling Oil Cauldron / Slick Bridge failures must NOT satisfy failed_negotiation
    const multiTopic = buildA04StateWithoutPlan();
    multiTopic.mcd.parameters.social_out_required = true;
    multiTopic.mcd.parameters.social_out_context = 'Hostage rescue';
    multiTopic.section_5_actors_structured.actors = [{
      ...multiTopic.section_5_actors_structured.actors[0],
      behavior_script: 'Holds the hostage.',
      prepared_rules: [],
    }];
    multiTopic.mechanics.section_7 =
      'Free the hostage to gain leverage. A PC can attempt negotiation with a DC 15 Persuasion check (Action). Boiling Oil Cauldron: creatures in the zone make a Dexterity saving throw. On a failure, take 2d6 fire damage. Slick Bridge: creatures make a DC 12 Acrobatics check; on a failed check, they fall prone.';
    const multiAudit = buildMotiveSocialAudit(multiTopic);
    expect(multiAudit.social_leverage.stages.failed_negotiation).toBe('missing');
    expect(multiAudit.violations.some(v => v.includes('failed_negotiation'))).toBe(true);
  });

  it('rejects leverage_secured wired directly to concession or ceasefire/stand-down terminals', () => {
    const state = buildA04State();
    for (const badTerminal of [
      {
        id: 'concession_shortcut',
        condition: 'Manifest taken',
        when: observed('leverage_secured'),
        outcome: 'Warden concedes the tollhouse.',
      },
      {
        id: 'ceasefire_shortcut',
        condition: 'Hostage freed',
        when: observed('leverage_secured'),
        outcome: 'Enemies stand down and ceasefire begins.',
      },
    ]) {
      const brokenPlan = structuredClone(state.combat_plan);
      brokenPlan.terminals.push(badTerminal);
      expect(() => validatePlanMotivesAndFallbacks(brokenPlan, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);
    }
  });

  it('handles comma-separated negated guardrail lists cleanly while still catching earlier-negation-before-trigger violations', () => {
    // Verbatim module guardrail prose and negated lists must NOT false-positive
    expect(
      findIllegalFallbackPatterns(
        'On unexpected bypass or failed negotiation, enemies use only already-authored abilities; never grant extra actions, restore lost advantages, or accelerate consequences past their tell and response window.'
      )
    ).toEqual([]);
    expect(
      findIllegalFallbackPatterns('Never grant extra actions, regain lost advantages, or skip the tell.')
    ).toEqual([]);
    expect(
      findIllegalFallbackPatterns('Do not grant extra actions, restore spent resources, or accelerate the alarm past its tell.')
    ).toEqual([]);
    expect(
      findIllegalFallbackPatterns('On bypass, the Warden does not restore lost advantages and spent resources.')
    ).toEqual([]);

    // Earlier unrelated negation before trigger MUST NOT shadow positive violation after "and"
    expect(
      findIllegalFallbackPatterns('The Warden does not retreat on bypass and gains an extra action.').length
    ).toBeGreaterThan(0);
    expect(
      findIllegalFallbackPatterns('If the party has no leverage, on bypass the Warden gains an extra action.').length
    ).toBeGreaterThan(0);
  });

  it('accepts HP-morale phrasing using "HP below 50%" consistently between leverage_signals and acquire_leverage', () => {
    const state = buildA04StateWithoutPlan();
    state.mcd.parameters.social_out_required = true;
    state.mcd.parameters.social_out_context = 'Cowardly bandit captain who values self-preservation when bloodied at 50% HP.';
    state.section_5_actors_structured.actors = [{
      ...state.section_5_actors_structured.actors[0],
      name: 'Bandit Captain',
      behavior_script: 'Values self-preservation when wounded.',
      prepared_rules: [],
    }];
    state.mechanics.section_7 =
      'When reduced to HP below 50%, a PC can spend an Action on a DC 13 Intimidation check to demand surrender. On failure, the captain keeps attacking. On success, the captain surrenders.';
    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.leverage_signals).toEqual(['hp_morale_signal']);
    expect(audit.social_leverage.stages).toEqual({
      acquire_leverage: 'specified',
      attempt_negotiation: 'specified',
      failed_negotiation: 'specified',
      terminal_exit: 'specified',
    });
    expect(audit.violations).toEqual([]);
  });

  it('does not let earlier negated conditional or causal clauses shadow positive fallback or auto-surrender violations', () => {
    expect(findIllegalFallbackPatterns('If the party does not hold leverage, on bypass the Warden restores lost advantages.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('Because the party did not disable the bell, on bypass the Warden immediately triggers the alarm.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('The Warden does not retreat on bypass, so he restores lost advantages.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('If the party cannot stop him, he regains lost advantages.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('When the party does not have leverage, unexpected bypass skips the tell.').length).toBeGreaterThan(0);
    expect(findIllegalFallbackPatterns('If the party does not hold leverage, restore lost advantages.').length).toBeGreaterThan(0);
    expect(
      findAutomaticSurrenderViolations(
        'If the party does not free the hostage, the boss automatically surrenders when boss HP reaches 25%.',
        true
      ).length
    ).toBeGreaterThan(0);
    // Subordinate conditional followed by a genuine prohibited list stays negated
    expect(
      findIllegalFallbackPatterns('If bypassed, never grant extra actions, restore lost advantages, or accelerate the alarm past its tell.')
    ).toEqual([]);
  });

  it.each([
    'On bypass, the Warden does not retreat, so he gains an extra action.',
    'On bypass, the Warden does not retreat, immediately triggering the alarm.',
    'On bypass, if the party does not hold leverage, enemies gain an extra action.',
    'When bypassed, the enemy does not yield, therefore immediately triggers the alarm.',
    'The Warden does not retreat, skipping the tell.',
    'If the party fails on round 1, and does not hold leverage, trigger the alarm early without a tell.',
    'If the party does not gain leverage, restore lost advantages.',
    'When the party cannot gain leverage, skip the tell.',
    'If the party does not take the deal, trigger the alarm early without a tell.',
    'On bypass, a captain who refuses to yield gains an extra action.',
    'On bypass, a captain with no extra allies immediately triggers the alarm.',
    'On bypass, the Warden, who does not take cover, restores lost advantages.',
    'The Warden, who does not take the offer, regains lost advantages.',
    'On bypass, the Warden, who cannot gain cover, skips the tell.',
    'If the party fails on round 1 and does not gain leverage, restore lost advantages.',
    'If the party fails on round 1, and does not take the deal, trigger the alarm early without a tell.',
    'Even if the party does not gain leverage, restore lost advantages.',
    'On bypass, the Warden does not take the offer and gains an extra action.',
    'On bypass, enemies gain an extra action, and do not gain an extra turn.',
    'On bypass, enemies do not gain an extra turn, but gain an extra action.',
    'On bypass, enemies restore full HP, and do not restore spent resources.',
    'On bypass, enemies immediately trigger the alarm, and do not immediately trigger the trap.',
  ])('flags a positive fallback consequence in %s', (rule) => {
    expect(findIllegalFallbackPatterns(rule).length).toBeGreaterThan(0);
  });

  it.each([
    'If the party does not free the hostage, at 25% boss HP enemies automatically surrender.',
    'At 25% boss HP, the Warden does not negotiate, so Warden automatically surrenders.',
    'At 25% boss HP, if the party does not hold leverage, Warden automatically surrenders.',
    'At 25% boss HP, a fanatic who will not negotiate automatically surrenders.',
    'When boss HP drops below 50%, the boss automatically surrenders.',
    'At 50% boss HP, the enemies immediately surrender.',
    'The Warden immediately surrenders at 50% boss HP.',
    'Enemies automatically surrender at 25% HP.',
    'When boss HP is reduced to 50%, the Warden immediately surrenders.',
    'At 25% boss HP, the Warden automatically surrenders and does not automatically end combat.',
  ])('flags automatic surrender in %s', (rule) => {
    expect(findAutomaticSurrenderViolations(rule, true).length).toBeGreaterThan(0);
  });

  it.each([
    "On bypass, enemies don't grant extra actions, restore lost advantages, or skip the tell.",
    'On bypass, the Warden shifts to Crossbow without skipping the tell.',
    'On bypass, enemies never grant extra actions and restore lost advantages.',
    'On bypass, the Warden shifts to Crossbow without granting extra actions or skipping the tell.',
    'On bypass, the Warden shifts to Crossbow without skipping the tell or accelerating the alarm past its tell.',
    'On bypass, enemies shift to Crossbow without granting extra actions, restoring lost advantages, or skipping the tell.',
  ])('accepts a prohibition in %s', (rule) => {
    expect(findIllegalFallbackPatterns(rule)).toEqual([]);
  });

  it('audits each plan field individually and recognizes a surrender outcome after a negative condition', () => {
    const state = buildA04State();
    const plan = state.combat_plan;
    const node = plan.rounds[0].primary;
    node.goal = 'Do not lose the ledger';
    node.directive = 'On bypass the Warden gains an extra action';
    expect(() => validatePlanMotivesAndFallbacks(plan, state)).toThrow(/extra or unauthored actions/);
    expect(buildMotiveSocialAudit(state).motive_fallback.fallback_legality).toBe('violation');

    plan.terminals = [{
      id: 'tollhouse_exit', condition: 'Warden cannot escape',
      when: observed('truce_accepted'), outcome: 'Warden surrenders and hands over the ledger.',
    }];
    expect(buildMotiveSocialAudit(state).social_leverage.stages.terminal_exit).toBe('specified');
    plan.terminals[0].outcome = 'The Warden does not retreat or surrender and fights to the death.';
    expect(buildMotiveSocialAudit(state).social_leverage.stages.terminal_exit).toBe('missing');

    node.directive = 'Follow the posted toll schedule.';
    plan.terminals[0].condition = 'Party does not free the hostage';
    plan.terminals[0].outcome = 'At 25% boss HP the Warden automatically surrenders.';
    expect(() => validatePlanMotivesAndFallbacks(plan, state)).toThrow(/automatic surrender/);

    plan.terminals[0].outcome = 'Warden hands over the ledger after accepting the truce.';
    plan.bindings[0].mechanics.resolution.success = 'Warden does not attack this round';
    plan.bindings[0].mechanics.resolution.failure = 'On failed negotiation the Warden gains an extra action';
    expect(() => validatePlanMotivesAndFallbacks(plan, state)).toThrow(/extra or unauthored actions/);
  });

  it('keeps a leverage check and its failure separate from attempting negotiation', () => {
    const state = buildA04StateWithoutPlan();
    state.mechanics.section_7 = 'A truce ends combat when the Warden surrenders and hands over the manifest.';
    const actor = state.section_5_actors_structured.actors[0];
    actor.behavior_script = 'The Warden wants to keep the manifest.';
    state.section_5_actors_structured.actors = [actor];
    const { mechanics } = buildA04State().combat_plan.bindings[0];
    actor.prepared_rules = [{
      ...mechanics, name: 'Seize the Manifest', ability: 'Sleight of Hand', target: 'Manifest',
      resolution: {
        ...mechanics.resolution, kind: 'check', dc: 14,
        success: 'Party secures leverage and opens negotiation with the Warden.',
        failure: 'Crate lid slips; manifest stays pinned until next turn.',
      },
    }];
    for (const source of ['actor', 'terrain']) {
      if (source === 'terrain') {
        actor.prepared_rules = [];
        state.section_4_zones_structured.axes.push(ZodAxisSchema.parse({
          name: 'Hostage Cage', type: 'Multiplier', appearance: 'Iron cage', current_state: 'Locked',
          telegraph: 'The latch rattles', tactical_clue: 'The latch is exposed',
          interaction_trigger: 'Utilize the latch', state_change: 'The cage opens',
          automatic_trigger: { type: 'Tick Rate (Init 20)', details: 'The latch stays put.' },
          manual_lever: { action_type: 'Utilize', dc: 14, effect: 'Frees the hostage, opening parley with the mercenaries.' },
          failing_forward_rider: 'On failure, the latch jams until next round.',
          force_multiplier_value: 'Hostage freed', social_out_trigger: true, choice_mandate: 'Open the cage or bargain later.',
        }));
      }
      const { stages } = buildMotiveSocialAudit(state).social_leverage;
      expect(stages, source).toMatchObject({
        acquire_leverage: 'specified', attempt_negotiation: 'missing', failed_negotiation: 'missing',
      });
    }
  });

  it('does not let an unrelated cancelled event turn leverage into a resolved negotiation', () => {
    const state = buildA04State();
    const terminal = {
      id: 'tollhouse_exit', condition: 'Warden cannot escape',
      when: observed('leverage_secured'),
      outcome: 'Warden surrenders and hands over the ledger.',
    };
    terminal.when.events.push({ event: state.combat_plan.events[0].id, status: 'cancelled' });
    state.combat_plan.terminals.push(terminal);
    expect(() => validatePlanMotivesAndFallbacks(state.combat_plan, state)).toThrow(/separate acquiring leverage/);
    expect(buildMotiveSocialAudit(state).violations).toEqual(expect.arrayContaining([expect.stringContaining('separate acquiring leverage')]));
  });

  it('recognizes canonical Attempt -> On success -> On failure negotiation prose order', () => {
    const state = buildA04StateWithoutPlan();
    state.mcd.parameters.social_out_required = true;
    state.mcd.parameters.social_out_context = 'Cowardly bandit captain who values self-preservation when bloodied at 50% HP.';
    state.section_5_actors_structured.actors = [{
      ...state.section_5_actors_structured.actors[0],
      name: 'Bandit Captain',
      behavior_script: 'Values self-preservation when wounded.',
      prepared_rules: [],
    }];
    state.mechanics.section_7 =
      'When reduced to HP below 50%, a PC can spend an Action on a DC 13 Intimidation check to demand surrender. On success, the captain surrenders. On failure, the captain keeps attacking.';
    const audit = buildMotiveSocialAudit(state);
    expect(audit.social_leverage.stages).toEqual({
      acquire_leverage: 'specified',
      attempt_negotiation: 'specified',
      failed_negotiation: 'specified',
      terminal_exit: 'specified',
    });
    expect(audit.violations).toEqual([]);
  });

  it('rejects leverage_secured wired directly to deal_struck / terms_accepted / lay-down-arms terminals', () => {
    const state = buildA04State();
    const brokenPlan = structuredClone(state.combat_plan);
    brokenPlan.terminals.push({
      id: 'deal_struck',
      condition: 'Leverage acquired',
      when: observed('leverage_secured'),
      outcome: 'Terms accepted; enemies lay down their arms and withdraw.',
    });
    expect(() => validatePlanMotivesAndFallbacks(brokenPlan, state)).toThrow(/MOTIVE_SOCIAL_VIOLATION/);
  });
});
