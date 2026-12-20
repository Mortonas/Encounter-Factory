import { describe, expect, it, vi } from 'vitest';
import { resumeEncounter, checkpoint, inputFingerprint, invalidateFrom } from './checkpoints.js';
import { PIPELINE_DEFINITION, LEGACY_STEP_IDS } from '../pipelineDefinition.js';
import { ZodMcdSchema, ZodPppSchema, ZodMechanicsSchema, ZodMechanistSchema, ZodCartographerSchema, type FullPipelineState, type Job } from '../types.js';
import { MathEngine } from '../services/mathEngine.js';
import { branchingCombatFixture } from './fixture.js';
import { flowFixture, flowState } from './flowFixture.js';
import { normalizeTerrainDamage } from './terrain.js';
import { AuditorHandler } from '../services/handlers/auditorHandler.js';

function upstream(): FullPipelineState {
  const mcd = ZodMcdSchema.parse({
    chain_of_thought_scratchpad: '',
    terrain_policy: { generateSuggestions: true, existingBattlefieldNotes: '' },
    premise: { setting: 'Gate', tone: 'Heroic', one_fight_day: false, encounter_structure: 'Skirmish', is_boss_fight: false, pipeline_mode: 'Precision', target_rounds: 2 },
    party: { size: 4, avg_level: 5, tier: 2, classes: [], avg_ac: 15, avg_hp_per_pc: 40, avg_hp_pool: 160, avg_dpr: 20, high_threat_pcs: [], weapon_masteries: [], strengths: [], vulnerabilities: [], resource_state: 'Fresh', rest_frequency: 'Mixed', is_dpr_estimated: true, is_ac_estimated: true, is_hp_estimated: true },
    parameters: { target_difficulty: 'Hard', pc_objective: 'Rescue', social_out_required: false, entry_condition: 'fresh', target_outcome: 'heavy_tax' }, flags: {},
  });
  const ppp = ZodPppSchema.parse({ chain_of_thought_scratchpad: '', power_profile: {
    tier_classification: 'B', primary_threat_vector: 'Melee', subclass_force_multipliers: [], known_exploits: [], nova_potential: 'Medium',
    one_fight_day_flags: { active: false, phase_count_required: 0, mandatory_initiative_expertise: false, concentration_break_required: false, xp_budget_modifier: 1 },
    recommended_monster_upgrades: { hp_increase_percent: 0, initiative_bonus: '+0', convert_actions_to_bonus_actions: false, unconditional_bps_resistance: false, solo_boss_legendary_actions: '' }, exploit_mitigations: [],
  } });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const mechanics = ZodMechanicsSchema.parse({ chain_of_thought_scratchpad: '', section_7: '', mechanics: {
    action_ratio_target: '1.5:1', anchor_hp_range: {}, minion_hp_range: {}, damage_per_round_target: 80,
    mastery_zone_type: 'Hazard', mastery_interactions: [], mythic_encounter: false, nova_risk_flag: false, is_boss_archetype: false, slog_risk_warning: false,
    action_budget: { reaction_pressure: 'low' }, phase_triggers: [],
  } });
  warn.mockRestore();
  return { mcd, ppp, mechanics, math_engine_targets: MathEngine.generateTargets(mcd, ppp.power_profile) };
}
const job = (state: FullPipelineState, version?: number): Job => ({ id: 'fixture', status: 'interrupted', createdAt: 1, updatedAt: 1, setup: {} as any, events: [{ index: 7, status: 'completed' }], finalState: state, pipelineVersion: version });

describe('versioned combat-flow recovery', () => {
  it('upgrades unfinished legacy jobs at flow draft, preserves valid math and translates historical server indices', () => {
    const state = { ...upstream(), combat_plan: branchingCombatFixture(), publisher_output: 'Stale' };
    const previousMath = state.math_engine_targets;
    const legacy = job(state);
    expect(resumeEncounter(legacy)).toBe(3);
    expect(legacy.pipelineVersion).toBe(2);
    expect(legacy.events[0].stepId).toBe(LEGACY_STEP_IDS[7]);
    expect(state.math_engine_targets).toBe(previousMath);
    expect(state.combat_plan).toBeUndefined(); expect(state.publisher_output).toBeUndefined();
    expect(resumeEncounter(legacy)).toBe(3);
  });
  it('invalidates a plan after an upstream briefing changes while preserving retry consumption', () => {
    const state = upstream(); state.combat_flow_draft = branchingCombatFixture();
    const meta = checkpoint(state); meta.next_step = 'BOT_3_MECHANIST';
    for (let i = 0; i < 4; i++) meta.inputs[PIPELINE_DEFINITION[i].id] = inputFingerprint(state, i);
    meta.generation_attempts['old-input'] = 3;
    state.mcd!.premise.tone = 'Gritty';
    expect(resumeEncounter(job(state, 2))).toBe(1);
    expect(state.combat_flow_draft).toBeUndefined();
    expect(meta.generation_attempts['old-input']).toBe(3);
  });
  it('does not erase repair state during invalidation', () => {
    const state = upstream(); const meta = checkpoint(state);
    meta.audit_attempts = 1; meta.auditor_feedback = 'Correct timing'; meta.generation_attempts['flow:key:1'] = 2;
    invalidateFrom(state, 3);
    expect(meta.audit_attempts).toBe(1); expect(meta.auditor_feedback).toBe('Correct timing'); expect(meta.generation_attempts['flow:key:1']).toBe(2);
  });
  it('keeps the normalized map stable during audit, then invalidates pre-policy inputs on explicit resume', async () => {
    const state = upstream();
    if (state.mcd) delete state.mcd.terrain_policy;
    const fixture = flowState();
    state.combat_flow_draft = flowFixture(); state.combat_plan = fixture.combat_plan;
    state.section_5_actors_structured = ZodMechanistSchema.parse({
      chain_of_thought_scratchpad: '', section_5_actors: 'Captain', mission_stat_block: '', initiative_tracker: '',
      actors: fixture.section_5_actors_structured!.actors.map(a => ({ ...a, speed: 30, behavior_script: 'Defend gate.', design_justification: 'Gate guardian.' })),
    });
    state.section_4_zones_structured = normalizeTerrainDamage(ZodCartographerSchema.parse({
      chain_of_thought_scratchpad: '', grid_dimensions: { width: 10, height: 10 }, section_4_zones: '', section_6_timeline: '',
      axes: [{ name: 'Gate', type: 'Hazard', appearance: 'T-01: 2.0x PC DPR', current_state: 'Intact', telegraph: '2.0x PC DPR', tactical_clue: 'Cracked stone', interaction_trigger: 'Push', state_change: 'Apply 2.0x PC DPR', once_per_encounter: true, mastery_synergies: ['Push'], automatic_trigger: { type: 'Threshold (%)', details: 'When breached' }, manual_lever: { action_type: 'Utilize', dc: 15, effect: 'Close gate' }, failing_forward_rider: 'Lose position', force_multiplier_value: '2.0x PC DPR', social_out_trigger: false, choice_mandate: 'Defend or bypass' }],
    }), state.mcd!.party.avg_dpr);
    state.section_4_zones_structured.axes[0].objects = [{ name: 'Gate chain', ac: 12, hp: 15 }];
    const meta = checkpoint(state); meta.next_step = 'BOT_1_NARRATIVE';
    for (let i = 0; i < 7; i++) meta.inputs[PIPELINE_DEFINITION[i].id] = inputFingerprint(state, i);
    const fingerprints = { ...meta.inputs };
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify({
      chain_of_thought_scratchpad: '', section_2_gm_summary: '', section_10_design_notes: '', final_compiled_markdown: '', validation_passed: true,
      validation_report: { nova_proof_status: 'Pass', checklist: '', ally_weight_audit: '', lethality_ratio_check: '', narrative_consistency: '' },
    }) }) } };
    const result = await new AuditorHandler(ai).execute(state, {} as any);
    expect(result.combat_plan).toBeDefined();
    expect(result.pipeline_checkpoint!.inputs).toEqual(fingerprints);
    expect(result.section_4_zones_structured!.axes[0].appearance).toBe('T-01: 7d10');
    expect(resumeEncounter(job(result, 2))).toBe(0);
    expect(result.section_4_zones_structured).toBeUndefined();
    expect(result.combat_plan).toBeUndefined();
  });
  it('leaves completed version-one records untouched and upgrades unfinished contracts without resetting consumed attempts', () => {
    const completed = job({ ...upstream(), combat_plan: branchingCombatFixture() }, 2); completed.status = 'done';
    const original = structuredClone(completed);
    expect(resumeEncounter(completed)).toBe(PIPELINE_DEFINITION.length); expect(completed).toEqual(original);
    const state = { ...upstream(), combat_flow_draft: branchingCombatFixture(), combat_plan: branchingCombatFixture(), publisher_output: 'Old cards' };
    const meta = checkpoint(state); meta.next_step = 'BOT_8_PUBLISHER';
    for (let i = 0; i < 3; i++) meta.inputs[PIPELINE_DEFINITION[i].id] = inputFingerprint(state, i);
    meta.generation_attempts['COMBAT_FLOW_RECONCILE:old-fingerprint:0'] = 3; meta.audit_attempts = 1;
    expect(resumeEncounter(job(state, 2))).toBe(3);
    expect(state.combat_plan).toBeUndefined(); expect(state.publisher_output).toBeUndefined();
    expect(meta.generation_attempts['contract-upgrade:COMBAT_FLOW_RECONCILE:0']).toBe(3); expect(meta.audit_attempts).toBe(1);
  });
  it('clears old downstream outputs when a v1 contract resumes at the draft cursor itself', () => {
    const state: FullPipelineState = { ...upstream(), combat_flow_draft: branchingCombatFixture(), combat_plan: branchingCombatFixture(),
      section_5_actors_structured: flowState().section_5_actors_structured, section_4_zones_structured: flowState().section_4_zones_structured,
      publisher_output: 'Old output', styled_output: 'Old styled output' };
    const math = state.math_engine_targets; const meta = checkpoint(state); meta.next_step = 'COMBAT_FLOW_DRAFT';
    for (let i = 0; i < 3; i++) meta.inputs[PIPELINE_DEFINITION[i].id] = inputFingerprint(state, i);
    const resumed = job(state, 2);
    expect(resumeEncounter(resumed)).toBe(3);
    expect(resumed.events[0].stepId).toBe(PIPELINE_DEFINITION[resumed.events[0].index].id);
    expect(state.math_engine_targets).toBe(math);
    expect(state.combat_plan).toBeUndefined(); expect(state.section_5_actors_structured).toBeUndefined();
    expect(state.section_4_zones_structured).toBeUndefined(); expect(state.publisher_output).toBeUndefined(); expect(state.styled_output).toBeUndefined();
  });
});
