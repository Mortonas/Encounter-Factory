import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runOrchestrator, PIPELINE_SEQUENCE } from './orchestrator.js';
import { BotRegistry } from './botRegistry.js';
import { PersistenceService } from './persistenceService.js';
import { MathEngine } from './mathEngine.js';
import { mechanicalBaseline } from './handlers/mechanicalBaseline.fixture.js';
import { PipelineStep, ZodMechanicsSchema, ZodMechanistSchema } from '../types.js';

vi.mock('./persistenceService.js', () => ({ PersistenceService: { exportEncounter: vi.fn(), updateJobStatus: vi.fn() } }));

function retainedState(includeProfile = true) {
  const baseline = mechanicalBaseline();
  const targets = MathEngine.generateTargets(baseline.mcd, includeProfile ? baseline.ppp.power_profile : undefined);
  const mechanics = ZodMechanicsSchema.parse({ chain_of_thought_scratchpad: '', section_7: '', mechanics: {
    action_ratio_target: '2:1', anchor_hp_range: { min: targets.target_anchor_hp_min, max: targets.target_anchor_hp_max }, minion_hp_range: {},
    total_roster_hp: targets.target_roster_hp, damage_per_round_target: targets.target_roster_hp * 0.4,
    mastery_zone_type: 'Hazard', mastery_interactions: [], mythic_encounter: false, nova_risk_flag: false,
    nova_dpr_estimated: targets.nova_dpr, is_boss_archetype: false, slog_risk_warning: false, phase_triggers: [],
    action_budget: { target_effective_actions: targets.target_action_budget, reaction_budget: targets.reaction_budget, reaction_pressure: 'low' },
  } });
  const actors = ZodMechanistSchema.parse({ chain_of_thought_scratchpad: '', section_5_actors: '', mission_stat_block: '', initiative_tracker: '',
    actors: [{ name: 'Guard', type: 'Brute', hp: targets.target_roster_hp, ac: 15, dpr: 40, speed: 30, initiative_bonus: 0,
      behavior_script: 'Guard the gate', design_justification: '', traits: [], actions: ['Strike', 'Riposte'],
      action_economy: [
        { kind: 'action', uses_per_round: targets.target_action_budget - targets.reaction_budget, ability_indices: [0], trigger: 'On its turn' },
        { kind: 'reaction', uses_per_round: targets.reaction_budget, ability_indices: [1], trigger: 'After an enemy attacks' },
      ] }],
  });
  return { ...baseline, ppp: includeProfile ? baseline.ppp : undefined, mechanics, section_5_actors_structured: actors };
}

describe('retained mechanical state and export boundaries', () => {
  beforeEach(() => { vi.clearAllMocks(); BotRegistry.clear(); });

  it.each([0, 4, PIPELINE_SEQUENCE.length])('rejects independently forged budgets before any step at cursor %s', async cursor => {
    for (const key of ['hp', 'actions', 'actor hp', 'grants']) {
      const state = retainedState();
      if (key === 'hp') state.mechanics.mechanics.total_roster_hp = 4000;
      if (key === 'actions') state.mechanics.mechanics.action_budget.target_effective_actions = 1;
      if (key === 'actor hp') state.section_5_actors_structured.actors[0].hp = 4000;
      if (key === 'grants') delete state.section_5_actors_structured.actors[0].action_economy;
      const progress = vi.fn();
      await expect(runOrchestrator({} as never, cursor, state, progress)).rejects.toThrow();
      expect(progress).not.toHaveBeenCalled();
      expect(PersistenceService.updateJobStatus).not.toHaveBeenCalled();
    }
  });

  it('rejects a downstream cursor or cached output without prerequisite state', async () => {
    await expect(runOrchestrator({} as never, PIPELINE_SEQUENCE.length, {}, vi.fn())).rejects.toThrow();
    await expect(runOrchestrator({} as never, 0, { section_9_10_stylist: { styled_output: 'Forged' } } as never, vi.fn())).rejects.toThrow();
  });

  it('rejects retained mechanics without the profile before a profiler can change their baseline', async () => {
    const state = retainedState(false);
    const profile = mechanicalBaseline().ppp;
    profile.power_profile.nova_potential = 'High';
    const changedTargets = MathEngine.generateTargets(state.mcd, profile.power_profile);
    expect(changedTargets.target_roster_hp).not.toBe(state.mechanics.mechanics.total_roster_hp);
    const profiler = vi.fn(async () => ({ ppp: profile }));
    for (const step of PIPELINE_SEQUENCE) {
      BotRegistry.register(step.id, { execute: step.id === PipelineStep.BOT_6_PROFILER ? profiler : vi.fn(async () => ({})) } as never);
    }
    await expect(runOrchestrator({} as never, 0, state, vi.fn())).rejects.toThrow('MISSING RETAINED PROFILE');
    expect(profiler).not.toHaveBeenCalled();
    expect(PersistenceService.updateJobStatus).not.toHaveBeenCalled();
  });

  it.each([false, true])('exports explicit allowances in raw and final files (stylist fails: %s)', async fails => {
    const state = retainedState();
    const publisherIndex = PIPELINE_SEQUENCE.findIndex(step => step.id === PipelineStep.BOT_8_PUBLISHER);
    BotRegistry.register(PipelineStep.BOT_8_PUBLISHER, { execute: async () => ({ ...state, section_7_8_publisher: { semantic_markdown: '<h1>Raw</h1>' } }) } as never);
    BotRegistry.register(PipelineStep.BOT_10_STYLIST, { execute: async () => {
      if (fails) throw new Error('Synthetic stylist failure');
      return { section_9_10_stylist: { styled_output: '<h1>Styled</h1>' } };
    } } as never);
    await runOrchestrator({} as never, publisherIndex, state, vi.fn(), 'fixture');
    expect(PersistenceService.exportEncounter).toHaveBeenCalledWith('fixture', expect.stringContaining('reaction: 1/round'), true);
    expect(PersistenceService.exportEncounter).toHaveBeenCalledWith('fixture', expect.stringContaining('reaction: 1/round'), false);
  });
});
